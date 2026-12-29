/**
 * File-manager requests use a saved connection and one literal directory entry.
 * The browser never supplies a local pathname, a batch line or a shell command.
 */
import { createReadStream, createWriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { buildSftpBatchLines, buildSftpInvocation, makeScratchDir, resolveRemotePath } from './ftp.js'
import { runProcess, sshEnvironment } from './ssh.js'

export const MAX_FILE_BYTES = 256 * 1024 * 1024
const MAX_LIST = 8 * 1024 * 1024
const operations = new Set(['list', 'mkdir', 'rename', 'delete', 'download', 'upload', 'workspace'])

function segment(name) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || name !== name.trim()
    || /[\x00-\x1f\x7f/\\\uFFFD]/u.test(name) || Buffer.byteLength(name) > 255) {
    throw new Error('Invalid or unsupported file name.')
  }
  return name
}

function literal(value, sftp) {
  // Reject glob metacharacters even inside quotes. SFTP commands differ in how they unescape them.
  if (sftp && /["*?[\]{}]/u.test(value)) throw new Error('Unsupported SFTP path character.')
  return value
}

export function remoteDirectory(value, sftp) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 4096) throw new Error('Expected an absolute remote directory.')
  for (const part of value.split('/')) if (part) segment(part)
  return literal(posix.normalize(value).replace(/\/$/, '') || '/', sftp)
}

// The SFTP client formats its own numeric long listing. FTP servers typically return Unix or IIS LIST.
// Refuse incomplete / ambiguous listings before making decisions about overwrites.
export function parseListing(raw, sftp = false) {
  let path
  const entries = []
  const seen = new Set()
  for (const line of raw.split(/\r?\n/)) {
    if (!line || /^total\s+\d+\s*$/.test(line)) continue
    if (sftp && !path && line.startsWith('Remote working directory: ')) {
      path = remoteDirectory(line.slice('Remote working directory: '.length), true)
      continue
    }
    const unix = /^([dlbcpfs-][rwxStTs*-]{9})[+@.]?\s+(?:\d+|\?)\s+\S+\s+\S+\s+(\d+)\s+(\S+\s+\d+\s+[\d:]+) (.*)$/.exec(line)
    const dos = /^(\d{2}[-/]\d{2}[-/]\d{2,4}\s+\d+:\d+(?:AM|PM)?)\s+(<DIR>|\d+)\s+(.+)$/i.exec(line)
    if (!unix && !dos) throw new Error('Unsupported directory listing format.')
    const mode = unix?.[1]
    const kind = mode ? ({ d: 'dir', '-': 'file', l: 'link' }[mode[0]] ?? 'other')
      : dos[2].toUpperCase() === '<DIR>' ? 'dir' : 'file'
    const name = unix ? (kind === 'link' ? unix[4].split(' -> ')[0] : unix[4]) : dos[3]
    if (name === '.' || name === '..') continue
    if (seen.has(name) || entries.length >= 20000) throw new Error('Directory is too large or contains duplicate names.')
    seen.add(name)
    const size = Number(unix ? unix[2] : kind === 'dir' ? 0 : dos[2])
    const modified = unix ? unix[3] : dos[1]
    if (!Number.isSafeInteger(size)) throw new Error('Unsupported file size.')
    let supported = kind === 'file' || kind === 'dir'
    try { literal(segment(name), sftp) } catch { supported = false }
    entries.push({ name, kind, size, modified, mode, supported, stamp: JSON.stringify([kind, size, modified, mode]) })
  }
  if (sftp && !path) throw new Error('SFTP did not report its working directory.')
  return { path, entries }
}

export function sftpRunner(connection, executable) {
  const { record, knownHostsPath, connectTimeoutSec, sshConfigFile, secret, askpassPath, bindAddress } = connection
  return async ({ operation, remotePath, targetPath, localPath, signal, timeoutMs }) => {
    const lines = operation === 'list'
      ? [...(remotePath ? ['cd "' + remotePath + '"'] : []), 'pwd', 'ls -lan']
      : buildSftpBatchLines({ operation, remotePath, targetPath, localPath: localPath?.replaceAll('\\', '/') })
    const { args, input } = buildSftpInvocation({
      site: record, knownHostsPath, connectTimeoutSec, sshConfigFile, bindAddress,
      batchLines: [...lines.map(line => '@' + line), '@bye'],
    })
    return runProcess(executable, args, {
      input, signal, timeoutMs, maxOutputBytes: MAX_LIST,
      env: { ...process.env, ...sshEnvironment(record, askpassPath, secret), LC_ALL: 'C' },
    })
  }
}

function checkResult(result, listing) {
  if (result.aborted) throw new Error('Transfer cancelled.')
  if (result.timedOut) throw new Error('Remote operation timed out.')
  if (result.exitCode !== 0) {
    // Do not return the client's stderr (addresses, user names or local key paths).
    const detail = String(result.stderr || '')
    if (/Host key verification|IDENTIFICATION HAS CHANGED/i.test(detail)) throw new Error('Host key verification failed.')
    if (/denied|permission|530/i.test(detail)) throw new Error('Access denied. Check login and permissions.')
    if (/not found|no such file|550/i.test(detail)) throw new Error('Path unavailable. Check the directory and permissions.')
    if (/ENOENT/.test(detail)) throw new Error('File transfer client unavailable.')
    throw new Error('Remote operation failed. Test the connection and check permissions.')
  }
  if (listing && result.stdoutTruncated) throw new Error('Directory listing too large. Enter a subdirectory path.')
  return result.stdout
}

