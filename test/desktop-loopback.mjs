// Optional Windows integration. Only a disposable Desktop profile talks to the loopback fixture.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, cp, writeFile, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Vault } from '../lib/vault.js'
import { remoteWorkspaces } from '../lib/remote-workspace.js'
import { loopbackServer } from './loopback-server.mjs'

const { chromium } = createRequire(import.meta.url)('playwright-core')
const desktop = process.env.DSH_DESKTOP_DIR || 'E:/DSHDesktop'
const root = await mkdtemp(join(tmpdir(), 'vault-desktop-'))
const profile = join(root, 'profiles', 'desktop')
const user = join(root, 'electron')
const dir = join(root, 'vault')
const password = randomUUID()
const files = new Map([['/note.txt', Buffer.from('initial')], ['/hold.bin', Buffer.alloc(1024, 1)]])
let shell, held, pending, attempts = 0, stall = true
const { server, closeClients } = loopbackServer(files, {
  onShell(stream, client) {
    shell = client
    stream.on('error', () => {})
    stream.write('fixture-connected\r\n')
    stream.on('data', () => stream.write('fixture-reply\r\n'))
  },
  onExec(stream, client) {
    let body = ''
    stream.on('error', () => {})
    stream.on('data', chunk => { body += chunk })
    stream.on('end', () => {
      if (body.includes('fixture-pending')) { pending = client; stream.write('pending\n'); return }
      if (body.includes('fixture-check')) attempts++
      stream.write('##identity## demo@fixture\n##kernel## Linux 6.8\n')
      stream.exit(0)
      stream.end()
    })
  },
  onRead(path, client) {
    if (path !== '/hold.bin' || !stall) return false
    held = client
    return true
  },
})
async function until(check, label, timeout = 16000) {
  const end = Date.now() + timeout
  do {
    const value = await check()
    if (value) return value
    await delay(125)
  } while (Date.now() < end)
  throw new Error('Timeout waiting for ' + label)
}
async function seed(port) {
  const vault = new Vault({ dir, keyProtection: 'passphrase', masterPassword: password })
  const host = await vault.put({ alias: 'demo', username: 'demo', host: '127.0.0.1', port, shell: 'bash',
    auth: { type: 'password', password: 'fixture' } })
  const { path: folder } = await remoteWorkspaces({ inject() {} }, vault, dir).prepare(host, 'host', '/')
  vault.dispose()
  const dest = join(profile, 'node_modules', 'dsh-ssh-vault')
  await mkdir(dest, { recursive: true })
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
  for (const file of ['package.json', ...pkg.files]) {
    await cp(new URL('../' + file, import.meta.url), join(dest, file), { recursive: true })
  }
  await cp(new URL('./desktop-profile.mjs', import.meta.url), join(profile, 'fixture.mjs'))
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host',
    '@deepseek-ai/dsh-experimental-auto-review', pkg.name]
  await writeFile(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-desktop', private: true, dependencies: { [pkg.name]: pkg.version }, dsh: { profile: { bundles } },
  }))
  await writeFile(join(profile, 'cordis.patch.yml'), [
    '- id: ssh-vault', '  config:', '    vaultDir: ' + JSON.stringify(dir),
    '    keyProtection: passphrase', '    sshConfigFile: none', '    vmControl: false',
    '    idleLockMs: 15000', '    audit: true',
    '- insert:', '    - id: desktop-fixture', '      name: ./fixture.mjs',
    '      config:', '        root: ' + JSON.stringify(root), '        folder: ' + JSON.stringify(folder), '',
  ].join('\n'))
}
let child, browser, page
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  await seed(server.address().port)
  const env = { ...process.env, DSH_HOME: root }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.DSH_PERMISSION_MODE
  child = spawn(join(desktop, 'DeepSeek Harness.exe'), [
    '--user-data-dir=' + user, '--remote-debugging-port=0', '--no-first-run', '--lang=zh-CN',
  ], { cwd: root, windowsHide: true, env, stdio: 'ignore' })
  const port = await until(async () => {
    if (child.exitCode != null) throw new Error('Desktop exit ' + child.exitCode)
    return (await readFile(join(user, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0].trim()
  }, 'test Desktop')
  assert.match(port, /^\d+$/)
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
  page = await until(() => browser.contexts()[0].pages().find(p => p.url().startsWith('dsh-app:')), 'window')
  page.setDefaultTimeout(18000)
  const button = name => page.getByRole('button', { name, exact: true }).first()
  const sidebar = page.getByText('远端文件', { exact: true }).first()
  await sidebar.waitFor()
  const request = (name, body = {}) => page.evaluate(async ({ name, body }) => {
    const res = await fetch('ssh-vault/' + name, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    return res.headers.get('content-type')?.startsWith('application/octet-stream')
      ? { ok: true, value: await res.text() } : res.json()
  }, { name, body })
  const post = async (name, body) => {
    const result = await request(name, body)
    assert.ok(result.ok, name + ': ' + result.error?.message)
    return result.value
  }
  const task = async (match, status) => until(async () =>
    (await post('tasks')).items.find(row => match(row) && row.status === status), status + ' task')
  const cancel = id => post('tasks', { action: 'cancel', id, confirm: true })
  const unlock = () => post('unlock', { password })
  const first = await post('list')
  assert.ok(first.locked && first.vaultDir === dir && !first.hosts.length)
  await unlock()
  const list = await post('list')
  assert.equal(list.hosts[0].alias, 'demo')
  console.log('PASS Desktop profile, passphrase, isolated alias. PTY available:', list.embeddedTerminal)
  await writeFile(join(root, 'start'), '')
  const host = JSON.parse(await until(() => readFile(join(root, 'host-done'), 'utf8').catch(() => ''), 'host checks', 25000))
  console.log(host.events)
  assert.ok(!host.failure, host.failure)
  await until(() => pending, 'background command')
  const job = await task(row => row.jobId === host.id, 'running')
  await cancel(job.id)
  await task(row => row.id === job.id, 'cancelled')
  assert.equal(attempts, 0, 'rejected calls reached the SSH server')
  console.log('PASS job cancellation and no denied command reached the server')
  const switchTo = async (workspace, name) => {
    const title = page.getByText(name, { exact: true }).first()
    if (!await title.isVisible()) await page.getByText(workspace, { exact: true }).first().click()
    // Titled group headers can stick over the list in the growing sidebar;
    // activate the entry itself instead of clicking its covered centre.
    await title.scrollIntoViewIfNeeded().catch(() => {})
    await title.evaluate(el => el.click())
    // The toggle is labelled '会话面板' (its tooltip is '显示会话面板'), and
    // the dock remembers whether it is open for this window.
    const toggle = page.locator('[data-session-panel-toggle]').first()
    await toggle.waitFor()
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.evaluate(el => el.click())
    await page.getByText('添加远端工作区', { exact: true }).first().waitFor({ timeout: 4500 })
  }
  await switchTo('Vault test', 'Linked test')
  const link = page.locator('button[title="demo · /"]')
  await link.waitFor({ timeout: 4500 })
  // Fixture-created sessions do not surface in the Desktop sidebar; create the
  // local session through its real button so this exercises the same switch a user makes.
  const fresh = page.locator('button[aria-label="在“Local test”中新建会话"]').first()
  // Row actions only become visible on hover; activate the same button directly.
  await fresh.waitFor({ state: 'attached', timeout: 5000 })
  await fresh.evaluate(el => el.click())
  await link.waitFor({ state: 'detached', timeout: 4500 })
  // A new session opens untitled in the Local test workspace, without any binding.
  await page.getByText('描述你想要构建的内容', { exact: false }).first().waitFor({ timeout: 5000 })
  assert.equal(await page.locator('button[title^="demo · "]').count(), 0)
  await switchTo('Vault test', 'Linked test')
  await link.waitFor({ timeout: 4500 })
  console.log('PASS Desktop linked/unlinked session switch')
  const open = { action: 'open', alias: 'demo', cols: 86, rows: 22, confirm: true }
  const connect = async () => {
    shell = null
    const { token } = await post('pty', open)
    let cursor = 0, text = ''
    const waitFor = marker => until(async () => {
      const frame = await post('pty', { action: 'poll', token, cursor })
      text += frame.data
      cursor = frame.cursor
      if (frame.ended) throw new Error('PTY exited before ' + marker + ' ' + frame.exitCode)
      return text.includes(marker)
    }, marker)
    await waitFor('fixture-connected')
    await post('pty', { action: 'input', token, sequence: 1, data: 'ping\r' })
    await waitFor('fixture-reply')
    const row = await task(item => item.kind === 'terminal', 'running')
    return { id: row.id, token }
  }
  const ended = async ({ token }) => assert.equal((await request('pty', {
    action: 'resize', token, sequence: 2, cols: 90, rows: 30,
  })).ok, false)
  const lost = await connect()
  shell.end()
  await task(row => row.id === lost.id, 'failed')
  await post('pty', { action: 'close', token: lost.token })
  const reconnected = await connect()
  assert.equal((await request('tasks', { action: 'cancel', id: reconnected.id })).ok, false)
  let closed = false
  shell.once('close', () => { closed = true })
  await cancel(reconnected.id)
  await task(row => row.id === reconnected.id, 'cancelled')
  await until(() => closed, 'PTY transport closed')
  await ended(reconnected)
  console.log('PASS native PTY I/O, dropped SSH, manual reconnect, confirmed cancellation')
  const target = { source: 'host', alias: 'demo', path: '/' }
  const listing = await post('files', { ...target, operation: 'list' })
  const download = name => ({ ...target, ...listing.entries.find(item => item.name === name),
    operation: 'download', endpoint: listing.endpoint, taskId: randomUUID() })
  const stalled = download('hold.bin')
  const transfer = request('files', stalled)
  await until(() => held, 'SFTP read')
  const queued = download('note.txt')
  const waiting = request('files', queued)
  await task(row => row.id === queued.taskId, 'queued')
  await cancel(queued.taskId)
  assert.equal((await waiting).ok, false)
  await cancel(stalled.taskId)
  assert.equal((await transfer).ok, false)
  for (const id of [queued.taskId, stalled.taskId]) await task(row => row.id === id, 'cancelled')
  assert.equal(await post('files', download('note.txt')), 'initial')
  console.log('PASS queued and active SFTP cancellation, fresh download')
  const restrict = async denied => {
    const { security } = (await post('list')).hosts[0]
    return post('security', { ...target, revision: security.revision, denied, confirm: true })
  }
  const live = await connect()
  await restrict(['terminal', 'write'])
  await ended(live)
  assert.equal((await request('pty', open)).ok, false)
  const blocked = await request('files', { ...target, endpoint: listing.endpoint, operation: 'mkdir', name: 'blocked', confirm: true })
  assert.ok(!blocked.ok && !files.has('/blocked'))
  await restrict([])
  console.log('PASS live permission revocation, terminal and file restrictions')
  await sidebar.click()
  const selector = page.locator('select[aria-label="选择连接"]').first()
  await selector.selectOption('host:demo')
  await page.getByText('note.txt', { exact: true }).first().waitFor()
  await button('打开远端工作区').click()
  const doc = page.locator('.sf-work-row').filter({ hasText: 'note.txt' }).first()
  await doc.click()
  const editor = page.locator('textarea.sf-code')
  await editor.waitFor()
  assert.equal(await editor.inputValue(), 'initial')
  await editor.fill('saved in Desktop')
  await button('预览差异').click()
  await button('确认保存').click()
  await page.getByText('已保存并校验', { exact: true }).waitFor({ timeout: 30000 })
  assert.equal(files.get('/note.txt').toString(), 'saved in Desktop')
  await doc.click()
  await editor.waitFor()
  assert.equal(await editor.inputValue(), 'saved in Desktop')
  console.log('PASS workspace editor preview, save, verify and reopen')
  const paused = await post('files', { ...download('hold.bin'), operation: 'prepareDownload', confirm: true })
  const lease = await post('transfers', { ...paused, action: 'open', confirm: true })
  held = null
  const copy = request('transfers', { ...paused, ...lease, action: 'run', confirm: true })
  await until(() => held, 'resumable SFTP read')
  const locked = await connect()
  await post('lock')
  await ended(locked)
  assert.equal((await copy).ok, false)
  assert.ok(!(await request('tasks')).ok && !(await request('files', { ...target, operation: 'list' })).ok)
  await editor.waitFor({ state: 'detached' })
  await until(() => selector.isDisabled(), 'locked connection selector')
  assert.equal(await selector.locator('option').count(), 1)
  assert.equal(await page.locator('.svf').getByText('note.txt', { exact: true }).count(), 0)
  await unlock()
  await task(row => row.id === locked.id, 'cancelled')
  assert.ok((await task(row => row.id === paused.id, 'paused')).resumable)
  stall = false
  const resume = { ...paused, ...await post('transfers', { ...paused, action: 'open', confirm: true }), confirm: true }
  const { fingerprint } = await post('transfers', { ...resume, action: 'run' })
  const bytes = await post('transfers', { ...resume, action: 'read', offset: 0 })
  assert.deepEqual(Buffer.from(bytes), files.get('/hold.bin'))
  await post('transfers', { ...resume, action: 'finish', fingerprint })
  await task(row => row.id === paused.id, 'completed')
  await until(() => selector.isEnabled(), 'refreshed connection selector')
  assert.equal(await selector.inputValue(), '')
  console.log('PASS lock, UI cleared, terminal closed, transfer paused, unlock, resume and verify')
  await until(async () => (await post('lockState')).locked, 'idle lock while task list polls', 23000)
  await until(() => selector.isDisabled(), 'idle lock clears catalog')
  assert.equal((await request('pty', open)).ok, false)
  assert.equal((await request('tasks')).error.code, 'locked')
  console.log('PASS idle lock, passive polling, locked PTY and task denial')
} catch (error) {
  if (page) console.error((await page.locator('body').innerText({ timeout: 1000 }).catch(() => '')).slice(-500))
  throw error
} finally {
  await browser?.close().catch(() => {})
  if (child && child.exitCode == null) child.kill()
  closeClients()
  server.close()
  await delay(1200)
  await rm(root, { recursive: true, force: true, maxRetries: 8 })
}
