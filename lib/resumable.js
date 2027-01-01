import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, realpath, statfs, unlink } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import { checkResult, parseListing } from './remote-files.js'

export const CHUNK = 4 * 1024 * 1024
export const MAX_TRANSFER = 64 * 1024 ** 3
const leaseMs = 5 * 60 * 1000
const digest = input => createHash('sha256').update(input).digest()
const endpoint = (record, source) => digest(JSON.stringify([source, record.alias, record.createdAt, record.host, record.port,
  record.username, record.protocol, record.ftpsMode, record.jump, record.rootPath])).toString('hex')
const changed = () => new Error('Remote entry changed or unsupported. Refresh first.')
const mismatch = () => new Error('Checkpoint content mismatch. Discard the transfer and start again.')

async function sizeOf(file) {
  const stat = await lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Invalid transfer cache.')
  return stat?.size || 0
}

async function space(file, needed) {
  const { bavail, bsize } = await statfs(file)
  if (bavail * bsize < needed + 16 * 1024 * 1024) throw new Error('Not enough disk space in the transfer cache.')
}

async function readChunk(file, offset, length) {
  const bytes = Buffer.allocUnsafe(length)
  for (let n = 0; n < length;) {
    const { bytesRead } = await file.read(bytes, n, length - n, offset + n)
    if (!bytesRead) throw mismatch()
    n += bytesRead
  }
  return bytes
}

// The Web Crypto client can fingerprint large files without ever allocating
// one full-file ArrayBuffer. Both sides hash the ordered 4 MiB chunk digests.
export async function fingerprint(path, size, signal) {
  if (await sizeOf(path) !== size) throw mismatch()
  const file = await open(path, 'r')
  try {
    const hash = createHash('sha256')
    for (let offset = 0; offset < size; offset += CHUNK) {
      signal?.throwIfAborted()
      hash.update(digest(await readChunk(file, offset, Math.min(CHUNK, size - offset))))
    }
    return hash.digest('hex')
  } finally { await file.close() }
}

