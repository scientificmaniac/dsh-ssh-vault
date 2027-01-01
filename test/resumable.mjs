import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, rm, readdir, stat, appendFile, rename, unlink, writeFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Vault } from '../lib/vault.js'
import { createVaultApi } from '../lib/vault-api.js'
import { createRemoteFiles } from '../lib/remote-files.js'
import { CHUNK, createTransfers, fingerprint } from '../lib/resumable.js'
import { TaskCenter } from '../lib/task-center.js'

const size = (process.env.DSH_LARGE_TEST ? 257 : 5) * 1024 * 1024 + 3
const fileName = 'transfer.bin'
const data = offset => Buffer.alloc(Math.min(CHUNK, size - offset), offset / CHUNK + 42)
const hash = createHash('sha256')
for (let offset = 0; offset < size; offset += CHUNK) hash.update(createHash('sha256').update(data(offset)).digest())
const digest = hash.digest('hex')

async function fixture(t, masterPassword) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-chunks-'))
  let tasks, api, transfers
  const vault = new Vault({ dir: join(root, 'vault'), keyProtection: masterPassword ? 'passphrase' : 'file',
    masterPassword, onLock: () => transfers.pauseAll() })
  const path = join(root, fileName)
  const record = { alias: 'test', host: 'example.test', port: 21, username: 'demo' }
  const options = { cut: false, resumed: [] }
  const run = async ({ operation, remotePath, targetPath, localPath, resume, signal }) => {
    const remote = join(root, remotePath)
    let stdout = ''
    if (operation === 'list') {
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!entry.isFile()) continue
        const { size } = await stat(join(root, entry.name))
        stdout += '-rw-r--r-- 1 user group ' + size + ' Oct 11 01:02 ' + entry.name + '\n'
      }
    } else if (operation === 'upload' || operation === 'download') {
      const [from, to] = operation === 'upload' ? [localPath, remote] : [remote, localPath]
      const start = resume ? (await stat(to)).size : 0
      if (start) options.resumed.push([operation, start])
      await pipeline(createReadStream(from, { start, end: options.cut ? 123456 : undefined }),
        createWriteStream(to, { flags: start ? 'a' : 'w' }), { signal })
      if (options.cut) {
        options.cut = false
        return { exitCode: 1, stderr: 'interrupted' }
      }
    } else if (operation === 'rename') await rename(remote, join(root, targetPath))
    else if (operation === 'delete') await unlink(remote)
    else assert.fail(operation)
    return { stdout, exitCode: 0 }
  }
  const context = { vault, lock: (_, task) => task(), audit: { track: (...args) => args.pop()() },
    connect: async () => ({ record, run, sftp: false }) }
  const restart = async () => {
    await tasks?.dispose()
    tasks = new TaskCenter(vault)
    transfers = createTransfers({ ...context, tasks })
    const remoteFiles = createRemoteFiles({ ...context, tasks, transfers })
    api = createVaultApi({ vault, tasks, transfers, remoteFiles })
  }
  await restart()
  const server = createServer((req, res) => api(req, res))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const call = async (action, fields = {}, blob) => {
    const payload = JSON.stringify({ action, confirm: true, ...fields })
    const type = blob ? 'transferChunk' : action === 'files' ? 'files' : action === 'list' ? 'tasks' : 'transfers'
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/ssh-vault/' + type, {
      method: 'POST', headers: blob ? { 'content-type': 'application/octet-stream', 'x-ssh-vault-file': encodeURIComponent(payload) }
        : { 'content-type': 'application/json' }, body: blob || payload,
    })
    if (res.headers.get('content-type').startsWith('application/octet-stream')) return Buffer.from(await res.arrayBuffer())
    const result = await res.json()
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const prepare = async (upload = true, extra = {}) => {
    const base = { source: 'site', alias: record.alias, path: '/' }
    const { entries, endpoint } = await call('files', { ...base, operation: 'list' })
    const { id } = await call('files', { ...base, endpoint, size, fingerprint: digest, taskId: randomUUID(),
      operation: upload ? 'prepareUpload' : 'prepareDownload', name: fileName,
      stamp: entries.find(entry => entry.name === fileName)?.stamp, ...extra })
    return id
  }
  const lease = async (id, extra) => ({ id, ...await call('open', { id, fingerprint: digest, ...extra }) })
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    await tasks.dispose()
    vault.dispose()
    await rm(root, { recursive: true, force: true })
  })
  return { options, record, call, prepare, lease, restart, path, vault }
}

