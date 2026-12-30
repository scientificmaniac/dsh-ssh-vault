// Optional test: node test/files-loopback.mjs with ssh2 available for a disposable server.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../index.js'

const { Server, utils } = createRequire(import.meta.url)('ssh2')
const root = await mkdtemp(join(tmpdir(), 'dsh-files-'))
const files = new Map([['/中文 文件.txt', Buffer.from('你好')], ['/.gitignore', Buffer.from('sample')], ['/demo', null]])
const cleanup = []
const sockets = new Set()
const server = new Server({ hostKeys: [utils.generateKeyPairSync('ed25519').private] }, client => {
  sockets.add(client)
  client.on('close', () => sockets.delete(client))
  client.on('error', () => {})
  client.on('authentication', auth => auth.method === 'password' && auth.password === 'fixture' ? auth.accept() : auth.reject())
  client.on('ready', () => client.on('session', accept => accept().on('sftp', open => {
    const s = open()
    const attrs = value => ({ mode: value === null ? 0o40755 : 0o100644, size: value?.length ?? 0, atime: 10, mtime: 10, uid: 1, gid: 1 })
    const status = (id, ok) => s.status(id, ok ? 0 : 2)
    const name = (filename, value) => ({ filename, longname: filename, attrs: attrs(value) })
    s.on('REALPATH', (id, path) => s.name(id, [name(path === '.' ? '/' : path, null)]))
    for (const op of ['LSTAT', 'FSTAT', 'STAT']) s.on(op, (id, arg) => {
      const path = String(arg)
      if (path === '/') s.attrs(id, attrs(null))
      else if (files.has(path)) s.attrs(id, attrs(files.get(path)))
      else status(id, false)
    })
    let listed = false
    s.on('OPENDIR', (id, dir) => { listed = false; s.handle(id, Buffer.from(dir)) })
    s.on('READDIR', (id, handle) => {
      if (listed || String(handle) !== '/') return s.status(id, 1)
      listed = true
      s.name(id, [...files].map(([key, data]) => name(key.slice(1), data)))
    })
    s.on('MKDIR', (id, path) => { files.set(path, null); status(id, true) })
    for (const op of ['REMOVE', 'RMDIR']) s.on(op, (id, path) => status(id, files.delete(path)))
    s.on('RENAME', (id, a, b) => { files.set(b, files.get(a)); status(id, files.delete(a)) })
    s.on('SETSTAT', id => status(id, true))
    s.on('OPEN', (id, path, flags) => {
      if (flags & 8) files.set(path, Buffer.alloc(0))
      s.handle(id, Buffer.from(path))
    })
    s.on('WRITE', (id, file, offset, data) => {
      files.set(String(file), Buffer.concat([files.get(String(file)).subarray(0, offset), data]))
      status(id, true)
    })
    s.on('READ', (id, file, offset, length) => {
      const content = files.get(String(file))
      if (offset >= content.length) return s.status(id, 1)
      s.data(id, content.subarray(offset, offset + length))
    })
    s.on('CLOSE', id => status(id, true))
    s.on('end', () => {
      if (s.outgoing.state === 'open') s._protocol.exitStatus(s.outgoing.id, 0)
      s.end()
    })
  })))
})
const listen = async service => {
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => service.close())
  return service.address().port
}
try {
  const port = await listen(server)
  let handler
  const ctx = {
    tools: { register() {} }, get() {},
    inject([key], fn) { if (key === 'webServer') fn({ ...ctx, webServer: { register(route) { handler = route.handler } } }) },
    effect(fn) { const stop = fn(); if (stop) cleanup.push(stop) },
  }
  apply(ctx, { vaultDir: root, keyProtection: 'file', sshConfigFile: 'none', vmControl: false, defaultTimeoutMs: 10000 })
  const http = createServer(handler)
  const url = 'http://127.0.0.1:' + await listen(http) + '/ssh-vault/'
  let endpoint
  const post = async (operation, extra = {}, content) => {
    const action = ['save', 'remoteFolders'].includes(operation) ? operation : content ? 'fileUpload' : 'files'
    const body = JSON.stringify({ source: 'host', alias: 'demo', operation, endpoint, confirm: true, path: '/', ...extra })
    const response = await fetch(url + action, {
      method: 'POST', headers: content ? { 'content-type': 'application/octet-stream', 'x-ssh-vault-file': encodeURIComponent(body) }
        : { 'content-type': 'application/json' }, body: content ?? body,
    })
    if (response.headers.get('content-type')?.includes('octet-stream')) return Buffer.from(await response.arrayBuffer())
    const result = await response.json()
    assert.equal(result.ok, true, operation + ': ' + result.error?.message)
    return result.value
  }
  await post('save', { host: '127.0.0.1', port, username: 'demo', authType: 'password', password: 'fixture' })
  const listing = await post('list', { path: undefined })
  endpoint = listing.endpoint
  assert.equal(listing.path, '/')
  assert.equal(listing.entries.length, 3)
  const file = listing.entries.find(entry => entry.name === '中文 文件.txt')
  assert.equal((await post('download', file)).toString(), '你好')
  const original = await post('readText', file)
  assert.equal(original.text, '你好')
  const savedText = await post('saveText', { ...file, revision: original.revision, text: '中文测试\n' })
  assert.equal(savedText.text, '中文测试\n')
  assert.equal(files.get('/中文 文件.txt').toString(), savedText.text)
  assert.ok(![...files.keys()].some(path => path.endsWith('.part')))
  const chunk = async (action, fields, data) => {
    const payload = JSON.stringify({ action, confirm: true, ...fields })
    const res = await fetch(url + (data ? 'transferChunk' : 'transfers'), { method: 'POST',
      headers: data ? { 'content-type': 'application/octet-stream', 'x-ssh-vault-file': encodeURIComponent(payload) }
        : { 'content-type': 'application/json' }, body: data || payload })
    if (res.headers.get('content-type').startsWith('application/octet-stream')) return Buffer.from(await res.arrayBuffer())
    const result = await res.json()
    assert.ok(result.ok, action + ': ' + result.error?.message)
    return result.value
  }
  const bytes = Buffer.alloc(131073, 42)
  const fingerprint = createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest('hex')
  const upload = await post('prepareUpload', { name: 'chunks.bin', size: bytes.length, fingerprint })
  const session = { ...upload, ...await chunk('open', { ...upload, fingerprint }) }
  await chunk('append', { ...session, offset: 0 }, bytes)
  await chunk('pause', session)
  await chunk('run', { ...upload, ...await chunk('open', upload) })
  assert.deepEqual(files.get('/chunks.bin'), bytes)
  const download = await post('prepareDownload', (await post('list')).entries.find(row => row.name === 'chunks.bin'))
  const receiving = { ...download, ...await chunk('open', download) }
  assert.equal((await chunk('run', receiving)).fingerprint, fingerprint)
  assert.deepEqual(await chunk('read', { ...receiving, offset: 0 }), bytes)
  await chunk('finish', { ...receiving, fingerprint })
  const data = Buffer.from([0, 20, 128, 255])
  await post('upload', { name: '二进制 文件.bin' }, data)
  assert.deepEqual(files.get('/二进制 文件.bin'), data)
  await post('mkdir', { name: 'test' })
  const folder = (await post('list')).entries.find(row => row.name === 'test')
  await post('rename', { ...folder, to: 'renamed' })
  await post('delete', { ...folder, name: 'renamed' })
  assert.ok(!files.has('/renamed'))
  const saved = await post('workspace', { path: '/demo' })
  assert.equal((await post('remoteFolders'))[0].path, saved.path)
  console.log('OpenSSH SFTP loopback passed: list, download, editor, upload, chunks, mkdir, rename, rmdir, workspace.')
} finally {
  for (const socket of sockets) socket.destroy()
  for (const stop of cleanup.reverse()) await stop()
  await rm(root, { recursive: true, force: true })
}
