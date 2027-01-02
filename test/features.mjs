import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { withVaultLock } from '../lib/vault-lock.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { apply } from '../index.js'
import { Vault } from '../lib/vault.js'
import { remoteFileCommand, askpassEnvironment, buildSshArgs, buildScpArgs, ensureAskpass, runProcess } from '../lib/ssh.js'
import { buildSftpBatchLines, buildSftpInvocation, classifyFtpCategory, buildCurlInvocation } from '../lib/ftp.js'
import { buildTunnelArgs, checkForwards, parseSshdForwarding } from '../lib/tunnel.js'
import { createIdentityManager, deployScript, generateKey, revokeScript } from '../lib/identity.js'
import { hardenFilePermissions, resetFilePermissions } from '../lib/vault-api.js'
import { Audit, LiveOutput, runBatch } from '../lib/operations.js'
import { checkLargeTransfer, progressLine, batchDestinations, copyWithRetry, validateTransfer } from '../lib/transfer.js'
import { openTerminal, terminalArgs } from '../lib/terminal.js'

const record = { alias: 'db', host: 'example.invalid', port: 2200, username: 'nobody', shell: 'bash', auth: { type: 'agent' } }
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-features-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}
function harness(t, vaultDir, options = {}) {
  const tools = new Map()
  let api
  const ctx = {
    tools: { register(spec) { tools.set(spec.name, spec) } },
    effect(fn) { const cleanup = fn(); if (cleanup) t.after(cleanup) },
    inject([service], setup) {
      if (service === 'webServer') setup({ ...ctx, webServer: { register(route) { api = route.handler } } })
    },
    get() {},
  }
  apply(ctx, { vaultDir, keyProtection: 'file', vmControl: false, ...options })
  return {
    async post(action, body = {}) {
      let result
      await api({ method: 'POST', url: '/ssh-vault/' + action, headers: {},
        async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) } },
      { writeHead() {}, end(content) { result = JSON.parse(content) } })
      return result
    },
    tool: (name, args) => tools.get(name).execute(args, {}),
  }
}

test('manual OS override is separate from detection, follows renames and can be cleared', async (t) => {
  const dir = await scratch(t)
  const { post, tool } = harness(t, dir)
  const detectedOs = { icon: 'debian', prettyName: 'Debian GNU/Linux 12' }
  const store = new Vault({ dir, keyProtection: 'file' })
  await store.put({ ...record, detectedOs, probe: { os: 'Debian', kernel: 'Linux' } })
  const view = async () => (await post('list')).value.hosts[0]
  assert.equal((await view()).osIcon, 'auto')
  const form = { ...record, authType: 'agent', osIcon: 'proxmox', detectedOs: { icon: 'kali' } }
  assert.equal((await post('save', form)).ok, true)
  assert.equal((await view()).osIcon, 'proxmox')
  assert.deepEqual((await view()).detectedOs, detectedOs)
  for (const osIcon of ['constructor', 'file:///icon.svg', ['ubuntu']]) {
    assert.equal((await post('save', { ...form, osIcon })).ok, false)
  }
  assert.equal((await post('save', { ...form, renameFrom: 'db', alias: 'new' })).ok, true)
  assert.equal((await view()).osIcon, 'proxmox')
  assert.deepEqual((await view()).detectedOs, detectedOs)
  assert.equal((await post('save', { ...form, alias: 'new', osIcon: 'auto' })).ok, true)
  assert.equal((await view()).osIcon, 'auto')
  assert.deepEqual((await view()).detectedOs, detectedOs)
  await tool('ssh_hosts', { action: 'update', alias: 'new', port: 2022 })
  assert.equal((await view()).detectedOs, undefined)
})