export function createRemoteFiles({ connect, lock, workspace, audit, timeoutMs }) {
  // Reject a queued operation if its alias now points to another endpoint.
  const salt = randomBytes(32)
  return async (body, { req, res, signal }) => {
    const { alias, source, operation, name, stamp, confirm } = body
    if (!operations.has(operation) || !['host', 'site'].includes(source)
      || typeof alias !== 'string' || !/^[\w.-]+$/.test(alias)) throw new Error('Invalid file request.')
    if ((operation === 'upload' && !req) || (operation === 'download' && !res)) throw new Error('Binary request required.')
    if (!['list', 'download'].includes(operation) && confirm !== true) throw new Error('Confirmation required.')
    if (!['list', 'workspace'].includes(operation)) segment(name)
    if (operation === 'rename') segment(body.to)
    const perform = async () => {
      signal.throwIfAborted()
      const { record, run, sftp } = await connect(source, alias)
      const endpoint = createHmac('sha256', salt).update(JSON.stringify([
        source, alias, record.createdAt, record.host, record.port, record.username, record.protocol, record.ftpsMode, record.jump,
      ])).digest('base64url')
      if (operation !== 'list' && body.endpoint !== endpoint) throw new Error('Connection changed. Refresh first.')
      const directory = body.path === undefined && operation === 'list'
        ? source === 'host' ? undefined : remoteDirectory(resolveRemotePath('', record.rootPath), sftp)
        : remoteDirectory(body.path, sftp)
      const invoke = async (op, remotePath, options = {}) => {
        signal.throwIfAborted()
        return checkResult(await run({ operation: op, remotePath, signal, timeoutMs, ...options }), op === 'list')
      }
      const list = async () => {
        const listing = parseListing(await invoke('list', directory), sftp)
        listing.path ??= directory
        if (operation !== 'list' && listing.path !== directory) throw new Error('Directory changed. Refresh first.')
        return listing
      }
      const listing = await list()
      if (operation === 'list') return { ...listing, endpoint }
      if (operation === 'workspace') return workspace(record, source, directory)
      const remote = posix.join(directory, literal(name, sftp))
      const find = (items, key) => items.entries.find(entry => entry.name === key)
      const current = find(listing, name)
      const unchanged = (entry) => {
        if (entry?.stamp !== stamp || (entry && !entry.supported)) throw new Error('Remote entry changed or unsupported. Refresh first.')
      }
      unchanged(current)
      if (operation === 'mkdir') {
        if (current) throw new Error('Name already exists.')
        await invoke('mkdir', remote)
      } else if (operation === 'rename') {
        if (!current || find(listing, body.to)) throw new Error('Source missing or target exists.')
        await invoke('rename', remote, { targetPath: posix.join(directory, literal(body.to, sftp)) })
      } else if (operation === 'delete') {
        if (!current) throw new Error('Entry missing.')
        await invoke(current.kind === 'dir' ? 'rmdir' : 'delete', remote)
      } else {
        if (operation === 'upload' && current && body.replace !== true) throw new Error('Name already exists.')
        if (current && current.kind !== 'file') throw new Error('Regular files only.')
        const scratch = await makeScratchDir()
        const localPath = join(scratch.dir, 'content')
        try {
          if (operation === 'download') {
            if (!current || current.size > MAX_FILE_BYTES) throw new Error('Missing file or file exceeds 256 MiB.')
            await invoke('download', remote, { localPath })
            const { size } = await stat(localPath)
            if (size !== current.size || size > MAX_FILE_BYTES) throw new Error('Remote size changed. Refresh first.')
            res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size,
              'content-disposition': 'attachment', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
            await pipeline(createReadStream(localPath), res, { signal })
          } else {
            const size = Number(req.headers['content-length'])
            if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES) throw new Error('Upload requires a size of 0–256 MiB.')
            await pipeline(req, createWriteStream(localPath, { flags: 'wx', mode: 0o600 }), { signal })
            if ((await stat(localPath)).size !== size) throw new Error('Incomplete upload.')
            // Never stream a partial file over the destination. Recheck just before publishing.
            const temporary = posix.join(directory, 'dsh-' + randomUUID() + '.part')
            try {
              await invoke('upload', temporary, { localPath })
              const latest = await list()
              unchanged(find(latest, name))
              const staged = find(latest, posix.basename(temporary))
              if (staged?.kind !== 'file' || staged.size !== size) throw new Error('Incomplete remote upload.')
              await invoke('rename', temporary, { targetPath: remote })
            } catch (error) {
              await invoke('delete', temporary).catch(() => {})
              throw error
            }
          }
        } finally {
          await scratch.cleanup()
        }
      }
      return { done: true }
    }
    const task = async () => ({ exitCode: 0, value: await perform() })
    return (await lock(source === 'host' ? alias : 'site:' + alias, () =>
      audit.track('remote-files', alias, operation, 'settings', task), signal)).value
  }
}
