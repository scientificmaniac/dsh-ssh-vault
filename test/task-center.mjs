import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { Vault } from '../lib/vault.js'
import { createVaultApi } from '../lib/vault-api.js'
import { TaskCenter } from '../lib/task-center.js'
import { startBackgroundJob } from '../lib/background.js'

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-tasks-'))
  const vault = new Vault({ dir, keyProtection: 'file', ...options })
  const tasks = new TaskCenter(vault)
  const api = createVaultApi({ vault, tasks, requestRejection: req => req.reject })
  const post = async (body, reject, type = 'application/json') => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url: '/ssh-vault/tasks', headers: { 'content-type': type }, reject,
    })
    const res = { writeHead(code) { this.status = code }, end(body) { this.body = body } }
    await api(req, res)
    return res.status === 200 ? JSON.parse(res.body) : res.status
  }
  t.after(async () => {
    await tasks.dispose()
    vault.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  return { tasks, vault, dir, post }
}

const spec = { record: { alias: 'private-demo', host: 'example.test' }, command: 'do-not-persist-input' }
test('task journal survives an abrupt Host exit and preserves completed results without replay', async t => {
  const { tasks, dir, vault } = await fixture(t)
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', [
    'import { Vault } from ' + JSON.stringify(new URL('../lib/vault.js', import.meta.url).href),
    'import { TaskCenter } from ' + JSON.stringify(new URL('../lib/task-center.js', import.meta.url).href),
    'const tasks = new TaskCenter(new Vault({ dir: process.argv[1], keyProtection: "file" }))',
    'const row = await tasks.begin({ kind: "command", alias: "crash-test" })',
    'await row.running("test-42")',
    'process.exit(0)',
  ].join('\n'), dir])
  let hooks
  const id = await startBackgroundJob({ start: def => {
    hooks = def.run({ append() {} })
    return 'ssh-123'
  } }, spec, { owner: 'secret-session', tasks, kind: 'command', runner: async ({ onData }) => {
    onData('do-not-persist-output', 'stdout')
    return { exitCode: 7, notes: ['sensitive diagnostic'] }
  } })
  assert.equal(id, 'ssh-123')
  assert.equal((await hooks.done).status, 'failed')
  const rows = (await tasks.request()).items
  const failed = rows.find(row => row.jobId === id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.exitCode, 7)
  assert.equal(rows.find(row => row.jobId === 'test-42').status, 'interrupted')
  assert.doesNotMatch(JSON.stringify(rows), /do-not-persist|secret-session|example\.test|sensitive diagnostic|"pid"|machine/)
  assert.doesNotMatch(await readFile(join(dir, 'vault.json'), 'utf8'), /private-demo|crash-test|ssh-123/)
  const next = new TaskCenter(new Vault({ dir, keyProtection: 'file' }))
  assert.deepEqual((await next.request()).items, rows)
  await next.dispose()
  next.vault.dispose()
  const copy = new Vault({ dir: join(dir, 'copy'), keyProtection: 'file' })
  const password = 'temporary test password'
  await copy.restore(await vault.backup(password), password)
  assert.equal((await copy.taskRecords(rows => ({ value: rows.length }))), 0)
  copy.dispose()
})

test('cancellation is confirmed, scoped to the live owner and keeps the original job hook', async t => {
  const { tasks, vault, post } = await fixture(t)
  let hooks
  const other = new TaskCenter(vault)
  await startBackgroundJob({ start: def => { hooks = def.run({ append() {} }); return 'ssh-2' } }, spec, {
    tasks, kind: 'upload', runner: ({ signal }) => new Promise(resolve =>
      signal.addEventListener('abort', () => resolve({ exitCode: 0 }))),
  })
  const [row] = (await post({})).value.items
  assert.equal(row.cancellable, true)
  const payload = { action: 'cancel', id: row.id, confirm: true }
  assert.equal(await post(payload, 403), 403)
  assert.equal(await post(payload, undefined, 'text/plain'), 415)
  assert.equal((await post({ ...payload, confirm: false })).ok, false)
  assert.equal((await other.request()).items[0].cancellable, false)
  await assert.rejects(other.request(payload))
  assert.equal((await other.request({ action: 'clear', confirm: true })).cleared, 0)
  assert.equal((await post(payload)).ok, true)
  assert.equal((await hooks.done).status, 'killed')
  assert.equal((await other.request()).items[0].status, 'cancelled')
  assert.equal((await post({ action: 'clear', confirm: true })).value.cleared, 1)
  await other.dispose()
})

test('a locked vault hides tasks and defers the final status until unlock', async t => {
  const password = 'test password for lock'
  const { tasks, post, vault } = await fixture(t, { keyProtection: 'passphrase', masterPassword: password })
  const job = await tasks.begin({ kind: 'syncApply', alias: 'demo' })
  await job.running()
  await vault.lock()
  assert.equal((await post({})).error.code, 'locked')
  await job.finish('completed')
  await vault.unlock(password)
  assert.equal((await post({})).value.items[0].status, 'completed')
})

test('history retention and clearing leave active and resumable records untouched', async t => {
  const { tasks, vault } = await fixture(t)
  await vault.taskRecords(rows => {
    for (let n = 0; n < 201; n++) rows.push({ id: String(n), status: 'completed', updated: n })
    return { changed: true }
  })
  const a = await tasks.begin({ kind: 'command' })
  const b = await tasks.begin({ kind: 'webDownload', checkpoint: {
    path: '/project', source: 'host', endpoint: 'private-endpoint', fingerprint: 'private-hash',
  } })
  await b.finish('paused', { retain: true })
  const { items } = await tasks.request()
  assert.equal(items.length, 202)
  assert.ok(!items.some(item => item.id === '0'))
  const paused = items.find(item => item.resumable)
  assert.equal(paused.path, '/project')
  assert.equal(paused.source, 'host')
  assert.doesNotMatch(JSON.stringify(items), /private-|checkpoint/)
  assert.equal((await tasks.request({ action: 'clear', confirm: true })).cleared, 200)
  assert.equal((await tasks.request()).items.length, 2)
  await a.finish('cancelled')
})