test('explicit agent clears password, private key and credential references, with matching UI and tool filters', async (t) => {
  const { post, tool } = harness(t, await scratch(t))
  const hosts = (args) => tool('ssh_hosts', args)
  await hosts({ action: 'add', ...record, credentialRef: 'vault-ref', tags: ['east'], description: 'Compute' })
  await hosts({ action: 'update', alias: record.alias, authType: 'agent' })
  assert.match(await hosts({ action: 'show', alias: 'db' }), /auth: agent/)
  assert.doesNotMatch(await hosts({ action: 'show', alias: 'db' }), /vault-ref/)
  assert.match(await hosts({ action: 'list', tag: 'east', query: 'COMPUTE' }), /db/)
  assert.doesNotMatch(await hosts({ action: 'list', tag: 'west' }), /db/)
  await assert.rejects(hosts({ action: 'update', alias: 'db', authType: 'agent', password: 'conflict' }), /Conflicting/)
  await assert.rejects(hosts({ action: 'update', alias: 'db', connectTimeoutSec: -1 }), /connectTimeoutSec/)
  assert.ok((await post('save', { ...record, authType: 'key', privateKeyPath: 'C:\\key', passphrase: 'phrase' })).ok)
  assert.ok((await post('save', { ...record, authType: 'agent' })).ok)
  const view = (await post('list')).value.hosts[0]
  assert.equal(view.authType, 'agent')
  assert.equal(view.privateKeyPath, '')
  assert.equal(view.hasPassword, false)
  assert.equal((await post('terminal', { alias: 'db', confirm: true })).ok, false)
  assert.ok((await post('saveSite', { ...record, authType: 'agent', protocol: 'sftp' })).ok)
  assert.equal((await post('list')).value.sites[0].authType, 'agent')
  await assert.rejects(tool('ssh_run', { host: 'db', tag: 'east', command: 'true' }), /exactly one/)
  await assert.rejects(tool('ssh_run', { hosts: ['db'], run_in_background: true, command: 'true' }), /foreground/)
})

test('script and detached job controls reject ambiguous commands before connecting', async t => {
  const { tool } = harness(t, await scratch(t))
  await tool('ssh_hosts', { action: 'add', ...record })
  const run = args => tool('ssh_run', { host: 'db', ...args })
  await assert.rejects(run({ script: 'false', command: 'true' }), /exactly one/)
  await assert.rejects(run({ detach_status: 'test', script: 'true' }), /exactly one/)
  await assert.rejects(run({ detach_status: '../x' }), /Invalid detach ID/)
  await assert.rejects(run({ detach_id: 'test', command: 'true' }), /requires detach/)
  await assert.rejects(run({ script: 'true', detach: true, run_in_background: true }), /separately/)
  await assert.rejects(run({ wait_for: { path: '/tmp/x' }, detach: true }), /detach/)
  await tool('ssh_hosts', { action: 'update', alias: 'db', shell: 'powershell' })
  await assert.rejects(run({ script: 'echo 1' }), /POSIX/)
  await assert.rejects(run({ detach_status: 'test' }), /POSIX/)
})

test('large transfers prompt before SSH or local directory creation and allow explicit modes', async t => {
  const dir = await scratch(t)
  const { tool } = harness(t, dir)
  await tool('ssh_hosts', { action: 'add', ...record })
  const local = join(dir, 'space here', 'image.tar')
  const args = { host: 'db', direction: 'download', expected_bytes: 1024 ** 3, remote: '/tmp/image.tar', local }
  await assert.rejects(tool('ssh_transfer', args), /1024 MiB.*run_in_background/)
  assert.ok(!(await readdir(dir)).includes('space here'))
  for (const override of [{ run_in_background: true }, { run_in_background: false }, { timeoutMs: 300000 },
    { recursive: true }, { method: 'rsync' }, { expected_bytes: 256 * 1024 ** 2 - 1 }]) {
    await checkLargeTransfer({ ...args, ...override }, local)
  }
  await writeFile(join(dir, 'small file'), 'small')
  await checkLargeTransfer({ ...args, direction: 'upload' }, join(dir, 'small file'))
  await mkdir(join(dir, 'space here'))
  await writeFile(local, '')
  await truncate(local, 256 * 1024 ** 2)
  const upload = { ...args, expected_bytes: undefined, direction: 'upload' }
  await assert.rejects(tool('ssh_transfer', upload), /256 MiB.*run_in_background/)
  await assert.rejects(tool('ssh_transfer', { ...upload, normalize_eol: true, run_in_background: true }), /normalize_eol/)
})

test('jump references survive rename and reject missing hosts, deletion and cycles', async (t) => {
  const vault = new Vault({ dir: await scratch(t), keyProtection: 'file' })
  await assert.rejects(vault.put({ ...record, jump: 'ghost' }), /Unknown jump/)
  await vault.put({ ...record, alias: 'gw' })
  await vault.put({ ...record, jump: 'gw' })
  await assert.rejects(vault.put({ ...record, alias: 'gw', jump: 'db' }), /cycle/)
  await assert.rejects(vault.remove('gw'), /jump host/)
  await vault.put({ ...record, alias: 'edge' }, { renameFrom: 'gw' })
  assert.equal((await vault.get('db')).jump, 'edge')
  assert.equal(await vault.get('gw'), undefined)
  await vault.saveTunnel({ alias: 'db', forwards: ['D:1080'] }, 'id1')
  const reopened = new Vault({ dir: vault.dir, keyProtection: 'file' })
  assert.deepEqual(await reopened.listTunnels(), [{ id: 'id1', alias: 'db', forwards: ['D:1080'] }])
  await reopened.saveTunnel(null, 'id1')
  assert.deepEqual(await reopened.listTunnels(), [])
})

