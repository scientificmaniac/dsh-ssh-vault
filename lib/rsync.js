import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { authOptions, connectionOptions, externalAuthAdvice, runProcess, shellQuote, sshEnvironment } from './ssh.js'
import { retryTransfer } from './transfer.js'
import { createTwoWaySync, validateTwoWay } from './two-way.js'

export const syncFields = {
  method: { type: 'string', enum: ['auto', 'rsync'], description: 'auto uses scp or SFTP resume. rsync requires local rsync.exe and remote POSIX rsync. No silent fallback.' },
  dry_run: { type: 'boolean', description: 'rsync only. Preview changes without copying files. Use before applying a sync.' },
  checksum: { type: 'boolean', description: 'rsync only. Read both sides to detect content changes even with equal size and modification time.' },
  exclude: { type: 'array', maxItems: 64, items: { type: 'string', minLength: 1, maxLength: 512 },
    description: 'Directory rsync patterns to skip and protect from deletion, e.g. [".git/", "node_modules/", "*.log"].' },
  conflict: { type: 'string', enum: ['source', 'skip_newer', 'skip_existing', 'manual', 'prefer_local', 'prefer_remote', 'skip', 'merge_text'], description: 'One way: source (default), skip_newer or skip_existing. Bidirectional: manual (default), prefer_local, prefer_remote, skip or merge_text. Opt into merge_text from the first sync to store small UTF-8 ancestors in the encrypted vault and combine non-overlapping line edits.' },
  resolutions: { type: 'array', maxItems: 1000, items: { type: 'object', additionalProperties: false, required: ['path', 'keep'],
    properties: { host: { type: 'string', description: 'Required for batch resolutions. Use the exact host alias.' }, path: { type: 'string' }, keep: { type: 'string', enum: ['local', 'remote', 'skip', 'archive'] } } },
    description: 'Bidirectional conflict choices by exact relative path. archive moves a surviving file into a backup after a deletion on the other side. Preview again with all choices.' },
  confirm_sync: { type: 'string', description: 'One-use code for an approved bidirectional preview. Show the plan and obtain user approval before applying. Repeat choices with dry_run=false.' },
  delete_extra: { type: 'boolean', description: 'Mirror one directory, deleting extra destination entries. Default false. First set dry_run=true and show the user the plan. Never apply without explicit user approval.' },
  confirm_delete: { type: 'string', description: 'Single-use code from the approved delete_extra preview. Repeat the same request with dry_run=false. Do not supply for other transfers.' },
}

