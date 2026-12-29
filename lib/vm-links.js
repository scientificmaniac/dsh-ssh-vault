// Settings-only VM lifecycle. No SSH login, guest command or editable network
// target in the diagnostic API. The other plugin only supplies inventory facts.
import { createHash, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { maskHost } from './vault.js'
import { t } from './i18n.js'

const digest = text => createHash('sha256').update(text).digest('hex')
const validKey = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const fail = code => { throw Object.assign(new Error(code), { vmCode: code }) }
const failure = code => ({ code, error: t('vmLink.' + code) })
const writes = new Set(['create', 'link', 'unlink', 'update', 'trust'])
const actions = new Set(['list', 'view', 'check', 'connect', ...writes])
const params = {
  list: ['keys'], view: ['key'], link: ['target', 'confirm'], check: ['wait', 'timeoutMs'],
  update: ['review', 'confirm'], trust: ['review', 'confirm'],
  create: ['confirm'], unlink: ['confirm'], connect: ['confirm'],
}
const equalAlias = (a, b) => a.toLowerCase() === b.toLowerCase()
const endpoint = host => isIP(host) === 6 ? new URL('http://[' + host + ']').hostname.slice(1, -1) : host
const sameAddress = (a, b) => endpoint(a) === endpoint(b)
export const vmRevision = host => !host ? '' : digest(JSON.stringify([
  host.vmLink?.id, host.alias, host.host, host.port, host.jump, host.createdAt, host.updatedAt,
]))
const summary = host => ({
  key: host.vmLink.key, instance: host.vmLink.instance, revision: vmRevision(host), alias: host.alias, port: host.port,
})
function selected(records, key, expected) {
  const found = records.filter(record => record.vmLink?.key === key)
  if (found.length > 1 || (expected !== undefined && vmRevision(found[0]) !== expected)) fail('stale')
  return found[0]
}
function conflicts(records, host, address) {
  return records.some(item => item.alias !== host.alias && item.port === host.port && sameAddress(item.host, address))
}

// An additional algorithm alone cannot prove continuity. Reject a changed key
// of a known type even if another algorithm still matches. Never replace pins.
export function compareVmKeys({ known, atTarget, scanned }, changed) {
  const matches = (a, b) => a.type === b.type && a.fingerprint === b.fingerprint
  const conflict = known.some(old => scanned.some(key => old.type === key.type && !matches(old, key)))
    || (changed && atTarget.some(key => !known.some(old => matches(old, key))))
  const matched = scanned.find(key => known.some(old => matches(old, key)))
  if (conflict || (known.length && !matched)) return { identity: 'mismatch' }
  if (!matched) return { identity: 'unknown' }
  return { identity: 'verified', fingerprint: matched.fingerprint }
}

export function createVmLinks({ vault, getTargets, identities, terminal, lock = (_, task) => task(), now = Date.now }) {
  const reviews = new Map()
  const active = new Set()
  const issue = (action, detail) => {
    for (const [token, entry] of reviews) if (entry.expires <= now()) reviews.delete(token)
    if (reviews.size >= 128) reviews.delete(reviews.keys().next().value)
    const token = randomUUID()
    reviews.set(token, { action, ...detail, expires: now() + 120000 })
    return token
  }
  const consume = body => {
    const entry = reviews.get(body.review)
    reviews.delete(body.review)
    if (!entry || entry.action !== body.action || entry.key !== body.key || entry.revision !== body.revision ||
      entry.instance !== body.instance || entry.expires <= now()) fail('stale')
    return entry
  }

  const dispatch = async (body, signal, create) => {
    const { action, key, instance } = body
    if (!actions.has(action) || (action === 'create') !== !!create) fail('invalid')
    const fields = ['action', ...params[action]]
    if (action !== 'list' && action !== 'view') fields.push('key', 'instance', 'revision')
    if (Object.keys(body).some(k => !fields.includes(k))) fail('invalid')
    if (vault.locked) fail('locked')
    const targets = () => {
      const service = getTargets()
      if (service?.version !== 1 || typeof service.describe !== 'function' || typeof service.visible !== 'function') fail('missing')
      return service
    }
    if (action === 'list') {
      if (!Array.isArray(body.keys) || body.keys.length > 1024 || !body.keys.every(validKey)) fail('invalid')
      const visible = new Set(await targets().visible(body.keys))
      const records = await vault.list({ passive: true, signal })
      return { links: records.filter(h => h.vmLink && visible.has(h.vmLink.key)).map(summary), terminal: !!terminal }
    }
    if (!validKey(key)) fail('invalid')
    const writing = writes.has(action)
    if ((writing || action === 'connect') && body.confirm !== true) fail('confirm')
    if (action !== 'view' && (typeof body.revision !== 'string' || typeof instance !== 'string')) fail('invalid')
    const observe = async live => {
      signal.throwIfAborted()
      const vm = await targets().describe(key, { live, signal })
      signal.throwIfAborted()
      if (vm?.key !== key || (vm.state === 'missing' && !['view', 'unlink'].includes(action))) fail('missing')
      if (writing && vm.writable !== true) fail('denied')
      if (action !== 'view' && vm.instance !== instance) fail('stale')
      return vm
    }
    if (action === 'view') {
      const vm = await observe(false)
      const records = await vault.list({ passive: true, signal })
      const linked = selected(records, key)
      return {
        key, instance: vm.instance, writable: vm.writable === true, terminal: !!terminal,
        link: linked ? { ...summary(linked), host: linked.host, stale: linked.vmLink.instance !== vm.instance } : null,
        candidates: records.filter(r => !r.vmLink || r === linked).map(r => ({
          alias: r.alias, host: maskHost(r.host), port: r.port, target: vmRevision(r),
          // Older vmImport records are hints only. Never infer a binding from a name or an IP.
          legacy: r.source?.plugin === 'dsh-vm-control' && typeof r.source.ref === 'string' &&
            digest(path.resolve(r.source.ref).toLowerCase()) === key,
        })),
      }
    }
    if (['link', 'unlink', 'create'].includes(action)) {
      await observe(false)
      const saved = await vault.changeVmLink(records => {
        const previous = selected(records, key, body.revision)
        if (action === 'unlink') {
          if (!previous) fail('stale')
          return { previous }
        }
        const link = { key, instance, id: randomUUID() }
        if (create) {
          if (previous || records.some(r => equalAlias(r.alias, create.alias)) ||
            Object.hasOwn(Object.prototype, create.alias)) fail('alias')
          return { create, link }
        }
        const target = records.find(r => vmRevision(r) === body.target)
        if (!target || (target.vmLink && target !== previous)) fail('stale')
        if (records.some(r => r !== target && equalAlias(r.alias, target.alias))) fail('alias')
        return { previous, target, link }
      }, signal)
      return { link: saved ? summary(saved) : null }
    }

    const review = ['update', 'trust'].includes(action) ? consume(body) : undefined
    const getLinked = records => {
      const host = selected(records, key, body.revision)
      if (!host || host.vmLink.instance !== instance) fail('stale')
      if (host.jump || !Number.isInteger(host.port) || host.port < 1 || host.port > 65535) fail('direct')
      if (action === 'update' && host.pendingRotation) fail('rotation')
      return host
    }
    const inspect = async () => {
      const records = await vault.list({ signal })
      const host = getLinked(records)
      const vm = await observe(true)
      const { address, source, tools } = vm
      const base = { oldHost: host.host, port: host.port, tools, source }
      if (vm.state !== 'running') return { ...base, state: ['paused', 'stopped'].includes(vm.state) ? vm.state : 'unavailable' }
      if (!['tools', 'static'].includes(source) || !isIP(address) || address.includes('%')) {
        return { ...base, state: !source ? 'tools' : 'no-address' }
      }
      const changed = !sameAddress(address, host.host)
      const detail = { ...base, address, changed }
      if (changed && conflicts(records, host, address)) return { ...detail, state: 'conflict' }
      if (review && (review.address !== address || review.source !== source)) fail('stale')
      const result = await identities.withVmKeys({ host: host.host, port: host.port },
        { host: address, port: host.port }, signal, async (keys, pin) => {
          signal.throwIfAborted()
          const { identity, fingerprint } = compareVmKeys(keys, changed)
          const state = identity === 'verified' ? (changed ? 'changed' : 'ready') : identity
          const report = { ...detail, state, identity, fingerprint, known: keys.known, scanned: keys.scanned }
          const allowed = state === 'changed' && !host.pendingRotation ? 'update'
            : state === 'unknown' && !changed ? 'trust' : ''
          const evidence = digest(JSON.stringify([keys.known, keys.atTarget, keys.scanned]
            .map(set => set.map(item => item.fingerprint).sort())))
          if (host.pendingRotation && changed) report.rotation = true
          if (action === 'check' || (action === 'connect' && state !== 'ready')) {
            // Check that the association still exists after a potentially slow handshake.
            getLinked(await vault.list({ signal }))
            if (allowed && vm.writable) {
              report.review = issue(allowed, {
                key, instance, revision: body.revision, address, source, evidence,
                fingerprint: fingerprint ?? keys.scanned[0].fingerprint,
              })
              report.fingerprint = fingerprint ?? keys.scanned[0].fingerprint
            }
            return report
          }
          if (review && (allowed !== action || evidence !== review.evidence || review.expires <= now())) fail('stale')
          // Never use client-supplied or pre-reboot data for a commit/terminal.
          const fresh = await observe(true)
          if (fresh.state !== 'running' || fresh.address !== address || fresh.source !== source) fail('stale')
          const current = getLinked(await vault.list({ signal }))
          signal.throwIfAborted()
          if (action === 'connect') {
            await terminal(current, signal)
            return { ...report, opened: true }
          }
          return pin(review.fingerprint, async () => {
            if (action === 'trust') {
              getLinked(await vault.list({ signal }))
              signal.throwIfAborted()
              return { trusted: true }
            }
            const saved = await vault.changeVmLink(latest => {
              const previous = getLinked(latest)
              if (conflicts(latest, previous, address)) fail('stale')
              return { previous, address }
            }, signal)
            return { link: summary(saved) }
          })
        })
      return result ?? { ...detail, state: 'unreachable' }
    }
    if (action === 'connect' && !terminal) fail('terminal')
    const alias = getLinked(await vault.list({ signal })).alias
    do {
      signal.throwIfAborted()
      const result = await lock(alias, inspect, signal)
      if (review && !result.link && !result.trusted) fail('stale')
      if (action !== 'check' || body.wait !== true ||
          !['stopped', 'unavailable', 'tools', 'no-address', 'unreachable'].includes(result.state)) return result
      await delay(2500, undefined, { signal })
    } while (true)
  }

  return {
    available() {
      try {
        const service = getTargets()
        return service?.version === 1 && typeof service.describe === 'function' && typeof service.visible === 'function'
      } catch { return false }
    },
    clear() {
      for (const controller of active) controller.abort()
      reviews.clear()
    },
    async run(body, outer, create) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return failure('invalid')
      const controller = new AbortController()
      const { signal } = controller
      const cancel = () => controller.abort()
      const wait = body.action === 'check' && body.wait === true
      const budget = wait ? body.timeoutMs ?? 120000 : 45000
      if (!Number.isInteger(budget) || budget < 1 || budget > 300000) return failure('invalid')
      const timer = setTimeout(() => controller.abort(new Error('timeout')), budget)
      active.add(controller)
      if (outer?.aborted) cancel()
      else outer?.addEventListener('abort', cancel, { once: true })
      try {
        signal.throwIfAborted()
        const work = dispatch(body, signal, create)
        // A write in the final atomic rename or pin rollback must finish before
        // reporting its outcome. Discovery may ignore cancellation on older hosts.
        const value = writes.has(body.action) || body.action === 'connect' ? await work
          : await Promise.race([work, new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }))])
        return { value }
      } catch (error) {
        if (error?.vmCode === 'pin-uncertain') return failure(error.vmCode)
        if (vault.locked) return failure('locked')
        if (signal.aborted) return failure(signal.reason?.message === 'timeout' ? 'timeout' : 'cancelled')
        return failure(error?.vmCode ?? 'failed')
      } finally {
        clearTimeout(timer)
        active.delete(controller)
        outer?.removeEventListener('abort', cancel)
      }
    },
  }
}