export function createTransfers({ vault, tasks, connect, lock, audit, authorize }) {
  const leases = new Map()
  const prepare = async (body, record, current) => {
    const upload = body.operation === 'prepareUpload'
    const { alias, source, name, path, stamp, taskId, size } = body
    if (!Number.isSafeInteger(size) || size < 1 || size > MAX_TRANSFER || (!upload && current?.size !== size)) throw changed()
    if (upload && (typeof body.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(body.fingerprint))) throw mismatch()
    const checkpoint = { alias, source, name, path, size, stamp, upload, endpoint: endpoint(record, source), offset: 0,
      ...(upload ? { fingerprint: body.fingerprint, temporary: 'dsh-' + randomUUID() + '.part' } : {}) }
    const task = await tasks.begin({ id: taskId, alias, name, size, kind: upload ? 'webUpload' : 'webDownload', checkpoint })
    await task.finish('paused', { retain: true })
    return { id: task.id }
  }

  const cachePath = async id => {
    const dir = join(await realpath(vault.dir), 'transfers')
    await mkdir(dir, { mode: 0o700, recursive: true })
    if ((await lstat(dir)).isSymbolicLink() || resolve(await realpath(dir)).toLowerCase() !== resolve(dir).toLowerCase()) {
      throw new Error('Invalid transfer cache.')
    }
    return join(dir, id + '.part')
  }
  const release = async (lease, status = 'paused') => {
    if (lease.closed) return
    lease.closed = true
    clearTimeout(lease.timer)
    leases.delete(lease.task.id)
    const { task, path } = lease
    const retain = !['completed', 'cancelled'].includes(status)
    let offset
    try {
      if (path && retain) {
        // The vault may already be locked. Defer only the byte count with
        // the final disposition, keeping the last encrypted checkpoint.
        offset = await sizeOf(path)
      } else if (path) await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error })
    } catch (error) {
      await task.finish('failed', { retain: true })
      throw error
    }
    await task.finish(status, { retain, offset })
  }
  const pause = lease => {
    lease.controller.abort()
    if (!lease.busy) void release(lease).catch(() => {})
  }
  const claim = async id => {
    const lease = { controller: new AbortController(), busy: true, token: randomUUID() }
    lease.task = await tasks.claim(id, () => pause(lease))
    leases.set(id, lease)
    try {
      lease.path = await cachePath(id)
      const size = await sizeOf(lease.path)
      if (size > lease.task.checkpoint.size) throw mismatch()
      lease.task.checkpoint.offset = size
      return lease
    } catch (error) {
      await release(lease, 'failed')
      throw error
    }
  }

  const remote = async (lease, discard, signal) => {
    const { task, path: localPath } = lease
    const cp = task.checkpoint
    const { source, alias, path, size, upload, stamp, name, temporary } = cp
    const operation = discard ? 'discard' : upload ? 'upload' : 'download'
    const work = async () => {
      const { record, sftp, run, revalidate } = await connect(source, alias, upload ? 'upload' : 'download')
      if (cp.endpoint !== endpoint(record, source)) throw new Error('Connection changed. Refresh first.')
      const invoke = async (op, remotePath, options) => {
        signal.throwIfAborted()
        const result = await run({ operation: op, remotePath, timeoutMs: 86400000, largeTransfer: true, signal, ...options })
        signal.throwIfAborted()
        return checkResult(result, op === 'list')
      }
      const list = async () => {
        const rows = parseListing(await invoke('list', path), sftp)
        if (sftp && rows.path !== path) throw changed()
        return key => rows.entries.find(entry => entry.name === key)
      }
      const target = posix.join(path, name)
      const staged = upload && posix.join(path, temporary)
      const before = await list()
      const part = upload && before(temporary)
      if (part && (part.kind !== 'file' || !part.supported)) throw changed()
      if (discard) {
        if (part) await invoke('delete', staged)
        return
      }
      const checkTarget = rows => {
        const entry = rows(name)
        if (entry?.stamp !== stamp || (entry && (entry.kind !== 'file' || !entry.supported))) throw changed()
      }
      checkTarget(before)
      const verify = async (remotePath, expected) => {
        task.progress('fmVerifying')
        const verifyPath = localPath + '.verify'
        await sizeOf(verifyPath)
        await unlink(verifyPath).catch(error => { if (error.code !== 'ENOENT') throw error })
        await space(vault.dir, size)
        try {
          await invoke('download', remotePath, { localPath: verifyPath })
          if (await fingerprint(verifyPath, size, signal) !== expected) throw mismatch()
        } finally { await unlink(verifyPath).catch(() => {}) }
      }
      if (upload) {
        task.progress('fmVerifying')
        if (await fingerprint(localPath, size, signal) !== cp.fingerprint) throw mismatch()
        if (part?.size > size) throw mismatch()
        task.progress('fmWriting', part?.size || 0)
        if (part?.size !== size) await invoke('upload', staged, { localPath, resume: !!part?.size })
        const stagedEntry = (await list())(temporary)
        if (stagedEntry?.kind !== 'file' || stagedEntry.size !== size) throw mismatch()
        await verify(staged, cp.fingerprint)
        const latest = await list()
        checkTarget(latest)
        if (latest(temporary)?.stamp !== stagedEntry.stamp) throw changed()
        await revalidate?.()
        await invoke('rename', staged, { targetPath: target })
        return
      }
      if (cp.ready && cp.offset === size && await fingerprint(localPath, size, signal) === cp.fingerprint) return
      const offset = cp.offset
      task.progress('fmReading', offset)
      await space(vault.dir, size - offset)
      if (offset < size) {
        const timer = setInterval(() => {
          void sizeOf(localPath).then(bytes => task.progress('fmReading', bytes)).catch(() => {})
        }, 1000)
        try { await invoke('download', target, { localPath, resume: offset > 0 }) }
        finally { clearInterval(timer) }
      }
      checkTarget(await list())
      task.progress('fmVerifying')
      cp.fingerprint = await fingerprint(localPath, size, signal)
      // Reget/REST trust existing bytes. Compare the completed file against
      // an independent remote read on resume before handing it to the browser.
      if (offset > 0) await verify(target, cp.fingerprint)
      cp.ready = true
      cp.offset = size
      await task.save(cp)
      task.progress('fmReceiving', 0)
    }
    return lock(source === 'host' ? alias : 'site:' + alias, () => audit.track('remote-files', alias, 'resume:' + operation, 'settings',
      async () => { await work(); return { exitCode: 0 } }), signal)
  }

  const request = async (body, { req, res, signal }) => {
    const { action, id, token, offset, confirm } = body
    if (confirm !== true) throw new Error('Confirmation required.')
    const opening = action === 'open' || action === 'discard'
    const lease = opening ? await claim(id) : leases.get(id)
    if (!lease || (!opening && (lease.busy || lease.token !== token))) throw new Error('Invalid transfer session.')
    lease.busy = true
    clearTimeout(lease.timer)
    const stop = () => lease.controller.abort()
    signal.addEventListener('abort', stop, { once: true })
    const combined = lease.controller.signal
    const { task, path } = lease
    const cp = task.checkpoint
    try {
      signal.throwIfAborted()
      combined.throwIfAborted()
      if (vault.locked) throw new Error('Vault locked.')
      if (action === 'discard') {
        if (cp.upload && cp.remoteStarted && !body.localOnly) await remote(lease, true, combined)
        await unlink(path + '.verify').catch(error => { if (error.code !== 'ENOENT') throw error })
        await release(lease, 'cancelled')
        return { discarded: true }
      }
      if (authorize && ['open', 'read', 'append'].includes(action) && endpoint(await authorize(cp), cp.source) !== cp.endpoint) {
        throw new Error('Connection changed. Refresh first.')
      }
      if (action === 'open') {
        if (cp.upload && cp.offset < cp.size && body.fingerprint !== cp.fingerprint) throw mismatch()
        if (cp.upload) await space(vault.dir, cp.size - cp.offset)
        task.progress(cp.upload ? 'fmSending' : 'fmReading', cp.offset)
        return { token: lease.token, offset: cp.offset, size: cp.size, chunk: CHUNK }
      }
      if (action === 'pause') {
        await release(lease)
        return { paused: true }
      }
      if (action === 'append' && cp.upload && req && offset === cp.offset) {
        const length = Number(req.headers['content-length'])
        if (!Number.isSafeInteger(length) || length < 1 || length !== Math.min(CHUNK, cp.size - offset)) throw mismatch()
        const buffers = []
        let received = 0
        for await (const chunk of req) {
          combined.throwIfAborted()
          if ((received += chunk.length) > length) throw mismatch()
          buffers.push(chunk)
        }
        if (received !== length || await sizeOf(path) !== offset) throw mismatch()
        await appendChunk(path, Buffer.concat(buffers), combined)
        cp.offset += length
        task.progress('fmSending', cp.offset)
        return { offset: cp.offset }
      }
      if (action === 'run') {
        if (cp.upload) {
          if (cp.offset !== cp.size) throw mismatch()
          cp.remoteStarted = true
          await task.save(cp)
        }
        await remote(lease, false, combined)
        if (cp.upload) await release(lease, 'completed')
        else lease.verified = true
        return { done: cp.upload, fingerprint: cp.fingerprint }
      }
      if (action === 'read' && !cp.upload && lease.verified && Number.isSafeInteger(offset) && offset >= 0 && offset < cp.size) {
        const file = await open(path, 'r')
        let bytes
        try { bytes = await readChunk(file, offset, Math.min(CHUNK, cp.size - offset)) }
        finally { await file.close() }
        combined.throwIfAborted()
        task.progress('fmReceiving', offset + bytes.length)
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length, 'cache-control': 'no-store',
          'x-content-type-options': 'nosniff', 'content-disposition': 'attachment' })
        res.end(bytes)
        return
      }
      if (action === 'finish' && !cp.upload && lease.verified && cp.fingerprint === body.fingerprint) {
        await release(lease, 'completed')
        return { done: true }
      }
      throw new Error('Invalid transfer request.')
    } catch (error) {
      await release(lease, combined.aborted || signal.aborted ? 'paused' : 'failed')
      throw error
    } finally {
      signal.removeEventListener('abort', stop)
      lease.busy = false
      if (!lease.closed) {
        if (combined.aborted) await release(lease)
        else {
          lease.timer = setTimeout(() => pause(lease), leaseMs)
          lease.timer.unref?.()
        }
      }
    }
  }
  return { prepare, request, pauseAll: (source, alias) => {
    for (const lease of leases.values()) {
      const cp = lease.task.checkpoint
      if (!source || (cp.source === source && cp.alias === alias)) pause(lease)
    }
  } }
}

async function appendChunk(path, data, signal) {
  const file = await open(path, 'a', 0o600)
  try { await file.writeFile(data, { signal }); await file.sync() }
  finally { await file.close() }
}