test('SSH, SCP, PTY and tunnel apply strict host policy and per-host parameters identically', async () => {
  const spec = { record: { ...record, hostKeyPolicy: 'strict', compression: true, serverAliveInterval: 9,
    serverAliveCountMax: 7, connectTimeoutSec: 26 }, knownHostsPath: 'C:\\My Vault\\known_hosts' }
  for (const args of [buildSshArgs(spec), buildScpArgs(spec), terminalArgs(spec), buildTunnelArgs({ ...spec, forwards: ['D:1080'] })]) {
    for (const flag of ['StrictHostKeyChecking=yes', 'Compression=yes', 'ConnectTimeout=26', 'BatchMode=yes',
      'ServerAliveInterval=9', 'ServerAliveCountMax=7', 'UserKnownHostsFile="C:\\My Vault\\known_hosts"']) assert.ok(args.includes(flag), flag)
  }
  assert.equal(terminalArgs(spec)[0], '-tt')
  await openTerminal({ ...spec, secret: 'hidden' }, async (exe, args, { env }) => {
    assert.ok(!args.join(' ').includes('hidden'))
    assert.ok(!args.join(' ').includes(record.host))
    assert.ok(env.DSH_TERMINAL_ARGS.includes(record.host))
    assert.ok(!env.DSH_TERMINAL_ARGS.includes('hidden'))
    return { exitCode: 0, stdout: '456' }
  })
})

test('mixed forwarding directions reject conflicting listeners and forced wildcard binds', () => {
  const forwards = ['D:1080', 'R:8080:127.0.0.1:80', 'L:8080:localhost:8080']
  const args = buildTunnelArgs({ record, forwards })
  assert.equal(args[args.indexOf('-D') + 1], '127.0.0.1:1080')
  assert.equal(args[args.indexOf('-R') + 1], '127.0.0.1:8080:127.0.0.1:80')
  assert.equal(args[args.indexOf('-L') + 1], '127.0.0.1:8080:localhost:8080')
  assert.throws(() => checkForwards(['D:1080', '1080:host:22']), /Duplicate/)
  assert.throws(() => checkForwards(['D:0.0.0.0:1080']), /loopback/)
  assert.throws(() => checkForwards(forwards, { allowTcpForwarding: 'remote' }), /blocks -D/)
  assert.throws(() => checkForwards(forwards, { allowTcpForwarding: 'local' }), /blocks -R/)
  assert.throws(() => checkForwards([forwards[1]], parseSshdForwarding('##gatewayports##yes')), /wildcard/)
  assert.throws(() => checkForwards(['R:0.0.0.0:8080:a:80'], parseSshdForwarding('gatewayports no')), /loopback/)
  assert.deepEqual(checkForwards([forwards[1]], { allowTcpForwarding: 'remote', gatewayPorts: 'no' }), [])
})

test('bounded live previews are isolated and discarded after completion or failure', async () => {
  const live = new LiveOutput()
  await live.run('a', async (push) => {
    push('x'.repeat(20000))
    assert.equal(live.read({ callId: 'a' }).text.length, 16384)
    assert.equal(live.read({ callId: 'a', version: 1 }).text, undefined)
    assert.deepEqual(live.read({ callId: 'b' }), { active: false })
  })
  await assert.rejects(live.run('b', async () => { throw new Error('failed') }))
  for (const callId of ['a', 'b']) assert.equal(live.read({ callId }).active, false)
})

test('bounded batch runs once per alias and preserves order and partial failures', async () => {
  let count = 0
  let max = 0
  const text = await runBatch(['slow', 'missing', 'other', 'slow'], 2, undefined, async (alias) => {
    max = Math.max(++count, max)
    await delay(alias === 'slow' ? 50 : 10)
    count--
    if (alias === 'missing') throw new Error('no such alias')
    return { ok: true, text: alias }
  })
  assert.equal(max, 2)
  assert.match(text, /2\/3 succeeded.*slow.*missing.*no such alias.*other.*exit code: 1/s)
  await assert.rejects(runBatch(['a'], 100), /concurrency/)
  await assert.rejects(runBatch(['a'], 1, AbortSignal.abort()), { name: 'AbortError' })
})

