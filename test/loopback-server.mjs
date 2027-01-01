// Disposable in-memory SSH/SFTP server. Never interpret client commands or touch host files.
import { createRequire } from 'node:module'
const { Server, utils } = createRequire(import.meta.url)('ssh2')

export function loopbackServer(files, { onRead, onShell, onExec } = {}) {
  const sockets = new Set()
  const server = new Server({ hostKeys: [utils.generateKeyPairSync('ed25519').private] }, client => {
    sockets.add(client)
    client.on('close', () => sockets.delete(client))
    client.on('error', () => {})
    client.on('authentication', auth => auth.method === 'password' && auth.username === 'demo'
      && auth.password === 'fixture' ? auth.accept() : auth.reject())
    client.on('ready', () => client.on('session', accept => {
      const session = accept()
      if (onShell) {
        session.on('pty', accept => accept())
        session.on('window-change', accept => accept?.())
        session.on('shell', open => onShell(open(), client))
      }
      if (onExec) session.on('exec', open => onExec(open(), client))
      session.on('sftp', open => serveFiles(open, client))
    }))
  })
  function serveFiles(open, client) {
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
      if (onRead?.(String(file), client)) return
      const content = files.get(String(file))
      if (offset >= content.length) return s.status(id, 1)
      s.data(id, content.subarray(offset, offset + length))
    })
    s.on('CLOSE', id => status(id, true))
    s.on('end', () => {
      if (s.outgoing.state === 'open') s._protocol.exitStatus(s.outgoing.id, 0)
      s.end()
    })
  }
  return { server, closeClients: () => { for (const socket of sockets) socket.end() } }
}
