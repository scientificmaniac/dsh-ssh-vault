import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath, rename } from 'node:fs/promises'
import { win32 as path, posix } from 'node:path'
import { authOptions, connectionOptions, runProcess, shellQuote } from './ssh.js'
import { fileHash } from './transfer.js'
import { captureText, installMerged, resolveText } from './text-merge.js'

const backups = '.dsh-sync-backups'
const directory = 'dir'
const limit = 10000
const lifetime = 300000
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const sorted = (map) => [...map].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
const describe = (name) => JSON.stringify(name)

export function validateTwoWay(args) {
  if (!args.host || args.hosts !== undefined || args.tag !== undefined || !args.recursive || args.run_in_background) {
    throw new Error('Each bidirectional sync pair requires a host and recursive=true.')
  }
  if (args.delete_extra || args.confirm_delete !== undefined || args.resume || args.retries || args.checksum === false) {
    throw new Error('Bidirectional sync always hashes files. Omit delete_extra, confirm_delete, resume, retries and checksum=false.')
  }
  if (args.remote === '/' || !['manual', 'prefer_local', 'prefer_remote', 'skip', 'merge_text'].includes(args.conflict ?? 'manual')) {
    throw new Error('Choose a dedicated remote subdirectory and a bidirectional conflict policy.')
  }
  if (args.dry_run === true ? args.confirm_sync !== undefined
    : args.dry_run !== false || typeof args.confirm_sync !== 'string' || !args.confirm_sync) {
    throw new Error('Preview with dry_run=true, then set dry_run=false and provide the approved confirm_sync code.')
  }
  const choices = args.resolutions ?? []
  if (!Array.isArray(choices) || choices.length > 1000 || choices.some((item) => typeof item?.path !== 'string' || (item.host !== undefined && item.host !== args.host)
    || !item.path || !['local', 'remote', 'skip', 'archive'].includes(item.keep))
    || new Set(choices.map((item) => item.path)).size !== choices.length) {
    throw new Error('Use distinct relative paths and keep=local, remote, skip or archive in resolutions.')
  }
  for (const rule of args.exclude ?? []) {
    if (!rule.replace(/\/$/, '') || /[\/\\?\[\]]/.test(rule.replace(/\/$/, '')) || rule.includes('**')) {
      throw new Error('Bidirectional excludes support basenames and * only, e.g. .git/ or *.log.')
    }
  }
}

// Match full basenames. A trailing slash is accepted as a convenience.
// Exclude matching names on both sides, even when their types differ.
function matches(name, pattern) {
  let i = 0, j = 0, star = -1, retry = 0
  while (i < name.length) {
    if (pattern[j] === '*') { star = j++; retry = i }
    else if (name[i] === pattern[j]) { i++; j++ }
    else if (star !== -1) { j = star + 1; i = ++retry }
    else return false
  }
  return j === pattern.length || (j === pattern.length - 1 && pattern[j] === '*')
}