test('audit keeps only metadata and rotates', async (t) => {
  const dir = await scratch(t)
  const audit = new Audit(dir, true, 1)
  const run = () => ({ stdout: 'never store this', exitCode: 0 })
  await audit.track('ssh_run', 'first', 'run', 'user', run)
  await audit.track('ssh_run', 'second', 'run', 'user', run)
  assert.match(await readFile(audit.file + '.1', 'utf8'), /first/)
  assert.doesNotMatch(await audit.recent(), /first|never store/)
  assert.match(await audit.recent(), /second/)
})

test('SFTP resume and mkdir commands, rate validation and selective retries', async () => {
  const spec = { remotePath: '/a/b/file', localPath: 'file', resume: true }
  assert.deepEqual(buildSftpBatchLines({ ...spec, operation: 'upload', createDirs: true }),
    ['-mkdir "/a"', '-mkdir "/a/b"', 'reput "file" "/a/b/file"'])
  assert.deepEqual(buildSftpBatchLines({ ...spec, operation: 'download' }), ['reget "/a/b/file" "file"'])
  assert.throws(() => buildSftpBatchLines({ ...spec, remotePath: '/a\nb' }), /Invalid/)
  assert.throws(() => validateTransfer({ verify: true, recursive: true }), /single/)
  assert.throws(() => validateTransfer({ resume: true, sudo: true }), /sudo/)
  assert.throws(() => validateTransfer({ limit_kbps: 0 }), /Invalid/)
  let count = 0
  await copyWithRetry({ retries: 1 }, () => (++count === 1 ? { exitCode: 1, stderr: 'Connection reset' } : { exitCode: 0 }))
  assert.equal(count, 2)
  await copyWithRetry({ retries: 3 }, () => { count++; return { exitCode: 1, stderr: 'Permission denied. Connection closed' } })
  assert.equal(count, 3)
})

test('master password unlock, idle lock, backup authenticity and atomic restore', async (t) => {
  const dir = await scratch(t)
  const { post } = harness(t, dir, { keyProtection: 'passphrase', idleLockMs: 600 })
  assert.equal((await post('list')).value.locked, true)
  const password = 'temporary master'
  assert.ok((await post('unlock', { password })).ok)
  assert.ok((await post('save', { ...record, password: 'login123' })).ok)
  assert.ok((await post('saveSite', { ...record, protocol: 'ftp', password: 'ftp123' })).ok)
  assert.ok((await post('lock')).ok)
  assert.equal((await post('unlock', { password: 'wrong' })).ok, false)
  assert.equal((await post('list')).value.locked, true)
  assert.ok((await post('unlock', { password })).ok)
  const backupPassword = 'different backup password'
  const backup = (await post('backup', { password: backupPassword })).value
  assert.doesNotMatch(JSON.stringify(backup), /login123|ftp123|example.invalid/)
  const dest = harness(t, await scratch(t))
  const restore = (data) => dest.post('restore', { backup: data, password: backupPassword, confirm: true })
  assert.equal((await restore({ ...backup, tag: '' })).ok, false)
  assert.equal((await restore({ ...backup, data: 'AA==' })).ok, false)
  assert.equal((await dest.post('list')).value.hosts.length, 0)
  assert.deepEqual((await restore(backup)).value, { hosts: 1, sites: 1 })
  assert.equal((await restore(backup)).ok, false)
  assert.equal((await dest.post('list')).value.hosts[0].hasPassword, true)
  await delay(700)
  assert.equal((await post('lockState')).value.locked, true)
})

test('encrypted key generation, SHA256 pinning, hashed non-default port lookup by OpenSSH and safe removal', async (t) => {
  const dir = await scratch(t)
  const askpass = await ensureAskpass(dir)
  const key = await generateKey(dir, 'ed25519', 'test-only-phrase', askpass, hardenFilePermissions)
  const file = join(dir, 'known_hosts')
  try {
    const known = createIdentityManager(file, async () => 'host ' + key.publicKey)
    const identity = { action: 'trust', confirm: true, fingerprint: key.fingerprint }
    await writeFile(file, '## preserve this line\n')
    await assert.rejects(known(record, { ...identity, confirm: false }), /confirm/)
    await assert.rejects(known(record, { ...identity, fingerprint: 'SHA256:' + 'x'.repeat(43) }), /mismatch/)
    assert.equal((await known(record, identity)).known.length, 1)
    assert.equal((await known(record, identity)).known.length, 1)
    assert.equal((await known(record, { action: 'scan' })).scanned[0].trusted, true)
    assert.equal((await known({ ...record, port: 22 }, { action: 'known' })).known.length, 0)
    const result = await runProcess('ssh-keygen', ['-l', '-F', '[example.invalid]:2200', '-f', file], { env: process.env, timeoutMs: 5000 })
    assert.ok(result.stdout.includes(key.fingerprint), result.stderr || result.stdout)
    assert.doesNotMatch(await readFile(file, 'utf8'), /example.invalid/)
    const removed = await known(record, { ...identity, action: 'forget' })
    assert.deepEqual(removed.known, [])
    assert.match(await readFile(file, 'utf8'), /preserve this line/)
    assert.match(deployScript(key.publicKey), /chmod 600/)
    assert.throws(() => deployScript('ssh-ed25519 invalid'), /Invalid/)
  } finally {
    await resetFilePermissions(key.privateKeyPath)
  }
})

