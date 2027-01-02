import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { t } from './i18n.js'

// Check only known single-file sizes. Do not open a second SSH connection
// just to estimate a download, or change the transport behind the caller.
export async function checkLargeTransfer(args, local) {
  if (args.recursive || args.method === 'rsync') return
  const bytes = args.direction === 'upload' ? (await stat(local)).size : args.expected_bytes
  if (!(bytes >= 256 * 1024 ** 2)) return
  const mib = Math.ceil(bytes / 1024 ** 2)
  if (args.direction === 'upload' && args.normalize_eol) throw new Error(t('ssh.largeEol', { mib }))
  if (args.run_in_background === undefined && !(args.timeoutMs > 0)) {
    throw new Error(t('ssh.largeTransfer', { mib }))
  }
}

export const transferOptions = {
  expected_bytes: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'Optional total download bytes for percentage and ETA, not a verification check.' },
  resume: { type: 'boolean', description: 'Continue a known partial copy of the same file. Never use on unrelated files.' },
  retries: { type: 'integer', minimum: 0, maximum: 3, description: 'Retries on transient transport errors, default 0.' },
  limit_kbps: { type: 'integer', minimum: 1, maximum: 10000000, description: 'Bandwidth cap in kilobits per second.' },
}

// Validate all local outputs before starting even one batch download.
export function batchDestinations(args, aliases) {
  if (args.direction !== 'download') return
  if (!Array.isArray(aliases) || aliases.length > 64) throw new Error('Select 1–64 host aliases.')
  if (typeof args.local !== 'string' || !args.local.includes('{host}') || args.local.split(/[\\/]/).includes('..')) {
    throw new Error('Batch downloads require {host} in local and no parent traversal, e.g. logs/{host}/app.log.')
  }
  const plan = new Map()
  const destinations = new Set()
  for (const host of new Set(aliases)) {
    if (typeof host !== 'string' || !/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(host) || host.endsWith('.')
      || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(host)) throw new Error('Unsafe filename in batch host aliases.')
    const local = args.local.replaceAll('{host}', host)
    const key = resolve(local).toLowerCase()
    if (destinations.has(key)) throw new Error('Batch download path collision.')
    destinations.add(key)
    plan.set(host, { local })
  }
  return plan
}

export function validateTransfer(args) {
  if (args.resume && args.recursive) throw new Error('resume requires a single file.')
  if (args.resume && args.sudo) throw new Error('resume cannot be combined with sudo staging.')
  if (args.verify && args.recursive) throw new Error('SHA-256 verification requires a single file.')
  for (const [name, rule] of Object.entries(transferOptions)) {
    const value = args[name]
    if (value !== undefined && rule.type === 'integer' && (!Number.isInteger(value) || value < rule.minimum || value > rule.maximum)) {
      throw new Error(`Invalid ${name}.`)
    }
  }
}

export async function fileHash(file, signal, bytes) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { signal, ...(bytes === undefined ? {} : { end: bytes - 1 }) })) hash.update(chunk)
  return hash.digest('hex')
}

export function progressLine(size, initial, elapsed, total, label = 'received') {
  const rate = Math.round(Math.max(0, size - initial) * 1000 / Math.max(1, elapsed))
  const pct = total > 0 ? ` · ${(size >= total ? 100 : Math.min(99.9, size / total * 100)).toFixed(1)}%` : ''
  const eta = rate > 0 && total > size ? ` · ETA ${Math.ceil((total - size) / rate)}s` : ''
  return `${label} ${size} B${pct} · ${rate} B/s${eta}\n`
}

