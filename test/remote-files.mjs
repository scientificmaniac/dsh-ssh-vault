import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createRemoteFiles, parseListing, remoteDirectory } from '../lib/remote-files.js'
import { remoteWorkspaces } from '../lib/remote-workspace.js'
import { Vault } from '../lib/vault.js'
import { createVaultApi } from '../lib/vault-api.js'

const listing = [
  'Remote working directory: /home/dev',
  'drwx******    ? 1        1               0 Jan  1  1970 demo',
  '-rw-******    ? 1        1               6 Jan  1  1970 中文 文件.txt',
  'lrwxrwxrwx    1 root root 4 Oct 12 10:45 link -> /dir',
  '-rw-r--r--    1 root root 4 Oct 12 10:45 a*.bin',
].join('\r\n')
test('SFTP, Unix and IIS listings preserve literal file names, unknown formats fail closed', () => {
  const { path, entries } = parseListing(listing, true)
  assert.equal(path, '/home/dev')
  assert.deepEqual(entries.map(entry => entry.supported), [true, true, false, false])
  assert.equal(entries[1].name, '中文 文件.txt')
  assert.equal(parseListing('12-10-26  12:30PM       <DIR>          Project').entries[0].kind, 'dir')
  assert.equal(parseListing('total 5\n-rw-r--r-- 1 user group 5 Jan 12 12:00 .env').entries[0].name, '.env')
  assert.throws(() => parseListing('not a listing'))
  assert.throws(() => parseListing('', true))
  for (const name of ['relative', '/home/..', '/home/./a', '/src/a*', '/src/"', '/a\\b', '/a\nb', '/a[1]']) {
    assert.throws(() => remoteDirectory(name, true))
  }
})

test('mutations reject stale connection, stale metadata, missing confirmation, wildcard and unsupported entries', async () => {
  const operations = []
  const record = { host: 'example.test', username: 'test', alias: 'a' }
  const files = createRemoteFiles({
    lock: (key, task) => task(), audit: { track: (...args) => args.at(-1)() },
    connect: async () => ({ record, sftp: true, run: async options => {
      operations.push(options)
      return { exitCode: 0, stdout: listing }
    } }),
  })
  const options = { signal: new AbortController().signal }
  const base = { alias: 'a', source: 'host', path: '/home/dev' }
  const { endpoint, entries } = await files({ ...base, operation: 'list' }, options)
  const remove = { ...base, ...entries[1], endpoint, operation: 'delete', confirm: true }
  for (const extra of [{ stamp: 'old' }, { name: '../dir' }, { name: 'a*' }, { ...entries[2] },
    { confirm: 'true' }, { operation: 'rename', to: 'demo' }, { operation: 'rename', to: 'b\nbye' }]) {
    await assert.rejects(files({ ...remove, ...extra }, options))
  }
  await assert.rejects(files({ ...remove, operation: 'upload' }, { ...options, req: Readable.from([]) }), /exists/)
  assert.ok(operations.every(item => item.operation === 'list'))
  await files({ ...remove, ...entries[0] }, options)
  assert.equal(operations.at(-1).operation, 'rmdir')
  assert.equal(operations.at(-1).remotePath, '/home/dev/demo')
  record.host = 'different.test'
  await assert.rejects(files(remove, options), /Connection changed/)
})

test('file endpoints respect host rejection and do not accept local paths or JSON uploads', async () => {
  let calls = 0
  const handler = createVaultApi({ remoteFiles: () => { calls++ }, requestRejection: req => req.reject })
  for (const [action, reject, status] of [['files', 401, 401], ['fileUpload', 403, 403], ['fileUpload', undefined, 415], ['files', undefined, 400]]) {
    const req = Object.assign(Readable.from([Buffer.from('{"operation":"upload","localPath":"C:/other"}')]), {
      method: 'POST', url: '/ssh-vault/' + action, headers: { 'content-type': 'application/json' }, reject,
    })
    const res = { writeHead(code) { this.status = code }, end() {} }
    await handler(req, res)
    assert.equal(res.status, status)
  }
  assert.equal(calls, 0)
})