test('locking a transfer retains its paused status and byte count until unlock', async t => {
  const password = 'temporary vault password'
  const { call, prepare, lease, vault } = await fixture(t, password)
  const id = await prepare()
  const session = await lease(id)
  await call('append', { ...session, offset: 0 }, data(0))
  await vault.lock()
  await vault.unlock(password)
  let row
  for (let n = 0; n < 50; n++) {
    row = (await call('list')).items[0]
    if (row.status !== 'running') break
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(row.status, 'paused')
  assert.equal(row.bytes, CHUNK)
  assert.ok(row.resumable)
  const reopened = await lease(id)
  assert.equal(reopened.offset, CHUNK)
  await call('pause', reopened)
})

test(size + ' bytes: browser chunks, Host restart, remote upload interruption, resume, verify and rename', async t => {
  const { call, prepare, lease, restart, path, options, vault } = await fixture(t)
  const id = await prepare()
  let session = await lease(id)
  await assert.rejects(lease(id))
  await assert.rejects(call('append', { ...session, token: 'wrong', offset: 0 }, data(0)))
  await call('append', { ...session, offset: 0 }, data(0))
  await call('pause', session)
  await restart()
  await assert.rejects(lease(id, { fingerprint: '1'.repeat(64) }), /mismatch/)
  session = await lease(id)
  assert.equal(session.offset, CHUNK)
  for (let offset = CHUNK; offset < size; offset += CHUNK) await call('append', { ...session, offset }, data(offset))
  options.cut = true
  await assert.rejects(call('run', session))
  await assert.rejects(stat(path), { code: 'ENOENT' })
  const [{ bytes, resumable }] = (await call('list')).items
  assert.equal(bytes, size)
  assert.ok(resumable)
  await restart()
  session = await lease(id, { fingerprint: undefined })
  assert.ok((await call('run', session)).done)
  assert.equal(await fingerprint(path, size), digest)
  assert.deepEqual(options.resumed, [['upload', 123457]])
  assert.deepEqual(await readdir(join(vault.dir, 'transfers')), [])
  assert.equal((await call('list')).items[0].status, 'completed')
})

test(size + ' bytes: download reuses remote and browser offsets, retaining the Host cache until final acknowledgment', async t => {
  const { call, prepare, lease, restart, path, options } = await fixture(t)
  for (let offset = 0; offset < size; offset += CHUNK) await appendFile(path, data(offset))
  const id = await prepare(false)
  options.cut = true
  await assert.rejects(call('run', await lease(id)))
  await restart()
  let session = await lease(id)
  assert.equal(session.offset, 123457)
  assert.equal((await call('run', session)).fingerprint, digest)
  assert.deepEqual(options.resumed, [['download', 123457]])
  assert.ok((await call('read', { ...session, offset: 0 })).equals(data(0)))
  await call('pause', session)
  await restart()
  session = await lease(id)
  await call('run', session)
  for (let offset = CHUNK; offset < size; offset += CHUNK) {
    assert.ok((await call('read', { ...session, offset })).equals(data(offset)))
  }
  await call('finish', { ...session, fingerprint: digest })
  await assert.rejects(lease(id))
})

test('reject stale connections, over-limit data, missing confirmations, incorrect offsets and remote target changes', async t => {
  const { prepare, path, record, call, lease } = await fixture(t)
  await assert.rejects(prepare(true, { size: 65 * 1024 ** 3 }))
  await assert.rejects(prepare(true, { confirm: false }))
  const id = await prepare()
  await assert.rejects(call('append', { ...await lease(id), offset: 1 }, data(0)))
  await call('discard', { id })
  await writeFile(path, 'one')
  const file = await prepare(false, { size: 3 })
  record.host = 'different.test'
  await assert.rejects(call('run', await lease(file)), /Connection changed/)
  record.host = 'example.test'
  await writeFile(path, 'changed')
  await assert.rejects(call('run', await lease(file)), /entry changed/)
  await call('discard', { id: file })
  assert.ok((await call('list')).items.every(row => row.status === 'cancelled'))
})

test('a corrupt prefix on a resumed download fails verification', async t => {
  const { prepare, path, call, lease, options, vault } = await fixture(t)
  await writeFile(path, Buffer.alloc(130000, 7))
  const id = await prepare(false, { size: 130000 })
  options.cut = true
  await assert.rejects(call('run', await lease(id)))
  await writeFile(join(vault.dir, 'transfers', id + '.part'), 'wrong')
  await assert.rejects(call('run', await lease(id)), /mismatch/)
  await call('discard', { id })
})