export function validateSync(args) {
  if (args.method !== 'rsync') {
    if (args.direction === 'bidirectional') throw new Error('Bidirectional sync requires method=rsync.')
    if (args.method !== undefined && args.method !== 'auto') throw new Error('Unsupported transfer method.')
    const field = Object.keys(syncFields).find((key) => key !== 'method' && args[key] !== undefined)
    if (field) throw new Error(`${field} requires method=rsync.`)
    return
  }
  if (!['upload', 'download', 'bidirectional'].includes(args.direction)) throw new Error('Choose upload, download or bidirectional.')
  for (const key of ['dry_run', 'delete_extra', 'recursive', 'checksum', 'resume', 'run_in_background']) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') throw new Error(`Invalid ${key}.`)
  }
  for (const key of ['verify', 'sudo', 'normalize_eol', 'mode', 'owner', 'preserve_mode', 'upload_progress', 'expected_bytes']) {
    if (args[key] !== undefined) throw new Error(`Omit ${key} for rsync. Use checksum for change detection.`)
  }
  if (args.flatten !== undefined) throw new Error('rsync directories always sync contents. Omit flatten.')
  if (args.direction !== 'bidirectional' && (args.resolutions !== undefined || args.confirm_sync !== undefined
    || (args.conflict !== undefined && !['source', 'skip_newer', 'skip_existing'].includes(args.conflict)))) throw new Error('Unknown one-way rsync conflict policy or bidirectional option.')
  if (args.exclude !== undefined && (!args.recursive || !Array.isArray(args.exclude) || args.exclude.length > 64
    || args.exclude.some((rule) => typeof rule !== 'string' || !rule.trim() || rule.length > 512 || /[\x00-\x1f]/.test(rule)))) {
    throw new Error('Use up to 64 non-empty exclude patterns for a directory.')
  }
  if (args.dry_run && args.run_in_background) throw new Error('Run previews in the foreground.')
  if (args.delete_extra) {
    if (!args.recursive || args.hosts !== undefined || args.tag !== undefined || args.run_in_background || args.retries) {
      throw new Error('Mirror deletion requires one host, recursive=true, foreground execution and no retries.')
    }
    if (!args.dry_run && (typeof args.confirm_delete !== 'string' || !args.confirm_delete)) {
      throw new Error('Preview delete_extra with dry_run=true and confirm the plan first.')
    }
  }
  if (args.confirm_delete !== undefined && (!args.delete_extra || args.dry_run)) throw new Error('Unexpected confirmation code.')
  if (typeof args.remote !== 'string' || !args.remote.startsWith('/') || /[\x00-\x1f\\*?\[\]]/.test(args.remote)
    || args.remote.split('/').some((part) => part === '.' || part === '..') || args.remote.startsWith('//')) {
    throw new Error('Use a literal absolute POSIX remote path without wildcards or dot components.')
  }
  if (typeof args.local !== 'string' || !args.local.trim() || /[\x00-\x1f*?]/.test(args.local)
    || /^[\\/]{2}|^[A-Za-z]:(?![\\/])/.test(args.local)) throw new Error('Use a local drive path or a relative path without wildcards.')
  if (!args.recursive && (args.remote.endsWith('/') || /[\\/]$/.test(args.local))) throw new Error('Use exact filenames or set recursive=true for directory contents.')
  if (args.limit_kbps !== undefined && args.limit_kbps < 9) throw new Error('rsync requires a limit of at least 9 kilobits per second.')
  if (args.direction === 'bidirectional') validateTwoWay(args)
}

// Convert the operand and program path for the Windows rsync runtime. The
// arguments passed to the native Windows OpenSSH client stay in Windows form.
function drivePath(path, style) {
  const match = /^([a-z]):[\\/](.*)$/i.exec(path)
  if (!match || /[:\x00-\x1f]/.test(match[2])) throw new Error('rsync requires an absolute Windows drive path.')
  const prefix = style === 'msys' ? '' : '/cygdrive'
  return `${prefix}/${match[1].toLowerCase()}/${match[2].replaceAll('\\', '/')}`
}

// rsync splits -e itself. It represents a literal quote with two adjacent
// quotes inside a quoted word. No cmd.exe or local shell is involved.
function rshWord(value) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f]/.test(value)) throw new Error('Invalid rsync SSH argument.')
  return "'" + value.replaceAll("'", "''") + "'"
}

function transport(connection, style) {
  const { record, sshExecutable, bindAddress } = connection
  const exe = /^ssh(?:\.exe)?$/i.test(sshExecutable)
    ? win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') : sshExecutable
  const words = [
    drivePath(exe, style), '-T', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none',
    ...connectionOptions(connection), ...authOptions(record.auth),
    ...(bindAddress ? ['-b', bindAddress] : []),
    '-p', String(record.port), '-l', record.username, '--',
  ]
  return words.map(rshWord).join(' ')
}