test('OpenSSH config preview and import skip executable directives and detect conflicts atomically', async (t) => {
  const { post } = harness(t, await scratch(t))
  const text = 'Host gw\n User bob\nHost app\n Hostname app.invalid\n Port 2222\n ProxyJump gw\n Compression yes\nHost *\n Include ignored\nHost unsafe\n ProxyCommand ignored'
  const preview = (await post('importConfig', { text })).value
  assert.deepEqual(preview.aliases, ['gw', 'app'])
  assert.deepEqual(preview.skipped, ['*', 'unsafe'])
  assert.equal((await post('list')).value.hosts.length, 0)
  assert.equal((await post('importConfig', { text, confirm: true })).value.hosts, 2)
  assert.equal((await post('importConfig', { text: 'Host new\n' + text, confirm: true })).ok, false)
  const { hosts } = (await post('list')).value
  assert.equal(hosts.length, 2)
  assert.equal(hosts[0].hostKeyPolicy, 'strict')
  assert.equal(hosts[0].jump, 'gw')
  assert.equal(hosts[0].authType, 'agent')
})

function subprocess(dir, code) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e',
      `import { Vault } from './lib/vault.js'
       import { withVaultLock } from './lib/vault-lock.js'
       const dir = process.argv[1]
       const db = new Vault({dir, keyProtection:'file'})
       ${code}`, dir], { windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (b) => { stderr += b })
    child.on('error', reject)
    child.on('close', (exit) => exit === 0 ? resolve() : reject(new Error(stderr || 'worker failed')))
  })
}

test('concurrent processes read fresh data, respect live locks and recover an abandoned lock', async (t) => {
  const dir = await scratch(t)
  const observer = new Vault({ dir, keyProtection: 'file' })
  await Promise.all(['a', 'b', 'c'].map((prefix) => subprocess(dir, `
    for (let i = 0; i < 12; i++) {
      await db.put({alias:'${prefix}' + i})
      await db.putSite({alias:'${prefix}' + i})
    }`)))
  assert.equal((await observer.list()).length, 36)
  assert.equal((await observer.listSites()).length, 36)
  await subprocess(dir, "await db.patch('b1', {description:'fresh'})")
  assert.equal((await observer.get('b1')).description, 'fresh')
  await withVaultLock(dir, () => assert.rejects(withVaultLock(dir, () => assert.fail(), 60), /Vault busy/))
  await subprocess(dir, "await withVaultLock(dir, () => process.exit(0))")
  await observer.putSite({ alias: 'renamed' }, { renameFrom: 'b1' })
  assert.ok(await observer.getSite('renamed'))
  assert.equal(await observer.getSite('b1'), undefined)
  assert.deepEqual((await readdir(dir)).filter((f) => f.includes('lock')), [])
})

test('changing the master password keeps data, invalidates other instances and rejects incorrect passwords', async (t) => {
  const dir = await scratch(t)
  const original = 'master password'
  const open = (masterPassword) => new Vault({ dir, keyProtection: 'passphrase', masterPassword })
  const a = open(original), b = open(original)
  await a.put(record)
  await b.list()
  await assert.rejects(a.changePassword('wrong', 'replacement password'))
  await assert.rejects(a.changePassword(original, 'tiny'))
  await a.changePassword(original, 'replacement password')
  await assert.rejects(b.list())
  assert.ok(b.locked)
  await assert.rejects(b.unlock(original))
  await b.unlock('replacement password')
  await b.changePassword('replacement password', 'second replacement')
  assert.equal((await open('second replacement').get('db')).host, record.host)
  assert.doesNotMatch(await readFile(join(dir, 'key.json'), 'utf8'), /replacement/)
})

