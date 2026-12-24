import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export const transferOptions = {
  resume: { type: 'boolean', description: 'Continue a known partial copy of the same file. Never use on unrelated files.' },
  retries: { type: 'integer', minimum: 0, maximum: 3, description: 'Retries on transient transport errors, default 0.' },
  limit_kbps: { type: 'integer', minimum: 1, maximum: 10000000, description: 'Bandwidth cap in kilobits per second.' },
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

export async function fileHash(file, signal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk)
  return hash.digest('hex')
}

// Only retry data movement. Authentication, host key, TLS, path and permission errors are final.
export async function copyWithRetry({ local, direction, retries = 0, signal, onData }, copy) {
  let timer
  let active = true
  if (onData) {
    onData(`${direction} ${local}\n`, 'stdout')
    const progress = async () => {
      const size = await stat(local).then((s) => s.isFile() ? s.size : undefined, () => undefined)
      if (active && size !== undefined) onData(`${direction === 'download' ? 'received' : 'source'} ${size} B\n`, 'stdout')
    }
    await progress()
    if (direction === 'download') timer = setInterval(progress, 750)
  }
  try {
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
  } finally {
    active = false
    clearInterval(timer)
  }
}