// MSYS2/Cygwin rsync 必须搭配同一运行时的 OpenSSH。仅在用户未显式配置
// sshExecutable 且给出了 rsync 的绝对路径时自动选同目录的 ssh.exe；原生
// Windows OpenSSH 仍可通过显式配置 sshExecutable 使用。
export function pairedSshExecutable(config, fallback, exists = existsSync) {
  const rsync = config.rsyncExecutable
  if (config.sshExecutable !== undefined || typeof rsync !== 'string'
    || !/^[a-z]:[\\/][^":\x00-\x1f]+\.exe$/i.test(rsync)) return fallback
  const sibling = win32.join(win32.dirname(rsync), 'ssh.exe')
  if (!exists(sibling)) {
    throw new Error('No ssh.exe was found alongside rsyncExecutable. Set sshExecutable to a matching OpenSSH executable, or explicitly choose the Windows system OpenSSH with sshExecutable: "ssh".')
  }
  return sibling
}

async function checkLocal(local, args) {
  const root = win32.parse(local).root
  if (args.delete_extra && (local === root || args.remote.split('/').filter(Boolean).length < 2)) {
    throw new Error('Use a dedicated local subdirectory and a remote directory below the top level for mirror deletion.')
  }
  // Inspect every existing ancestor. A junction must not redirect a mirror
  // into another directory. Do not mkdir here, even for a download preview.
  let current = root
  for (const part of local.slice(root.length).split('\\').filter(Boolean)) {
    if (/[. ]$/.test(part) || /^(?:con|aux|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(part)) throw new Error('Unsafe Windows path component.')
    current = win32.join(current, part)
    const info = await lstat(current).catch((error) => {
      if (error.code === 'ENOENT' && args.direction === 'download') return undefined
      throw error
    })
    if (!info) continue
    if (info.isSymbolicLink()) throw new Error('Use a real local path without symlinks or junctions.')
    if (current !== local || args.recursive) {
      if (!info.isDirectory()) throw new Error('Expected a local directory.')
    } else if (!info.isFile()) throw new Error('Expected a regular local file. Set recursive=true for directories.')
  }
  if (root === local && !args.recursive) throw new Error('Choose a local file.')
}

export function buildSyncArgs(connection, args, local, style) {
  const { host } = connection.record
  if (typeof host !== 'string' || !/^[a-z0-9_:][a-z0-9_.:-]*$/i.test(host)) throw new Error('Invalid rsync SSH host. Use a hostname or an unbracketed IP address.')
  const operand = (path) => args.recursive ? path.replace(/\/+$/, '') + '/' : path
  const localPath = operand(drivePath(local, style))
  const remotePath = `${host.includes(':') ? '[' + host + ']' : host}:${operand(args.remote)}`
  const flags = [
    '-s', '--times', '--no-whole-file', '--mkpath', '--itemize-changes', '--outbuf=L',
    '--out-format=%i %n%L', '--rsh=' + transport(connection, style),
  ]
  if (args.recursive) flags.push('--recursive', '--exclude=/.dsh-sync-backups/')
  if (args.checksum) flags.push('--checksum')
  if (args.conflict === 'skip_newer') flags.push('--update')
  if (args.conflict === 'skip_existing') flags.push('--ignore-existing')
  if (args.resume) flags.push('--partial-dir=.dsh-rsync-partial', '--exclude=.dsh-rsync-partial/')
  if (args.delete_extra) flags.push('--delete-after')
  if (args.limit_kbps) flags.push('--bwlimit=' + Math.floor(args.limit_kbps * 1000 / 8192))
  for (const pattern of args.exclude ?? []) flags.push('--exclude=' + pattern)
  const paths = args.direction === 'download' ? [remotePath, localPath] : [localPath, remotePath]
  return { flags, paths }
}

// rsync 3.1.x rejects --mkpath before opening any data files. Never replay
// a partial transfer, a protocol error alone, or a timed-out invocation.
function rejectedMkpath(result) {
  return [1, 12].includes(result.exitCode) && !result.timedOut && !result.aborted
    && !result.signal && !result.stdoutTruncated && !result.stdout.trim() && !result.stderrTruncated
    && /^(?:rsync:\s*(?:on remote machine:\s*)?)?--mkpath:\s*(?:unknown|unrecognized) option\b/im.test(result.stderr)
}

async function compatibleFlags(flags, args, local, preview) {
  const compatible = flags.filter((flag) => flag !== '--mkpath')
  if (preview) return compatible
  if (args.direction === 'download') {
    await mkdir(win32.dirname(local), { recursive: true })
    await checkLocal(local, args)
  } else {
    // --rsync-path runs in the remote shell. Quote the literal parent as a
    // single word. Leave creation of the final directory to rsync itself.
    const parent = posix.dirname(args.remote.replace(/\/+$/, '') || '/')
    if (parent !== '/') compatible.push(`--rsync-path=mkdir -p ${shellQuote(parent)} && exec rsync`)
  }
  return compatible
}

function resultNotes(result, authType) {
  const notes = []
  const advice = externalAuthAdvice(result.stderr, authType)
  if (result.timedOut || result.aborted) notes.push('rsync interrupted. Some changes may already have been applied. Preview again before retrying.')
  else if (advice) notes.push(advice)
  else if (rejectedMkpath(result)) notes.push('This rsync rejects --mkpath. Set rsyncMkpath: false in plugin configuration or use a compatible rsync on both ends.')
  else if (result.exitCode === 25) notes.push('Deletion limit reached. Inspect the destination and preview again.')
  else if (result.exitCode === 23 || result.exitCode === 24) notes.push('Partial transfer. Check permissions and files changed during sync.')
  else if (/rsync.*(?:not found|not recognized|unknown option|unrecognized option)|protocol version mismatch/i.test(result.stderr)
    || [1, 2, 12, 127].includes(result.exitCode)) {
    notes.push('Check both rsync versions, the remote non-interactive PATH and shell startup output. No SCP fallback was attempted.')
  }
  if (result.stdoutTruncated || result.stderrTruncated) notes.push('Output truncated. Narrow the source or add exclusions to review all changes.')
  return notes
}

const lifetime = 5 * 60 * 1000

// Tokens authorize a specific itemized plan in this plugin instance. Store
// neither the file list nor SSH credentials. Recheck before any deleting pass.
export function createSync(config, vault, runRsync = runProcess) {
  const plans = new Map()
  const twoWay = createTwoWaySync(vault)
  return async function sync(connection) {
    const { record, local, args, signal, onData, onSpawn, owner, timeoutMs, maxOutputBytes } = connection
    const executable = config.rsyncExecutable ?? 'rsync'
    const style = config.rsyncPathStyle ?? 'cygwin'
    if (!['cygwin', 'msys'].includes(style)) throw new Error('rsyncPathStyle must be cygwin or msys.')
    if (typeof executable !== 'string' || !/^(?:rsync(?:\.exe)?|[a-z]:[\\/][^":\x00-\x1f]+\.exe)$/i.test(executable)) {
      throw new Error('Use a trusted absolute path to rsync.exe in rsyncExecutable.')
    }
    const sshExecutable = pairedSshExecutable(config, connection.sshExecutable)
    const { flags, paths } = buildSyncArgs(sshExecutable === connection.sshExecutable ? connection : { ...connection, sshExecutable }, args, local, style)
    await checkLocal(local, args)
    const env = { ...process.env, ...sshEnvironment(record, connection.askpassPath, connection.secret),
      MSYS2_ARG_CONV_EXCL: '*', MSYS2_ENV_CONV_EXCL: '*', LC_ALL: 'C.UTF-8' }
    for (const name of Object.keys(env)) if (/^RSYNC_/i.test(name)) delete env[name]
    if (args.direction === 'bidirectional') {
      return twoWay(connection, { executable, sshExecutable, flags, paths, env })
    }
    if (config.rsyncMkpath !== undefined && typeof config.rsyncMkpath !== 'boolean') throw new Error('rsyncMkpath must be a boolean.')
    let compatibility = config.rsyncMkpath === false
    const execute = async (preview, limit, quiet) => {
      signal?.throwIfAborted()
      const activeFlags = compatibility ? await compatibleFlags(flags, args, local, preview) : flags
      const options = preview ? ['--dry-run'] : ['--stats', '--info=progress2']
      if (limit !== undefined) options.push('--max-delete=' + (limit || -1))
      let result
      try {
        result = await runRsync(executable, [...activeFlags, ...options, '--', ...paths], {
          env, signal, timeoutMs, maxOutputBytes, onSpawn, onData: quiet ? undefined : onData,
        })
      } catch (error) {
        if (error.code === 'ENOENT') throw new Error('Missing local rsync.exe. Set rsyncExecutable to a trusted Cygwin or MSYS2 rsync executable.')
        throw error
      }
      if (!args.recursive && result.exitCode === 0 && /^skipping (?:directory|non-regular file) /im.test(result.stdout + '\n' + result.stderr)) {
        result.exitCode = 1
        result.stderr += '\nExpected a regular file. Use recursive=true for a directory.'
      }
      result.notes = resultNotes(result, record.auth?.type)
      return result
    }
    const invoke = async (preview, limit, quiet = false) => {
      let result = await execute(preview, limit, quiet)
      // Never prompt for a second factor automatically. A confirmed mirror
      // must also use exactly the mode selected by its verified preview.
      if (!quiet && !compatibility && config.rsyncMkpath === undefined && !connection.manualAuth
        && limit === undefined && rejectedMkpath(result)) {
        compatibility = true
        onData?.('rsync rejected --mkpath. Retrying without it.\n', 'stdout')
        result = await execute(preview, limit, quiet)
      }
      if (compatibility) {
        result.notes.push('rsync compatibility mode without --mkpath.')
        if (preview && result.exitCode !== 0 && /No such file or directory/i.test(result.stderr)) {
          result.notes.push('Check the source and destination parent. Previews never create missing parent directories.')
        }
      }
      return result
    }
    const run = (preview) => retryTransfer({ retries: args.retries, signal, onData }, () => invoke(preview))
    if (!args.delete_extra) return run(!!args.dry_run)

    for (const [code, plan] of plans) if (plan.expires <= Date.now()) plans.delete(code)
    const key = createHash('sha256').update(JSON.stringify([owner, record.alias, record.host, record.username, record.port,
      record.updatedAt, record.jump, args.direction, flags, paths])).digest('hex')
    const digest = (list) => createHash('sha256').update(list).digest('hex')
    const prior = plans.get(args.confirm_delete)
    if (!args.dry_run) {
      if (!prior) throw new Error('Missing or expired mirror confirmation. Preview again.')
      if (prior.key !== key) throw new Error('Mirror plan changed or expired. Nothing applied. Preview and review it again.')
      plans.delete(args.confirm_delete)
      compatibility = prior.compatibility
    }
    const preview = await invoke(true, undefined, !args.dry_run)
    if (preview.exitCode !== 0 || preview.timedOut || preview.aborted) return preview
    if (preview.stdoutTruncated || preview.stderrTruncated || preview.stderr.trim() || /^skipping /im.test(preview.stdout)) {
      preview.exitCode = 1
      preview.notes.push('Mirror blocked because the preview was incomplete or contained warnings.')
      return preview
    }
    const hash = digest(preview.stdout)
    const count = (preview.stdout.match(/^\*deleting\s/gm) ?? []).length
    if (args.dry_run) {
      const code = randomUUID()
      if (plans.size >= 64) plans.delete(plans.keys().next().value)
      plans.set(code, { key, hash, compatibility, expires: Date.now() + lifetime })
      preview.notes.push(`${count} extra destination entries to delete. After user approval repeat with dry_run=false and confirm_delete="${code}" within 5 minutes.`)
      return preview
    }
    if (prior.hash !== hash || prior.expires <= Date.now()) throw new Error('Mirror plan changed or expired. Nothing applied. Preview and review it again.')
    await checkLocal(local, args)
    return invoke(false, count)
  }
}