test('full backup carries encrypted keys, trust and paused tunnels. Collisions and tampering change nothing', async (t) => {
  const dir = await scratch(t)
  const dest = await scratch(t)
  const source = new Vault({ dir, keyProtection: 'file' })
  const target = new Vault({ dir: dest, keyProtection: 'file' })
  const key = await generateKey(dir, 'ed25519', 'example password', await ensureAskpass(dir), hardenFilePermissions)
  const name = key.privateKeyPath.split(/[\\/]/).pop()
  const restored = join(dest, 'keys', name)
  try {
    const password = 'portable backup'
    const auth = { type: 'key', privateKeyPath: key.privateKeyPath }
    await source.put({ ...record, auth })
    await source.putSite({ ...record, protocol: 'sftp', auth })
    await source.saveTunnel({ alias: 'db', forwards: ['D:10000'] }, 'example')
    await writeFile(source.knownHostsPath, 'example.invalid ' + key.publicKey + '\n')
    const basic = await source.backup(password)
    const full = await source.backup(password, { includeSecrets: true })
    assert.equal(full.format, 'dsh-ssh-vault:backup:v2')
    assert.doesNotMatch(JSON.stringify(full), /PRIVATE KEY|example\.invalid|ssh-ed25519|generated-/)
    const basicDir = await scratch(t)
    const basicTarget = new Vault({ dir: basicDir, keyProtection: 'file' })
    await basicTarget.restore(basic, password)
    assert.deepEqual(await basicTarget.listTunnels({ paused: true }), [])
    assert.deepEqual((await readdir(basicDir)).sort(), ['key.json', 'vault.json'])
    await assert.rejects(basicTarget.restore(full, password), /Alias conflict/)
    await assert.rejects(target.restore(full, 'wrong'))
    await assert.rejects(target.restore({ ...full, format: basic.format }, password))
    await mkdir(join(dest, 'keys'))
    await writeFile(restored, 'existing')
    await assert.rejects(target.restore(full, password), /conflict/)
    assert.equal(await readFile(restored, 'utf8'), 'existing')
    await rm(restored)
    await writeFile(target.knownHostsPath, 'existing trust')
    await assert.rejects(target.restore(full, password), /Conflicting/)
    assert.equal(await readFile(target.knownHostsPath, 'utf8'), 'existing trust')
    await rm(target.knownHostsPath)
    assert.equal((await target.list()).length, 0)
    // Fail the final encrypted write, after installing both key files and trust.
    const blocker = join(dest, `vault.json.${process.pid}.tmp`)
    await mkdir(blocker)
    await assert.rejects(target.restore(full, password))
    assert.deepEqual(await readdir(join(dest, 'keys')), [])
    await assert.rejects(readFile(target.knownHostsPath), { code: 'ENOENT' })
    await rm(blocker, { recursive: true })
    await target.restore(full, password)
    assert.equal((await target.get('db')).auth.privateKeyPath, restored)
    assert.equal((await target.getSite('db')).auth.privateKeyPath, restored)
    assert.deepEqual(await readFile(restored), await readFile(key.privateKeyPath))
    assert.deepEqual(await readFile(target.knownHostsPath), await readFile(source.knownHostsPath))
    assert.deepEqual(await target.listTunnels(), [])
    assert.equal((await target.listTunnels({ paused: true }))[0].forwards[0], 'D:10000')
    const env = { ...process.env, ...askpassEnvironment(await ensureAskpass(dest), 'example password') }
    const checked = await runProcess('ssh-keygen', ['-y', '-f', restored], { env, timeoutMs: 15000 })
    assert.equal(checked.exitCode, 0, checked.stderr)
    assert.equal(checked.stdout.split(' ')[1], key.publicKey.split(' ')[1])
  } finally {
    await resetFilePermissions(key.privateKeyPath)
    await resetFilePermissions(restored)
  }
})

test('settings require explicit full backup approval and audit only the action', async (t) => {
  const dir = await scratch(t)
  const { post, tool } = harness(t, dir, { keyProtection: 'passphrase', audit: true })
  await post('list')
  const password = 'temporary password'
  await post('unlock', { password })
  assert.equal((await post('backup', { password, includeSecrets: true })).ok, false)
  assert.equal((await post('backup', { password, includeSecrets: true, confirm: true })).value.format, 'dsh-ssh-vault:backup:v2')
  const nextPassword = 'new temporary password'
  assert.equal((await post('changePassword', { password, nextPassword })).ok, true)
  await post('lock')
  assert.equal((await post('unlock', { password: nextPassword })).ok, true)
  const audit = await tool('ssh_hosts', { action: 'audit' })
  assert.match(audit, /backup:full/)
  assert.match(audit, /changePassword/)
  assert.doesNotMatch(audit, /temporary password|backup:v2/)
})

