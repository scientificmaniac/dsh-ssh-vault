import { createHash, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'

const machine = createHash('sha256').update(hostname().toLowerCase()).digest('hex')
const sessions = new Set()
const active = row => ['queued', 'running', 'cancelling'].includes(row.status)
const kept = row => active(row) || !!row.checkpoint
const kinds = new Set(['command', 'upload', 'download', 'syncPreview', 'syncApply', 'webUpload', 'webDownload', 'terminal'])
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'paused'])
const validId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)

// Do not mark a job owned by another live desktop or CLI instance as lost.
function abandoned(row) {
  if (!active(row) || row.machine !== machine) return false
  if (row.pid === process.pid) return !sessions.has(row.session)
  if (!Number.isSafeInteger(row.pid) || row.pid <= 0) return false
  try { process.kill(row.pid, 0) }
  catch (error) { return error.code === 'ESRCH' }
  return false
}

function prune(rows) {
  let count = 0
  rows.sort((a, b) => b.updated - a.updated)
  for (let i = 0; i < rows.length; i++) {
    if (!kept(rows[i]) && ++count > 200) rows.splice(i--, 1)
  }
}

// Persist only the fields chosen here. Commands, arguments, stdout, stderr,
// credentials and sync confirmations never form part of the task journal.
export class TaskCenter {
  #session = randomUUID()
  #controls = new Map()
  #pending = new Map()
  #disposed = false

  constructor(vault) {
    this.vault = vault
    sessions.add(this.#session)
  }

  async #records(change) {
    const pending = new Map(this.#pending)
    const value = await this.vault.taskRecords(rows => {
      let changed = false
      for (const row of rows) {
        const outcome = pending.get(row.id)
        if (outcome && row.session === this.#session && active(row)) {
          const { offset, ...fields } = outcome
          Object.assign(row, fields)
          if (offset !== undefined && row.checkpoint) row.checkpoint.offset = offset
          changed = true
        } else if (abandoned(row)) {
          row.status = 'interrupted'
          row.updated = Date.now()
          changed = true
        }
      }
      const result = change(rows)
      if (changed || result.changed) prune(rows)
      return { changed: changed || result.changed, value: result.value }
    })
    for (const [id, outcome] of pending) if (this.#pending.get(id) === outcome) this.#pending.delete(id)
    return value
  }

  async begin({ kind, alias, id = randomUUID(), count, size, name, checkpoint }, cancel) {
    if (this.#disposed || !kinds.has(kind) || !validId(id)) throw new Error('Invalid task.')
    const now = Date.now()
    const row = { id, kind, status: 'queued', started: now, updated: now, pid: process.pid, session: this.#session, machine }
    if (typeof alias === 'string') row.alias = alias.slice(0, 160)
    if (Number.isSafeInteger(count)) row.count = count
    if (Number.isSafeInteger(size) && size >= 0) row.size = size
    if (typeof name === 'string' && kind.startsWith('web')) row.name = name.slice(0, 255)
    if (checkpoint) row.checkpoint = checkpoint
    await this.#records(rows => {
      if (rows.some(item => item.id === id)) throw new Error('Duplicate task.')
      if (rows.filter(kept).length >= 128) throw new Error('Too many active tasks. Finish or discard existing transfers first.')
      rows.unshift(row)
      return { changed: true }
    })
    if (this.#disposed) throw new Error('Host is stopping.')
    this.#controls.set(id, { cancel })
    return this.#handle(id)
  }

  async claim(id, cancel) {
    if (this.#disposed || !validId(id)) throw new Error('Invalid task.')
    const checkpoint = await this.#records(rows => {
      const row = rows.find(item => item.id === id)
      if (!row?.checkpoint || active(row)) throw new Error('Transfer not available.')
      Object.assign(row, { status: 'running', session: this.#session, machine, pid: process.pid, updated: Date.now() })
      return { changed: true, value: row.checkpoint }
    })
    if (this.#disposed) throw new Error('Host is stopping.')
    this.#controls.set(id, { cancel })
    return { ...this.#handle(id), checkpoint }
  }

  #handle(id) {
    const update = fields => this.#records(rows => {
      const row = rows.find(item => item.id === id)
      if (!row || row.session !== this.#session || !active(row)) throw new Error('Task is no longer active.')
      if (row.status === 'cancelling' && fields.status === 'running') throw new Error('Task cancelled.')
      Object.assign(row, { updated: Date.now() }, fields)
      return { changed: true }
    })
    return {
      id,
      save: checkpoint => update({ checkpoint }),
      progress: (phase, bytes) => {
        const control = this.#controls.get(id)
        if (control) control.progress = { phase, bytes }
      },
      running: jobId => update({ status: 'running', ...(typeof jobId === 'string' && /^[\w.:-]{1,128}$/.test(jobId) ? { jobId } : {}) }),
      finish: async (status, { exitCode, reason, retain = false, offset } = {}) => {
        if (!this.#controls.delete(id)) return
        const result = { status: terminal.has(status) ? status : 'failed', updated: Date.now() }
        if (Number.isSafeInteger(exitCode)) result.exitCode = exitCode
        if (['timeout', 'transport', 'registration'].includes(reason)) result.reason = reason
        if (!retain) result.checkpoint = undefined
        else if (Number.isSafeInteger(offset) && offset >= 0) result.offset = offset
        // A job may finish while the vault is locked. Keep just its disposition
        // in memory until the next successful transaction, never write plaintext.
        this.#pending.set(id, result)
        try { await this.#records(() => ({})) } catch { /* retried on unlock/list */ }
      },
    }
  }

  async request({ action = 'list', id, confirm } = {}) {
    if (this.#disposed) throw new Error('Host is stopping.')
    if (action === 'list') {
      const rows = await this.#records(rows => ({ value: rows }))
      return { items: rows.map(({ session, machine, pid, checkpoint, ...row }) => ({
        ...row, cancellable: session === this.#session && !!this.#controls.get(row.id)?.cancel
          && active(row) && row.status !== 'cancelling',
        resumable: !!checkpoint && !active(row),
        ...(checkpoint ? { path: checkpoint.path, source: checkpoint.source, bytes: checkpoint.offset,
          ready: checkpoint.ready === true, ...this.#controls.get(row.id)?.progress } : {}),
      })) }
    }
    if (confirm !== true) throw new Error('Confirmation required.')
    if (action === 'clear') {
      return this.#records(rows => {
        const before = rows.length
        rows.splice(0, rows.length, ...rows.filter(kept))
        return { changed: rows.length !== before, value: { cleared: before - rows.length } }
      })
    }
    if (action === 'cancel' && validId(id)) {
      const control = this.#controls.get(id)
      if (!control?.cancel) throw new Error('Task is not running in this host.')
      await this.#records(rows => {
        const row = rows.find(item => item.id === id)
        if (!row || row.session !== this.#session || !active(row)) throw new Error('Task has already ended.')
        row.status = 'cancelling'
        row.updated = Date.now()
        return { changed: true }
      })
      control.cancel()
      return { requested: true }
    }
    throw new Error('Unknown task action.')
  }

  async dispose() {
    this.#disposed = true
    const dirty = this.#controls.size || this.#pending.size
    for (const control of this.#controls.values()) control.cancel?.()
    this.#controls.clear()
    sessions.delete(this.#session)
    if (dirty && !this.vault.locked) {
      try { await this.#records(() => ({})) } catch { /* startup will reconcile */ }
    }
  }
}
