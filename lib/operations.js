import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// A bounded preview is only available while the matching call is running.
export class LiveOutput {
  #entries = new Map()

  async run(callId, task) {
    if (!callId || this.#entries.has(callId) || this.#entries.size >= 64) return task()
    const entry = { text: '', version: 0 }
    this.#entries.set(callId, entry)
    try {
      return await task((chunk) => {
        entry.text = (entry.text + chunk).slice(-16384)
        entry.version++
      })
    } finally {
      this.#entries.delete(callId)
    }
  }

  read({ callId, version }) {
    const entry = this.#entries.get(callId)
    if (!entry) return { active: false }
    return { active: true, version: entry.version, ...(entry.version === version ? {} : { text: entry.text }) }
  }
}

export async function runBatch(aliases, concurrency = 4, signal, task) {
  if (!Array.isArray(aliases) || !aliases.length || aliases.length > 64
    || aliases.some((alias) => typeof alias !== 'string' || !alias.trim())) throw new Error('Select 1–64 host aliases.')
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) throw new Error('concurrency must be 1–8.')
  const targets = [...new Set(aliases)]
  const rows = []
  let position = 0
  async function worker() {
    while (position < targets.length && !signal?.aborted) {
      const index = position++
      const alias = targets[index]
      try {
        const result = await task(alias)
        rows[index] = { alias, ...result }
      } catch (error) {
        rows[index] = { alias, ok: false, text: error.message }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(targets.length, concurrency) }, worker))
  const failures = rows.filter((row) => !row.ok).length
  const text = [
    `${rows.length - failures}/${targets.length} succeeded`,
    ...rows.map((row) => `── ${row.alias} [${row.ok ? 'ok' : 'failed'}] ──\n${row.text}`),
    ...(failures ? ['[exit code: 1]'] : []),
  ].join('\n')
  if (signal?.aborted) throw Object.assign(new Error(`Cancelled\n${text}`), { name: 'AbortError' })
  return text
}

// Audit is opt-in. Only explicitly selected metadata can reach disk.
export class Audit {
  #queue = Promise.resolve()

  constructor(dir, enabled, maxBytes = 1024 * 1024) {
    this.dir = dir
    this.enabled = enabled
    this.preference = join(dir, 'settings.json')
    try {
      const saved = JSON.parse(readFileSync(this.preference, 'utf8'))
      if (typeof saved.enabled === 'boolean') this.enabled = saved.enabled
    } catch (error) {
      if (error.code !== 'ENOENT') this.writeFailed = true
    }
    this.maxBytes = maxBytes
    this.file = join(dir, 'audit.jsonl')
  }

  async setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Expected an audit toggle.')
    await mkdir(this.dir, { recursive: true })
    const temp = this.preference + '.' + randomUUID()
    await writeFile(temp, JSON.stringify({ enabled }), { mode: 0o600, flag: 'wx' })
    await rename(temp, this.preference)
    this.enabled = enabled
  }

  async track(tool, alias, action, owner, run) {
    if (!this.enabled) return run()
    const start = Date.now()
    let result
    try {
      result = await run()
      return result
    } catch (error) {
      if (error?.code === 'permission') {
        result = { denied: true }
        error.audited = true
      }
      throw error
    } finally {
      const event = {
        at: new Date(start).toISOString(), tool, alias, action, owner,
        durationMs: Date.now() - start, exitCode: result?.exitCode ?? null,
        status: result?.denied ? 'denied' : result?.aborted ? 'cancelled' : result?.timedOut ? 'timeout' : result?.exitCode === 0 ? 'ok' : 'failed',
      }
      this.#queue = this.#queue.then(async () => {
        await mkdir(this.dir, { recursive: true })
        const size = await stat(this.file).then((s) => s.size, () => 0)
        if (size > this.maxBytes) await rename(this.file, this.file + '.1')
        await appendFile(this.file, JSON.stringify(event) + '\n', { mode: 0o600 })
      }).catch(() => { this.writeFailed = true })
      await this.#queue
    }
  }

  async search({ alias, query = '', status, from = '', to = '', offset = 0 } = {}) {
    const valid = date => date === '' || typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date)
      && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date
    if (typeof query !== 'string' || query.length > 128 || !valid(from) || !valid(to) || (from && to && from > to)
      || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid audit filter.')
    const needle = query.trim().toLowerCase()
    const matches = (await this.entries(alias, true)).filter(event => {
      const day = event.at.slice(0, 10)
      return (!from || day >= from) && (!to || day <= to) && (!status || event.status === status)
        && [event.tool, event.action, event.owner, event.alias, event.status].join(' ').toLowerCase().includes(needle)
    }).sort((a, b) => b.at.localeCompare(a.at))
    return { entries: matches.slice(offset, offset + 50).reverse(), total: matches.length, offset }
  }

  async entries(alias, rotated = false) {
    await this.#queue
    const read = file => readFile(file, 'utf8').catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return ''
    })
    const data = (rotated ? await read(this.file + '.1') + '\n' : '') + await read(this.file)
    const entries = []
    for (const line of data.split('\n')) {
      if (!line) continue
      try {
        const event = JSON.parse(line)
        if (typeof event?.at !== 'string') { this.writeFailed = true; continue }
        if (!alias || event.alias === alias) entries.push(event)
      } catch { this.writeFailed = true }
    }
    return rotated ? entries : entries.slice(-50)
  }

  async recent(alias) {
    if (!this.enabled) return 'Audit disabled. Enable audit in Settings or plugin configuration.'
    const lines = (await this.entries(alias)).map((entry) => JSON.stringify(entry))
    if (this.writeFailed) lines.unshift('Some audit writes failed.')
    return lines.join('\n') || 'No matching events.'
  }
}