test('certificate paths survive both settings forms and reach OpenSSH without path expansion', async (t) => {
  const { post, tool } = harness(t, await scratch(t))
  const cert = 'C:\\My Keys\\test-cert.pub'
  const payload = { ...record, authType: 'key', privateKeyPath: 'C:\\My Keys\\test', certificatePath: cert }
  assert.ok((await post('save', payload)).ok)
  assert.ok((await post('saveSite', { ...payload, protocol: 'sftp' })).ok)
  const state = (await post('list')).value
  for (const row of [state.hosts[0], state.sites[0]]) assert.equal(row.certificatePath, cert)
  const host = { ...record, auth: { type: 'key', privateKeyPath: payload.privateKeyPath, certificatePath: cert } }
  const spec = { record: host, sshConfigFile: 'none' }
  for (const args of [buildSshArgs(spec), buildScpArgs(spec), terminalArgs(spec), buildTunnelArgs({ ...spec, forwards: ['D:1080'] }),
    buildSftpInvocation({ site: host, batchLines: ['pwd'] }).args]) {
    assert.ok(args.includes('CertificateFile="C:/My Keys/test-cert.pub"'))
  }
  const checked = await runProcess('ssh', ['-G', ...buildSshArgs(spec)], { timeoutMs: 5000 })
  assert.equal(checked.exitCode, 0, checked.stderr)
  assert.match(checked.stdout, /certificatefile C:\/My Keys\/test-cert\.pub/i)
  await assert.rejects(tool('ssh_hosts', { action: 'update', alias: 'db', certificatePath: 'C:\\x.pub"\nProxyCommand=bad' }), /certificatePath/)
  await tool('ssh_hosts', { action: 'update', alias: 'db', certificatePath: '' })
  assert.equal((await post('list')).value.hosts[0].certificatePath, '')
})

test('custom curl path is fixed by plugin config, credentials remain in stdin, FTPS session reuse is distinct', () => {
  const opts = { site: { ...record, protocol: 'ftps' }, password: 'temporary secret', operation: 'list', remotePath: '/' }
  const curlExecutable = 'C:\\Program Files\\OpenSSL curl\\curl.exe'
  const invocation = buildCurlInvocation({ ...opts, curlExecutable })
  assert.equal(invocation.executable, curlExecutable)
  assert.deepEqual(invocation.args, ['-K', '-'])
  assert.match(invocation.input, /temporary secret/)
  assert.throws(() => buildCurlInvocation({ ...opts, curlExecutable: 'curl.exe -k' }), /absolute/)
  assert.equal(classifyFtpCategory({ exitCode: 13, stderr: '522 SSL connection failed; session reuse required' }), 'tls-reuse')
})

test('manual login permits console challenges and does not send the target password to askpass', async () => {
  const connection = { record, interactiveAuth: true, sshConfigFile: 'none', secret: 'do-not-forward' }
  const args = terminalArgs(connection)
  const result = await runProcess('ssh', ['-G', ...args], { timeoutMs: 5000 })
  assert.equal(result.exitCode, 0, result.stderr)
  assert.match(result.stdout, /batchmode (no|false)/i)
  assert.match(result.stdout, /kbdinteractiveauthentication (yes|true)/i)
  assert.match(result.stdout, /preferredauthentications publickey,keyboard-interactive,password/i)
  await openTerminal(connection, async (exe, argv, { env }) => {
    assert.equal(env.SSH_ASKPASS_REQUIRE, 'never')
    assert.equal(env.DSH_SSH_ASKPASS_SECRET, undefined)
    assert.doesNotMatch(env.DSH_TERMINAL_ARGS, /do-not-forward/)
    return { exitCode: 0, stdout: '1234' }
  })
})

test('batch targets are distinct on Windows and progress excludes an existing partial file', () => {
  const args = { direction: 'download', local: 'results/{host}/file.bin' }
  assert.equal(batchDestinations(args, ['db', 'web']).get('web').local, 'results/web/file.bin')
  assert.throws(() => batchDestinations(args, ['DB', 'db']), /collision/)
  for (const name of ['..', '../bad', 'CON', 'test.', 'C:dir']) assert.throws(() => batchDestinations(args, [name]))
  assert.throws(() => batchDestinations({ ...args, local: 'one.bin' }, ['db', 'web']))
  assert.equal(progressLine(400, 200, 2000, 1000), 'received 400 B · 40.0% · 100 B/s · ETA 6s\n')
})

