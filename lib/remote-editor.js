import { createHmac, randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { makeScratchDir } from './ftp.js'

// Leave room for worst-case JSON escaping in the 512 KiB settings request.
export const MAX_EDIT_BYTES = 192 * 1024
const MAX_LINES = 8000
const failure = (code, message, details) => Object.assign(new Error(message), { code, details })
const unsupported = () => failure('editUnsupported', 'Use a UTF-8 text file with consistent LF or CRLF line endings.')
const tooLarge = () => failure('editTooLarge', 'Text editing is limited to 192 KiB and 8000 lines.')
const stale = () => failure('editUnavailable', 'The remote file is missing, changed or no longer editable. Refresh first.')

function checkText(text) {
  if (typeof text !== 'string' || /[\x00-\x08\x0b-\x1f\x7f-\x9f\ud800-\udfff]/u.test(text)) throw unsupported()
  if (Buffer.byteLength(text) > MAX_EDIT_BYTES || text.split('\n').length > MAX_LINES) throw tooLarge()
}

function unpack(bytes) {
  let text
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { throw unsupported() }
  const bom = text.startsWith('\ufeff')
  if (bom) text = text.slice(1)
  const eol = text.includes('\r\n') ? 'CRLF' : 'LF'
  if (eol === 'CRLF') {
    if (/(?<!\r)\n/.test(text)) throw unsupported()
    text = text.replaceAll('\r\n', '\n')
  }
  checkText(text)
  return { text, bom, eol }
}

function encode(text, { eol, bom }) {
  checkText(text)
  const bytes = Buffer.from((bom ? '\ufeff' : '') + (eol === 'CRLF' ? text.replaceAll('\n', '\r\n') : text))
  if (bytes.length > MAX_EDIT_BYTES) throw tooLarge()
  return bytes
}

// Only stage traditional Unix permission bits. Never replicate setuid, setgid
// or sticky bits on a newly created file. Some SFTP servers mask bits with '*'.
function modeBits(mode) {
  if (!mode || mode.includes('*')) return
  if (!/^-(?:[r-][w-][x-]){3}$/.test(mode)) throw unsupported()
  return parseInt(mode.slice(1).replace(/-/g, '0').replace(/[rwx]/g, '1'), 2).toString(8).padStart(3, '0')
}

export async function editRemoteText({ body, current, remote, invoke, list, salt, signal, revalidate }) {
  const { operation, name, endpoint, revision, stamp } = body
  const creating = operation === 'createText'
  const saving = operation === 'saveText' || creating
  if (creating) {
    if (current || stamp !== undefined) throw new Error('Name already exists.')
    checkText(body.text)
  } else if (saving) {
    if (typeof revision !== 'string' || !/^[\w-]{43}$/.test(revision)) throw stale()
    checkText(body.text)
  }
  const eligible = entry => {
    if (entry?.kind !== 'file' || !entry.supported) throw stale()
    if (entry.size > MAX_EDIT_BYTES) throw tooLarge()
  }
  if (!creating) eligible(current)
  if (!saving && stamp !== current.stamp) throw stale()
  const scratch = await makeScratchDir()
  const lookup = (listing, key = name) => listing.entries.find(row => row.name === key)
  const download = async (path, entry) => {
    eligible(entry)
    const localPath = join(scratch.dir, randomUUID())
    await invoke('download', path, { localPath })
    signal.throwIfAborted()
    if ((await stat(localPath)).size !== entry.size) throw stale()
    return readFile(localPath, { signal })
  }
  const read = async entry => {
    const bytes = await download(remote, entry)
    const snapshot = { ...unpack(bytes), bytes: bytes.length, stamp: entry.stamp,
      revision: createHmac('sha256', salt).update(JSON.stringify([endpoint, remote, entry.stamp])).update(bytes).digest('base64url') }
    return { snapshot, bytes }
  }
  const unchanged = async entry => {
    if (creating) {
      if (entry) throw new Error('Name already exists.')
      return { snapshot: { eol: 'LF', bom: false } }
    }
    const result = await read(entry)
    if (result.snapshot.revision !== revision || entry.stamp !== stamp) {
      throw failure('editConflict', 'Remote text changed. Review the latest version before saving.', result.snapshot)
    }
    return result
  }
  try {
    if (!saving) return (await read(current)).snapshot
    const original = await unchanged(current)
    const bytes = encode(body.text, original.snapshot)
    if (!creating && bytes.equals(original.bytes)) return original.snapshot
    const mode = modeBits(current?.mode)
    const localPath = join(scratch.dir, 'draft')
    await writeFile(localPath, bytes, { flag: 'wx', mode: 0o600, signal })
    const temporary = posix.join(posix.dirname(remote), 'dsh-' + randomUUID() + '.part')
    try {
      await invoke('upload', temporary, { localPath })
      const staged = lookup(await list(), posix.basename(temporary))
      if (staged?.kind !== 'file' || staged.size !== bytes.length || !(await download(temporary, staged)).equals(bytes)) {
        throw failure('editStage', 'The staged copy could not be verified.')
      }
      if (mode && current.mode !== staged.mode) await invoke('chmod', temporary, { mode })
      // Compare the target bytes again after the potentially slow upload.
      const latest = await list()
      const checked = lookup(latest, posix.basename(temporary))
      if (checked?.kind !== 'file' || checked.size !== bytes.length || (mode && checked.mode !== current.mode)) {
        throw failure('editStage', 'The staged copy could not be verified.')
      }
      await unchanged(lookup(latest))
      await revalidate?.()
      await invoke('rename', temporary, { targetPath: remote })
    } catch (error) {
      await invoke('delete', temporary).catch(() => {})
      throw error
    }
    try {
      const saved = await read(lookup(await list()))
      if (saved.bytes.equals(bytes)) return saved.snapshot
    } catch { /* The rename succeeded but the new revision could not be verified. */ }
    throw failure('editUnverified', 'Saved but not verified. Reopen the file before trying again.')
  } finally {
    await scratch.cleanup()
  }
}