test('workspace associations are encrypted, deduplicated, scoped to sessions, and follow safe renames only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-folder-'))
  const vault = new Vault({ dir, keyProtection: 'file' })
  let text, preStep
  const resources = [{ kind: 'dir', path: 'E:\\project' }]
  const registry = { resolveBySession: id => id === 'session' && { defaultEnvironmentId: 'env' },
    environments: new Map([['env', { resources }]]) }
  const ctx = { get: key => key === 'workspaceRegistry' ? registry : undefined, inject(_, callback) {
    callback({ systemPrompt: { context: spec => { text = spec.text }, getContextOrder: () => 0 },
      on: (event, fn) => { if (event === 'agent/pre-step') preStep = fn } })
  } }
  try {
    const workspace = remoteWorkspaces(ctx, vault, dir)
    const host = await vault.put({ alias: 'db', host: 'test.local', username: 'root', port: 22 })
    const site = await vault.putSite({ alias: 'db', host: 'other.local', username: 'ftp', protocol: 'ftp', port: 21 })
    const a = await workspace.prepare(host, 'host', '/private-name/project')
    const b = await workspace.prepare(site, 'site', '/files')
    assert.deepEqual(await workspace.prepare(host, 'host', '/private-name/project'), a)
    assert.ok((await stat(a.path)).isDirectory())
    assert.ok(!(await readFile(join(dir, 'vault.json'), 'utf8')).includes('/private-name/'))
    resources.push({ kind: 'dir', ...a }, { kind: 'dir', ...b })
    const session = { id: 'session', header: { cwd: 'E:\\project' } }
    const agent = { session }
    const refresh = () => preStep({ agent, step: 1 }, async () => {})
    await refresh()
    assert.match(text({ agent }), /private-name/)
    assert.doesNotMatch(text({ agent }), /test\.local|other\.local/)
    assert.equal(text({ agent: { session: {} } }), '')
    assert.equal(workspace.defaultPath(session, 'host', 'db'), '/private-name/project')
    assert.equal(workspace.defaultPath(session, 'site', 'db'), '/files')
    const child = { id: 'child', header: { origin: 'subagent', parentSession: 'session', cwd: a.path } }
    assert.deepEqual(await workspace.bound(child), [])
    assert.equal(workspace.defaultPath(child, 'host', 'db'), undefined)
    assert.equal(text({ agent: { session: child } }), '')
    session.header.cwd = a.path
    resources.splice(1, 1)
    assert.equal(workspace.defaultPath(session, 'host', 'db'), undefined)
    assert.doesNotMatch(text({ agent }), /private-name/)
    resources.push({ kind: 'dir', ...a })
    ctx.tools = { get: () => undefined, getRegistration: () => ({}) }
    await refresh()
    assert.equal(text({ agent }), '')
    ctx.tools.get = name => name === 'run_code' ? {} : undefined
    await refresh()
    assert.match(text({ agent }), /private-name/)
    ctx.tools.getRegistration = () => undefined
    assert.equal(text({ agent }), '')
    delete ctx.tools
    resources.push({ kind: 'dir', ...await workspace.prepare(host, 'host', '/another') })
    await refresh()
    assert.throws(() => workspace.defaultPath(session, 'host', 'db'), /Multiple/)
    resources.pop()
    await vault.put({ ...host, alias: 'lab' }, { renameFrom: 'db' })
    await refresh()
    assert.equal(workspace.defaultPath(session, 'host', 'lab'), '/private-name/project')
    await vault.put({ ...host, alias: 'lab', host: 'new.local' })
    await vault.removeSite('db')
    await refresh()
    assert.equal(text({ agent }), '')
    assert.deepEqual(await workspace.list(), [])
    assert.ok((await stat(a.path)).isDirectory())
  } finally {
    vault.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
