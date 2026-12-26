import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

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

export function progressLine(size, initial, elapsed, total) {
  const rate = Math.round(Math.max(0, size - initial) * 1000 / Math.max(1, elapsed))
  const pct = total > 0 ? ` · ${Math.min(100, size / total * 100).toFixed(1)}%` : ''
  const eta = rate > 0 && total > size ? ` · ETA ${Math.ceil((total - size) / rate)}s` : ''
  return `received ${size} B${pct} · ${rate} B/s${eta}\n`
}

// Only retry data movement. Authentication, host key, TLS, path and permission errors are final.
export async function copyWithRetry(options, copy) {
  const { local, direction, retries = 0, signal, onData, resume } = options
  let timer
  let active = true
  const sizeOf = () => stat(local).then((s) => s.isFile() ? s.size : undefined, () => undefined)
  let initial = 0
  let start = Date.now()
  const progress = async () => {
    const size = await sizeOf()
    if (!active || size === undefined) return
    if (size < initial) { initial = 0; start = Date.now() }
    onData(progressLine(size, initial, Date.now() - start, options.total), 'stdout')
  }
  if (onData) {
    onData(`${direction} ${local}\n`, 'stdout')
    const size = await sizeOf()
    if (direction === 'download') {
      initial = resume ? size ?? 0 : 0
      timer = setInterval(progress, 750)
    } else if (size !== undefined) onData(`source ${size} B\n`, 'stdout')
  }
  try {
    for (let n = 0; ; n++) {
      signal?.throwIfAborted()
      const result = await copy()
      if (result.exitCode === 0 && timer) await progress()
      const err = String(result.stderr ?? '')
      if (result.exitCode === 0 || result.aborted || signal?.aborted || n >= retries
        || /authentication|permission denied|host key|identification has changed|certificate|login denied|530/i.test(err)
        || !(result.timedOut || /connection (?:refused|reset|closed|timed out)|broken pipe|curl: \((?:7|18|28|55|56)\)/i.test(err))) {
        return result
      }
      onData?.(`retry ${n + 1}/${retries}\n`, 'stderr')
      await delay(400 * 2 ** n, undefined, { signal })
    }
  } finally {
    active = false
    clearInterval(timer)
  }
}
