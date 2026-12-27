import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { win32 as path } from 'node:path'
import { shellQuote } from './ssh.js'
import { fileHash } from './transfer.js'

const maxBytes = 64 * 1024
const maxLines = 2000
const hash = (value) => createHash('sha256').update(value).digest('hex')
const lines = (text) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
const eligible = (text) => typeof text === 'string' && Buffer.byteLength(text) <= maxBytes
  && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd]|\r(?!\n)/.test(text) && lines(text).length <= maxLines

// Keep line endings, BOM and a missing final newline part of the comparison.
// A shortest edit script is bounded by maxLines on both axes.
function stableChanges(base, side) {
  const width = side.length + 1
  const grid = new Uint16Array((base.length + 1) * width)
  for (let i = base.length - 1; i >= 0; i--) {
    for (let j = side.length - 1; j >= 0; j--) {
      const p = i * width + j
      grid[p] = base[i] === side[j] ? 1 + grid[p + width + 1] : Math.max(grid[p + 1], grid[p + width])
    }
  }
  // A match belongs to an optimal alignment iff its prefix and suffix
  // lengths plus one equal the full LCS length. Two candidates at the same
  // rank are ambiguous even if only the side's line number differs.
  const prefix = new Uint16Array(width)
  const matches = []
  for (let i = 0; i < base.length; i++) {
    let diagonal = 0
    for (let j = 0; j < side.length; j++) {
      const above = prefix[j + 1]
      if (base[i] === side[j]) {
        prefix[j + 1] = diagonal + 1
        if (diagonal + 1 + grid[(i + 1) * width + j + 1] === grid[0]) {
          if (matches[diagonal]) return
          matches[diagonal] = [i, j]
        }
      } else prefix[j + 1] = Math.max(above, prefix[j])
      diagonal = above
    }
  }
  const edits = []
  let start = 0, from = 0
  matches.push([base.length, side.length])
  for (const [end, to] of matches) {
    if (start !== end || from !== to) edits.push({ start, end, text: side.slice(from, to).join('') })
    start = end + 1
    from = to + 1
  }
  return edits
}

export function mergeText(ancestor, local, remote) {
  if (![ancestor, local, remote].every(eligible)) return
  const base = lines(ancestor)
  const left = stableChanges(base, lines(local))
  const right = stableChanges(base, lines(remote))
  if (!left || !right) return
  const edits = [...left, ...right]
    .sort((a, b) => a.start - b.start || a.end - b.end)
  let cursor = 0, previous
  const result = []
  for (const edit of edits) {
    if (previous && edit.start === previous.start && edit.end === previous.end && edit.text === previous.text) continue
    // Insertions at the same position, or on an edited boundary, are ambiguous.
    if (edit.start < cursor || (previous && edit.start === cursor
      && (edit.start === edit.end || previous.start === previous.end))) return
    result.push(...base.slice(cursor, edit.start), edit.text)
    previous = edit
    cursor = edit.end
  }
  const text = result.join('') + base.slice(cursor).join('')
  if (eligible(text)) return text
}

async function readText(file, expected, signal) {
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size > maxBytes) return
  const data = await readFile(file, { signal })
  const text = data.toString('utf8')
  if (hash(data) !== expected) throw new Error('File changed during text comparison. Preview again.')
  if (eligible(text)) return text
}

// Read only previously opted-in text conflicts. The remote content is never
// streamed into the UI, job output, plan, or audit log.
export async function resolveText({ previous, actions, files, left, right, local, root, ssh, signal }) {
  const ancestors = new Map(previous.map(([name, checksum, text]) => [name, { checksum, text }]))
  const merged = new Map()
  let attempts = 0
  for (const item of actions) {
    const { name } = item
    if (item.action !== 'conflict' || !left.has(name) || !right.has(name)) continue
    signal?.throwIfAborted()
    const ancestor = ancestors.get(name)
    const base = ancestor?.text
    if (base === undefined) { item.reason += ', no text baseline'; continue }
    if (!eligible(base) || hash(base) !== ancestor.checksum) { item.reason += ', invalid text baseline'; continue }
    if (++attempts > 64) { item.reason += ', merge limit'; continue }
    const mine = await readText(path.join(local, name), left.get(name), signal)
    if (mine === undefined) { item.reason += ', unsupported text'; continue }
    const theirs = await ssh(`set -eu
unset CDPATH
cd ${shellQuote(root)}
f=${shellQuote('./' + name)}
test -f "$f" && test ! -L "$f" || exit 1
if [ "$(wc -c < "$f")" -le ${maxBytes} ]; then cat < "$f"; else printf '\\000'; fi
`, 'Read text conflict')
    if (!eligible(theirs) || hash(theirs) !== right.get(name)) {
      item.reason += ', unsupported or changed remote text'
      continue
    }
    const text = mergeText(base, mine, theirs)
    if (text === undefined) { item.reason += ', overlapping or ambiguous edits, or size limit'; continue }
    const checksum = hash(text)
    merged.set(name, text)
    files.push([name, checksum])
    item.action = 'merge'
    item.hash = checksum
    item.reason += `, merged=${checksum.slice(0, 12)}`
  }
  files.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return merged
}

// The third tuple field is opt-in and encrypted with the existing vault.
// Skipped conflicts must keep the old ancestor, never the divergent local copy.
export async function captureText(files, previous, actions, root, signal) {
  const skipped = new Set(actions.filter((a) => a.action === 'skip').map((a) => a.name))
  const ancestors = new Map(previous.map(([name, , text]) => [name, text]))
  let budget = 1024 * 1024
  for (const row of files) {
    signal?.throwIfAborted()
    if (budget < 2) break
    const [name, expected] = row
    const text = skipped.has(name) ? ancestors.get(name) : await readText(path.join(root, name), expected, signal)
    if (text === undefined || hash(text) !== expected) continue
    const size = Buffer.byteLength(JSON.stringify(text))
    if (size > budget) continue
    budget -= size
    row.push(text)
  }
}

export async function installMerged(root, folder, merged, left, signal) {
  for (const [name, text] of merged) {
    signal?.throwIfAborted()
    const file = path.join(root, name)
    const backup = path.join(root, folder, 'replaced', name)
    const temp = path.join(root, folder, 'merge.tmp')
    const stat = await lstat(file)
    if (!stat.isFile()) throw new Error('Text merge target changed.')
    await mkdir(path.dirname(backup), { recursive: true })
    await copyFile(file, backup, constants.COPYFILE_EXCL)
    if (await fileHash(backup, signal) !== left.get(name)) throw new Error('Local text changed before replacement.')
    const handle = await open(temp, 'wx', stat.mode & 0o777)
    try {
      try { await handle.writeFile(text, { signal }) } finally { await handle.close() }
      if (await fileHash(file, signal) !== left.get(name)) throw new Error('Local text changed during replacement.')
      signal?.throwIfAborted()
      await rename(temp, file)
    } catch (error) {
      await unlink(temp).catch(() => {})
      throw error
    }
  }
}