// One auxiliary SSH session per long upload attempt. Never make monitoring a
// prerequisite for the copy, and never report a pre-existing full file as done.
export async function watchUpload({ local, offset, signal, onData, monitor }, copy) {
  const stop = new AbortController()
  const abort = () => stop.abort()
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  const report = (line, channel) => {
    try { onData?.(line, channel) } catch { /* a closed preview must not fail the upload */ }
  }
  const started = Date.now()
  let total
  const watch = async () => {
    const info = await stat(local)
    if (!info.isFile()) return
    total = info.size
    if (!onData || !total || stop.signal.aborted) return
    await delay(250, undefined, { signal: stop.signal })
    let start = started
    let baseline = offset
    let previous
    let pending = ''
    await monitor(stop.signal, (chunk, channel) => {
      if (channel !== 'stdout' || stop.signal.aborted) return
      const lines = (pending + chunk).split(/\r?\n/)
      pending = lines.pop().slice(-64)
      for (const line of lines) {
        const match = /^DSH-SIZE (\d+)$/.exec(line)
        if (!match) continue
        const size = Number(match[1])
        if (!Number.isSafeInteger(size) || size >= info.size || size === previous) continue
        if (baseline === undefined || size < baseline || size < previous) {
          baseline = size
          start = Date.now()
        }
        previous = size
        report(progressLine(size, baseline, Date.now() - start, info.size, 'remote'), 'stdout')
      }
    })
    if (!stop.signal.aborted) report('Remote size monitoring ended. Upload continues.\n', 'stderr')
  }
  const watcher = watch().catch(() => {
    if (!stop.signal.aborted) report('Remote size unavailable. Upload continues.\n', 'stderr')
  })
  let result
  try {
    result = await copy()
  } finally {
    abort()
    signal?.removeEventListener('abort', abort)
    await watcher
  }
  if (result.exitCode === 0 && !result.aborted && !result.timedOut && !signal?.aborted) {
    const summary = total && offset !== undefined
      ? progressLine(total, offset, Date.now() - started, total, 'upload')
      : `Upload copy complete${total === undefined ? '' : ' · ' + total + ' B'} · 100.0%\n`
    report(summary, 'stdout')
    return { ...result, uploadSummary: summary.trim() }
  }
  return result
}

// Only retry data movement. Authentication, host key, TLS, path and permission errors are final.
export async function retryTransfer({ retries = 0, signal, onData }, copy) {
  for (let n = 0; ; n++) {
    signal?.throwIfAborted()
    const result = await copy()
    const err = String(result.stderr ?? '')
    if (result.exitCode === 0 || result.aborted || signal?.aborted || n >= retries
      || /authentication|permission denied|host key|identification has changed|certificate|login denied|530/i.test(err)
      || !(result.timedOut || /connection (?:refused|reset|closed|timed out)|broken pipe|curl: \((?:7|18|28|55|56)\)/i.test(err))) {
      return result
    }
    onData?.(`retry ${n + 1}/${retries}\n`, 'stderr')
    await delay(400 * 2 ** n, undefined, { signal })
  }
}

export async function copyWithRetry(options, copy) {
  const { local, direction, retries = 0, signal, onData, resume } = options
  let timer
  let active = true
  let initial = 0
  let start = Date.now()
  const fileState = async () => {
    try {
      const info = await stat(local, { bigint: true })
      if (!info.isFile()) return undefined
      return { size: Number(info.size), mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs, ino: info.ino, dev: info.dev }
    } catch {
      return undefined
    }
  }
  const sameFile = (a, b) => a !== undefined && b !== undefined
    && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
    && a.ino === b.ino && a.dev === b.dev
  // 下载前先快照目标文件。非续传时，旧目标在本次传输改写它之前不属于本次进度。
  const baseline = direction === 'download' && onData ? await fileState() : undefined
  let reported = false
  let lastSize
  const progress = async (final = false) => {
    if (direction !== 'download') return
    const state = await fileState()
    if (!active) return
    if (resume) {
      if (state === undefined) return
      const size = state.size
      if (size < initial) { initial = 0; start = Date.now() }
      reported = true
      onData(progressLine(size, initial, Date.now() - start, options.total), 'stdout')
      return
    }
    if (baseline !== undefined && sameFile(state, baseline) && lastSize === undefined) {
      // 旧目标文件还没被截断或重写：不能把它的旧大小当成本次传输量，更不能提前显示 100%。
      if (final) {
        reported = true
        onData(progressLine(0, 0, Date.now() - start, options.total), 'stdout')
      }
      return
    }
    if (state === undefined) {
      if (final && !reported) {
        reported = true
        onData(progressLine(0, 0, Date.now() - start, options.total), 'stdout')
      }
      return
    }
    const size = state.size
    if (lastSize !== undefined && size < lastSize) start = Date.now()
    lastSize = size
    reported = true
    onData(progressLine(size, 0, Date.now() - start, options.total), 'stdout')
  }
  if (onData) {
    onData(`${direction} ${local}\n`, 'stdout')
    if (direction === 'download') {
      initial = resume ? baseline?.size ?? 0 : 0
      timer = setInterval(progress, 750)
    } else if (baseline !== undefined) onData(`source ${baseline.size} B\n`, 'stdout')
  }
  try {
    const result = await retryTransfer({ retries, signal, onData }, copy)
    if (result.exitCode === 0 && timer) await progress(true)
    return result
  } finally {
    active = false
    clearInterval(timer)
  }
}