function validPath(name) {
  if (!name || name.length > 2048 || /[\\\x00-\x1f<>:"|?*\ufffd]/.test(name)
    || name.split('/').some((part) => !part || /[. ]$/.test(part) || /~\d+(?:\.|$)/i.test(part)
      || /^(?:con|aux|prn|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error(`Unsupported or unsafe Windows filename: ${describe(name)}`)
  }
}

function add(map, name, value) {
  validPath(name)
  if (map.has(name) || map.size >= limit) throw new Error('Duplicate path or more than 10,000 entries. Narrow the sync scope.')
  if (value !== directory && !/^[a-f0-9]{64}$/.test(value)) throw new Error(`Unsupported link or special file: ${describe(name)}`)
  map.set(name, value)
}

async function localTree(root, rules, signal) {
  const entries = new Map()
  async function walk(prefix) {
    const folder = path.join(root, prefix)
    const info = await lstat(folder)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Both sync roots must be ordinary existing directories.')
    for (const part of await readdir(folder)) {
      signal?.throwIfAborted()
      const name = prefix + part
      if (!prefix && part.toLowerCase() === backups) {
        if (part !== backups || !(await lstat(path.join(root, part))).isDirectory()) throw new Error('Unsafe local backup directory.')
        continue
      }
      if (rules.some((rule) => matches(part, rule))) continue
      validPath(name)
      const file = path.join(root, name)
      const stat = await lstat(file)
      if (stat.isDirectory()) {
        add(entries, name, directory)
        await walk(name + '/')
      } else {
        if (!stat.isFile()) throw new Error(`Unsupported link or special file: ${describe(name)}`)
        add(entries, name, await fileHash(file, signal))
      }
    }
  }
  await walk('')
  return entries
}

// Run over the paired SSH transport. No filenames are parsed from ls output.
// A missing terminator, login banner or failed hash invalidates the entire scan.
const hashSetup = `if command -v sha256sum >/dev/null 2>&1; then
  hash_file() { sha256sum; }
elif command -v shasum >/dev/null 2>&1; then
  hash_file() { shasum -a 256; }
else
  echo 'Remote SHA-256 requires sha256sum or shasum.' >&2; exit 127
fi`

function enter(root) {
  return `set -eu
unset CDPATH
test ! -L ${shellQuote(root)}
cd ${shellQuote(root)}
test "$(pwd -P)" = ${shellQuote(root)} || { echo 'Use the canonical remote directory without symlinks.' >&2; exit 1; }
test ! -L ${backups}
test ! -e ${backups} || test -d ${backups}`
}

function scanScript(root, rules) {
  const visit = `set -eu
${hashSetup}
for f do
  if [ -L "$f" ]; then v=link
  elif [ -d "$f" ]; then v=dir
  elif [ -f "$f" ]; then
    v=$(hash_file < "$f")
    v=\${v%% *}
  else v=special
  fi
  printf '%s\\000%s\\000' "\${f#./}" "$v"
done`
  const ignore = [`-path ./${backups}`, ...rules.map((r) => `-name ${shellQuote(r)}`)].join(' -o ')
  return `${enter(root)}
printf 'DSH1\\000'
find . ! -path . \\( \\( ${ignore} \\) -prune -o -exec sh -c ${shellQuote(visit)} sh {} + \\)
printf 'END\\000'
`
}

function remoteTree(output, rules) {
  if (!output.startsWith('DSH1\0') || !output.endsWith('END\0')) throw new Error('Incomplete remote inventory or unexpected shell startup output.')
  const parts = output.split('\0').slice(1, -2)
  if (parts.length % 2) throw new Error('Invalid remote inventory.')
  const entries = new Map()
  for (let i = 0; i < parts.length; i += 2) {
    const name = parts[i]
    if (name.split('/').some((part) => rules.some((rule) => matches(part, rule)))
      || name.split('/')[0].toLowerCase() === backups) throw new Error('Remote inventory contains an excluded path.')
    add(entries, name, parts[i + 1])
  }
  for (const name of entries.keys()) {
    if (name.includes('/') && entries.get(posix.dirname(name)) !== directory) throw new Error('Incomplete remote directory tree.')
  }
  return entries
}

// Three-way comparison against the last verified common content. Timestamps
// deliberately do not participate. A skipped conflict keeps its old ancestor.
export function planChanges(local, remote, previous, args) {
  const base = new Map(previous)
  const choices = new Map((args.resolutions ?? []).map(({ path, keep }) => [path, keep]))
  const names = [...new Set([...local.keys(), ...remote.keys()])].sort()
  const actions = []
  const next = new Map()
  const folded = new Map()
  for (const name of names) {
    const id = name.normalize('NFC').toUpperCase()
    if (folded.has(id)) throw new Error(`Windows name collision: ${describe(folded.get(id))} and ${describe(name)}`)
    folded.set(id, name)
    const l = local.get(name), r = remote.get(name), old = base.get(name)
    if (l === r) {
      if (l !== directory) next.set(name, l)
      continue
    }
    let action, reason
    if (l === directory || r === directory) {
      if (l && r) throw new Error(`File/directory conflict at ${describe(name)}. Rename one side before syncing.`)
      action = l ? 'upload' : 'download'
      reason = 'directory'
    } else if (!old && (!l || !r)) {
      action = l ? 'upload' : 'download'
      reason = 'new'
    } else if (l && r && (l === old || r === old)) {
      action = l === old ? 'download' : 'upload'
      reason = 'changed'
    } else {
      const removed = !l || !r
      reason = removed ? ((l ?? r) === old ? 'deleted' : 'deleted vs edited') : old ? 'both edited' : 'different initial files'
      let keep = choices.get(name)
      choices.delete(name)
      if (!keep && (!removed || args.conflict === 'skip')) {
        keep = { prefer_local: 'local', prefer_remote: 'remote', skip: 'skip' }[args.conflict]
      }
      if (keep === 'archive' && removed) action = l ? 'archive-local' : 'archive-remote'
      else if (keep === 'local' && l) action = 'upload'
      else if (keep === 'remote' && r) action = 'download'
      else if (keep === 'skip') action = 'skip'
      else if (keep) throw new Error(`Invalid conflict choice for ${describe(name)}. Choose an existing side, skip, or archive a deletion survivor.`)
      else action = 'conflict'
      reason += `, local=${l?.slice(0, 12) ?? 'missing'}, remote=${r?.slice(0, 12) ?? 'missing'}`
    }
    actions.push({ name, action, reason })
    if (action === 'skip' && old) next.set(name, old)
    if (action === 'upload' && l !== directory) next.set(name, l)
    if (action === 'download' && r !== directory) next.set(name, r)
  }
  if (choices.size) throw new Error(`No current conflict for ${describe(choices.keys().next().value)}. Refresh the preview.`)
  return { actions, files: sorted(next) }
}

function expectedTrees(local, remote, actions) {
  const left = new Map(local), right = new Map(remote)
  for (const { name, action, hash } of actions) {
    if (action === 'merge') { left.set(name, hash); right.set(name, hash) }
    if (action === 'upload') right.set(name, local.get(name))
    if (action === 'download') left.set(name, remote.get(name))
    if (action === 'archive-local') left.delete(name)
    if (action === 'archive-remote') right.delete(name)
  }
  return [sorted(left), sorted(right)]
}

// An ignored Name.txt can still be an alias for a remote NAME.txt on Windows.
async function checkNewTargets(root, local, actions, signal) {
  for (const { name, action } of actions) {
    if (action !== 'download' || local.has(name)) continue
    signal?.throwIfAborted()
    const info = await lstat(path.join(root, name)).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (info) throw new Error(`Unlisted local target already exists: ${describe(name)}. Check exclusions and case aliases.`)
  }
}

function report(actions) {
  const counts = new Map()
  const lines = actions.map(({ name, action, reason }) => {
    counts.set(action, (counts.get(action) ?? 0) + 1)
    return `${action} ${describe(name)} (${reason})`
  })
  return [counts.size ? [...counts].map(([action, n]) => `${action}=${n}`).join(' · ') : 'Directories match.', ...lines].join('\n')
}

function remoteArchive(root, folder, names, remote) {
  const commands = [enter(root), 'umask 077', hashSetup]
  for (const name of names) {
    const file = shellQuote('./' + name)
    const target = folder + '/archived/' + name
    commands.push(`test -f ${file} && test ! -L ${file} || exit 1`,
      `value=$(hash_file < ${file})`, `test "\${value%% *}" = '${remote.get(name)}'`,
      `mkdir -p ${shellQuote(posix.dirname(target))}`,
      `test ! -e ${shellQuote(target)} && test ! -L ${shellQuote(target)} || exit 1`,
      `mv ${file} ${shellQuote(target)}`)
  }
  return commands.join('\n') + '\n'
}

async function localArchive(root, folder, names, local, signal) {
  for (const name of names) {
    signal?.throwIfAborted()
    const file = path.join(root, name)
    const target = path.join(root, folder, 'archived', name)
    if (!(await lstat(file)).isFile() || await fileHash(file, signal) !== local.get(name)) {
      throw new Error(`File changed during sync: ${describe(name)}`)
    }
    await mkdir(path.dirname(target), { recursive: true })
    signal?.throwIfAborted()
    await rename(file, target)
  }
}

function checked(result, operation, strict = false) {
  if (result.aborted || result.timedOut || result.exitCode !== 0
    || (strict && (result.stdoutTruncated || result.stderrTruncated || result.stderr.trim()))) {
    const reason = result.aborted ? 'cancelled' : result.timedOut ? 'timed out'
      : result.stderr.trim().slice(-1024) || (result.stdoutTruncated ? 'inventory too large' : `exit ${result.exitCode}`)
    throw new Error(`${operation} failed: ${reason}`)
  }
  return result.stdout
}

function overlap(a, b) {
  const rel = path.relative(a, b)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..\\')
}

export function createTwoWaySync(vault) {
  const approvals = new Map()
  return async function twoWay(connection, transport) {
    const { record, args, local, owner, onData, timeoutMs, maxOutputBytes } = connection
    const { executable, sshExecutable, flags, paths, env } = transport
    const root = posix.normalize(args.remote).replace(/\/+$/, '')
    const vaultDir = await realpath(await vault.ensureDir())
    const workingDir = await realpath(local)
    if (!root || workingDir === path.parse(workingDir).root || overlap(workingDir, vaultDir) || overlap(vaultDir, workingDir)) {
      throw new Error('Choose a dedicated working directory outside the vault and its parents.')
    }
    const rules = [...new Set((args.exclude ?? []).map((rule) => rule.replace(/\/$/, '')))].sort()
    const pair = digest([record.alias, record.host, record.port, record.username, record.jump || '', workingDir, root, rules])
    const binding = digest([pair, owner, record.updatedAt, flags, paths, args.conflict ?? 'manual',
      sorted(new Map((args.resolutions ?? []).map(({ path, keep }) => [path, keep])))])
    for (const [code, plan] of approvals) if (plan.expires <= Date.now()) approvals.delete(code)
    const batch = connection.syncBatch
    const prior = batch ? batch.plans.get(record.alias) : approvals.get(args.confirm_sync)
    if (!args.dry_run) {
      if (!prior || prior.binding !== binding) throw new Error('Invalid, mismatched or expired confirm_sync. Preview again.')
      if (!batch) approvals.delete(args.confirm_sync)
    }
    const deadline = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined
    const signals = [connection.signal, deadline].filter(Boolean)
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0]
    const check = () => {
      signal?.throwIfAborted()
      if (vault.locked) throw new Error('Vault locked during sync.')
    }
    const progress = (line) => onData?.(line + '\n', 'stdout')
    const options = { env, signal, timeoutMs, maxOutputBytes, onSpawn: connection.onSpawn }
    const ssh = async (script, label) => {
      check()
      const argv = ['-T', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none',
        ...connectionOptions(connection), ...authOptions(record.auth),
        ...(connection.bindAddress ? ['-b', connection.bindAddress] : []),
        '-p', String(record.port), '-l', record.username, '--', record.host, 'sh -s']
      return checked(await runProcess(sshExecutable, argv, { ...options, input: script, maxOutputBytes: 4194304 }), label, true)
    }
    const scan = async () => {
      check()
      progress('Reading local SHA-256 inventory…')
      const left = await localTree(local, rules, signal)
      progress('Reading remote SHA-256 inventory…')
      const right = remoteTree(await ssh(scanScript(root, rules), 'Remote inventory'), rules)
      return [left, right]
    }

    const sync = async () => {
      check()
      const previous = await vault.syncBase(record, pair, undefined, signal)
      const [left, right] = await scan()
      const { actions, files } = planChanges(left, right, previous, args)
      await checkNewTargets(local, left, actions, signal)
      const mergeEnabled = args.conflict === 'merge_text'
      const merged = mergeEnabled
        ? await resolveText({ previous, actions, files, left, right, local, root, ssh, signal })
        : new Map()
      const snapshot = digest([previous, sorted(left), sorted(right), actions])
      const stdout = report(actions)
      const result = { exitCode: 0, stdout, stderr: '', notes: [], aborted: false, timedOut: false }
      if (args.dry_run && mergeEnabled) result.notes.push('Text merge enabled. Eligible common text will be saved in the encrypted local vault.')
      const unresolved = actions.some((item) => item.action === 'conflict')
      const budget = maxOutputBytes > 0 ? maxOutputBytes : 200000
      if (Buffer.byteLength(stdout) > budget) throw new Error('Two-way plan exceeds output limit. Narrow the scope or add excludes. No changes made.')
      if (args.dry_run && unresolved) {
        result.notes.push('No changes made. Resolve conflicts by exact path using resolutions, then preview again. Missing files require an explicit choice to restore, archive or skip.')
        return result
      }
      check()
      await vault.syncBase(record, pair, { previous, files, checkOnly: true,
        historyGrowth: batch?.phase === 'apply' ? undefined : batch?.historyGrowth }, signal)
      check()
      if (args.dry_run) {
        const code = randomUUID()
        const plan = { binding, snapshot, expires: Date.now() + lifetime }
        if (batch) batch.plans.set(record.alias, plan)
        else {
          if (approvals.size >= 64) approvals.delete(approvals.keys().next().value)
          approvals.set(code, plan)
        }
        if (merged.size || actions.some(({ action, name }) => action.startsWith('archive-') || (action === 'upload' && right.has(name)) || (action === 'download' && left.has(name)))) {
          result.notes.push(`Previous versions will remain under ${backups}/ on affected endpoints. Keep this directory private.`)
        }
        if (!batch) result.notes.push(`After approval repeat with dry_run=false and confirm_sync="${code}" within 5 minutes. This will also save the common baseline.`)
        return result
      }
      if (unresolved || prior.snapshot !== snapshot || (!batch && prior.expires <= Date.now())) {
        throw new Error('Sync plan changed or expired. Nothing applied. Preview again.')
      }
      if (batch?.phase === 'preflight') return { ...result, stdout: 'Plan rechecked.' }
      const expected = digest(expectedTrees(left, right, actions))
      const folder = backups + '/' + randomUUID()
      const list = (action) => actions.filter((item) => item.action === action).map(({ name }) => name)
      const upload = [...list('upload'), ...merged.keys()].sort(), download = list('download')
      const archiveLeft = list('archive-local'), archiveRight = list('archive-remote')
      const backupLeft = merged.size || archiveLeft.length || download.some((name) => left.has(name))
      const backupRight = archiveRight.length || upload.some((name) => right.has(name))
      const transfer = async (names, send, backup) => {
        if (!names.length) return
        check()
        const label = send ? 'upload' : 'download'
        progress(`rsync ${label} · ${names.length} entries`)
        // Do not enable recursion here. Every directory and file (including
        // empty directories) is individually authorized by the exact list.
        const opts = flags.filter((f) => !['--recursive', '--mkpath', '--checksum'].includes(f) && !f.startsWith('--exclude='))
        opts.push('--ignore-times', '--dirs', '--relative', '--omit-dir-times', '--files-from=-', '--from0')
        if (backup) opts.push('--backup', '--backup-dir=' + folder + '/replaced')
        else opts.push('--ignore-existing')
        const operands = send ? paths : [paths[1], paths[0]]
        const input = names.map((name) => './' + name + '\0').join('')
        checked(await runProcess(executable, [...opts, '--', ...operands], { ...options, input, onData }), label)
      }
      try {
        check()
        if (backupLeft) {
          await mkdir(path.join(local, backups), { recursive: true })
          if (!(await lstat(path.join(local, backups))).isDirectory()) throw new Error('Invalid local backup directory.')
          await mkdir(path.join(local, folder))
        }
        if (backupRight) await ssh(`${enter(root)}
umask 077
mkdir -p ${backups}
mkdir ${shellQuote(folder)}
`, 'Prepare remote backup')
        if (merged.size) {
          check()
          await installMerged(local, folder, merged, left, signal)
        }
        await transfer(upload, true, backupRight)
        await transfer(download, false, backupLeft)
        if (archiveLeft.length) {
          check()
          await localArchive(local, folder, archiveLeft, left, signal)
        }
        if (archiveRight.length) await ssh(remoteArchive(root, folder, archiveRight, right), 'Archive remote files')
        if (upload.length || download.length || archiveLeft.length || archiveRight.length) {
          progress('Verifying both directories…')
          const [afterLeft, afterRight] = await scan()
          if (digest([sorted(afterLeft), sorted(afterRight)]) !== expected) throw new Error('Final inventory differs from the approved plan.')
        }
        check()
        if (mergeEnabled) await captureText(files, previous, actions, local, signal)
        check()
        const count = await vault.syncBase(record, pair, { previous, files, historyGrowth: batch?.historyGrowth }, signal)
        if (mergeEnabled) result.notes.push(`Stored ${count} text ancestors for ${files.length} tracked files.`)
      } catch (error) {
        throw new Error(`Sync interrupted. Some changes may remain. Baseline not advanced. Preview again. ${backupLeft || backupRight ? 'Check ' + folder + '. ' : ''}${error.message ?? error}`)
      }
      if (backupLeft || backupRight) result.notes.push(`Backup on each affected receiver: ${folder}/`)
      result.notes.push(actions.some(({ action }) => action === 'skip')
        ? 'Common baseline saved. Skipped conflicts remain unresolved.' : 'Both directories verified. Common baseline saved.')
      return result
    }
    return sync()
  }
}