test('Windows cmd executes an encoded PowerShell prefix and final digest for literal paths', async (t) => {
  const file = join(await scratch(t), "带 空格'&%file.bin")
  const { createHash } = await import('node:crypto')
  const bytes = Buffer.alloc(150000, 17)
  await writeFile(file, bytes)
  for (const prefix of [undefined, null, 70000, 0]) {
    const command = remoteFileCommand('cmd', file, prefix)
    assert.doesNotMatch(command, /file.bin/)
    const result = await runProcess('cmd.exe', ['/Q', '/D', '/C', command], { timeoutMs: 15000 })
    assert.equal(result.exitCode, 0, result.stderr)
    const digest = createHash('sha256').update(bytes.subarray(0, prefix ?? bytes.length)).digest('hex')
    assert.equal(result.stdout.trim().toLowerCase(), (prefix === undefined ? '' : 'dsh-file 150000 ') + digest)
  }
})

test('POSIX key removal preserves unrelated keys, rejects duplicate matches and never changes the real account', async (t) => {
  const bash = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
  if (!(await import('node:fs')).existsSync(bash)) return t.skip('Git Bash is unavailable')
  const dir = await scratch(t)
  const { spawnSync } = await import('node:child_process')
  const run = (script) => spawnSync(bash, ['--noprofile', '--norc', '-c', 'export HOME="$PWD"; test -f .fixture || exit 101;\n' + script],
    { cwd: dir, windowsHide: true, encoding: 'utf8', env: { ...process.env, BASH_ENV: '', ENV: '' } })
  await writeFile(join(dir, '.fixture'), '')
  const key = await generateKey(dir, 'ed25519', 'example passphrase', await ensureAskpass(dir), hardenFilePermissions)
  try {
    const file = join(dir, '.ssh', 'authorized_keys')
    const first = run(deployScript(key.publicKey))
    if (first.stderr?.includes('NtCreateDirectoryObject')) return t.skip('Git Bash blocked by Windows sandbox')
    assert.equal(first.status, 0, first.stderr)
    assert.equal(run(deployScript(key.publicKey)).status, 0)
    const original = await readFile(file, 'utf8')
    assert.equal(original.trim(), key.publicKey)
    const conflict = original + 'restrict ' + key.publicKey + '\n'
    await writeFile(file, conflict)
    assert.notEqual(run(revokeScript(key.publicKey)).status, 0)
    assert.equal(await readFile(file, 'utf8'), conflict)
    await writeFile(file, '# keep\n' + key.publicKey + '\nssh-ed25519 other key\n')
    const removed = run(revokeScript(key.publicKey))
    assert.equal(removed.status, 0, removed.stderr)
    assert.equal(await readFile(file, 'utf8'), '# keep\nssh-ed25519 other key\n')
    const source = join(dir, 'source.bin')
    await writeFile(source, 'abcdefgh')
    const prefix = run(remoteFileCommand('posix', 'source.bin', 3))
    assert.match(prefix.stdout, /^DSH-FILE 8 ba7816bf/)
  } finally { await resetFilePermissions(key.privateKeyPath) }
})

test('audit settings persist and config export reveals only confirmed connection fields', async (t) => {
  const dir = await scratch(t)
  const { post } = harness(t, dir)
  assert.equal((await post('audit')).value.enabled, false)
  assert.ok((await post('audit', { enabled: true })).value.enabled)
  assert.ok((await post('save', { ...record, authType: 'password', password: 'private-value', compression: true })).ok)
  assert.equal((await post('exportConfig')).ok, false)
  const contents = (await post('exportConfig', { confirm: true })).value
  assert.match(contents, /Host db\n  HostName example.invalid/)
  assert.match(contents, /Compression yes/)
  assert.doesNotMatch(contents, /private-value|password|authType/)
  const reopened = harness(t, dir)
  const audit = (await reopened.post('audit')).value
  assert.ok(audit.enabled)
  assert.ok(audit.entries.some((entry) => entry.action === 'exportConfig'))
  assert.doesNotMatch(JSON.stringify(audit), /private-value|example.invalid/)
  assert.deepEqual((await reopened.post('audit', { alias: 'none' })).value.entries, [])
  assert.equal((await reopened.post('audit', { enabled: false })).value.enabled, false)
  assert.equal(new Audit(join(dir, 'audit'), false).enabled, false)
  const { exportConfig } = await import('../lib/hosts.js')
  assert.throws(() => exportConfig([{ ...record, username: 'user\nProxyCommand unexpected' }]))
  assert.throws(() => exportConfig([record, { ...record, alias: 'DB' }]))
})
