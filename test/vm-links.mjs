// Real vault files and HTTP handlers. VMware, keyscan and opening a terminal are
// controlled fixtures. No shell, login, infrastructure or user files are used.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createIdentityManager } from '../lib/identity.js'
import { manualProbe } from '../lib/hosts.js'
import { Vault } from '../lib/vault.js'
import { createVaultApi } from '../lib/vault-api.js'
import { compareVmKeys, createVmLinks, vmRevision } from '../lib/vm-links.js'

const key = 'a'.repeat(64), instance = 'b'.repeat(64), otherKey = 'c'.repeat(64)
const base = { key, instance, revision: '' }
const host = { alias: 'lab', host: '192.0.2.7', port: 2222, username: 'account-not-public', shell: 'bash',
  auth: { type: 'password', password: 'test-only-secret' }, description: 'not-shared', compression: true, tags: ['lab'] }
const nextIp = '192.0.2.88'
const record = { alias: host.alias, host: host.host, port: host.port, username: host.username,
  authType: 'agent', hostKeyPolicy: 'strict', confirm: true, vm: base }
const publicKey = n => 'ssh-ed25519 ' + Buffer.concat([
  Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, n),
]).toString('base64')
const pin = (ip, n = 1) => '[' + ip + ']:' + host.port + ' ' + publicKey(n) + '\n'
const assertPublic = value => assert.doesNotMatch(JSON.stringify(value),
  /test-only-secret|account-not-public|not-shared|privateKeyPath|credentialRef|password|ssh-ed25519 AAAA|vmLink|\.vmx/i)

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'vault-link-test-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  const state = {
    writable: true, visible: true, state: 'running', address: host.host, source: 'tools', tools: 'running',
    instance, clock: 0, keyNumber: 1, observations: [], scans: [], opened: [], audit: [],
  }
  const targets = {
    version: 1,
    visible: async keys => state.visible ? keys : [],
    async describe(key, { live, signal }) {
      state.observations.push({ key, live })
      if (!state.visible) return
      if (state.onObserve) await state.onObserve({ key, live, signal })
      return { key, instance: state.instance, writable: state.writable,
        ...(live ? { state: state.state, address: state.address, source: state.source, tools: state.tools } : {}) }
    },
  }
  const file = join(dir, 'known_hosts')
  const identities = createIdentityManager(file, async (target, signal) => {
    state.scans.push(target)
    if (state.onScan) await state.onScan(signal)
    if (state.offline) throw new Error('offline')
    return pin(target.host, state.keyNumber)
  })
  const store = () => new Vault({ dir, keyProtection: 'file', ...options.vault })
  const vault = store()
  const linksFor = vault => createVmLinks({
    vault, identities, getTargets: () => state.disabled ? undefined : targets, now: () => state.clock,
    terminal: options.terminal === false ? undefined : async record => { state.opened.push(record.host) },
  })
  const links = linksFor(vault)
  t.after(() => links.clear())
  const run = async (action, fields = {}, signal) => {
    const response = await links.run({ action, ...(action === 'view' ? { key } : action === 'list' ? {} : base), ...fields }, signal)
    assertPublic(response)
    return response
  }
  const audit = { track: async (_, alias, action, source, task) => { state.audit.push({ alias, action, source }); return task() } }
  const api = createVaultApi({ vault, vaultDir: dir, vmLinks: options.disabled ? undefined : links,
    requestRejection: () => state.reject, audit })
  const post = async (action, body, { method = 'POST', type = 'application/json', res = new EventEmitter() } = {}) => {
    const req = { method, url: '/ssh-vault/' + action, headers: { 'content-type': type },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) } }
    let status, content, headers
    res.writeHead = (s, h) => { status = s; headers = h }
    res.end = data => { res.writableEnded = true; content = data }
    await api(req, res)
    return { status, headers, ...(typeof content === 'string' && content.startsWith('{') ? JSON.parse(content) : {}) }
  }
  const link = async (record = host) => {
    await vault.put(record)
    const candidate = (await run('view')).value.candidates.find(c => c.alias === record.alias)
    const reply = await run('link', { target: candidate.target, confirm: true })
    assert.ok(reply.value?.link, JSON.stringify(reply))
    return { revision: reply.value.link.revision }
  }
  const writeKeys = (...lines) => writeFile(file, lines.join(''))
  const readKeys = () => readFile(file, 'utf8')
  return { state, vault, run, links, post, link, writeKeys, readKeys, dir, store, linksFor, identities }
}

test('HTTP session guard, JSON, POST, disabled compatibility and unavailable service', async t => {
  const { post, state, run, dir } = await fixture(t)
  state.reject = 401
  assert.equal((await post('vmCreate', record)).status, 401)
  state.reject = 403
  assert.equal((await post('vmLinks', { action: 'list', keys: [key] })).status, 403)
  state.reject = undefined
  assert.equal((await post('vmLinks', {}, { method: 'GET' })).status, 405)
  assert.equal((await post('vmCreate', record, { type: 'text/plain' })).status, 415)
  assert.equal((await run('list', { keys: [key] })).value.links.length, 0)
  assert.equal((await run('view')).value.link, null)
  assert.deepEqual(await readdir(dir), [])
  state.disabled = true
  assert.equal((await run('view')).code, 'missing')
  const off = await fixture(t, { disabled: true })
  assert.equal((await off.post('vmCreate', record)).error.code, 'compat-disabled')
  assert.equal((await off.post('vmLinks', { action: 'view', key })).error.code, 'compat-disabled')
})

test('vmCreate is strict and create-only, cannot merge credentials, rename, upload, or accept an unconfirmed host', async t => {
  const { post, state, vault, run } = await fixture(t)
  for (const override of [{ confirm: false }, { hostKeyPolicy: 'accept-new' }, { renameFrom: 'test' },
    { jump: 'bastion' }, { sudoPassword: 'test-only-secret' }, { credentialRef: 'test' }, { privateKeyFile: {} },
    { alias: 'constructor' }, { vm: { ...base, instance: 'wrong' } }]) {
    assert.equal((await post('vmCreate', { ...record, ...override })).ok, false)
  }
  state.writable = false
  assert.equal((await post('vmCreate', record)).error.code, 'denied')
  state.writable = true
  assert.deepEqual(await vault.list(), [])
  const res = await post('vmCreate', { ...record, authType: 'password', password: host.auth.password })
  assert.equal(res.ok, true)
  assertPublic(res.value)
  assert.equal(res.value.link.alias, 'lab')
  assert.equal((await vault.get('lab')).auth.password, host.auth.password)
  assert.equal((await vault.get('lab')).hostKeyPolicy, 'strict')
  assert.equal((await post('vmCreate', { ...record, alias: 'LAB', vm: { ...base, key: otherKey } })).error.code, 'alias')
  assert.equal((await post('vmCreate', { ...record, alias: 'second' })).error.code, 'stale')
  assert.equal((await run('create', { confirm: true })).code, 'invalid')
  assert.equal(state.audit.at(-1).action, 'vm:create')
  assert.equal(state.scans.length, 0)
  assert.equal((await vault.list()).length, 1)
})

test('persistent one-to-one binding survives rename, never follows a recreated alias or a replacement VM', async t => {
  const { state, run, store, vault, link } = await fixture(t)
  const current = await link()
  const first = await store().get(host.alias)
  const list = (await run('list', { keys: [key] })).value.links
  assert.equal(list.length, 1)
  assert.deepEqual(Object.keys(list[0]).sort(), ['alias', 'instance', 'key', 'port', 'revision'])
  assert.equal(list[0].revision, current.revision)
  assert.equal((await run('view', { key: otherKey })).value.candidates.length, 0)
  state.visible = false
  assert.deepEqual((await run('list', { keys: [key] })).value.links, [])
  assert.equal((await run('view')).code, 'missing')
  state.visible = true
  const renamed = await vault.put({ ...first, alias: 'renamed' }, { renameFrom: host.alias, expected: first })
  assert.deepEqual(renamed.vmLink, first.vmLink)
  const after = (await run('view')).value.link
  assert.equal(after.alias, 'renamed')
  assert.notEqual(after.revision, current.revision)
  assert.equal((await run('unlink', { ...current, confirm: true })).code, 'stale')
  state.instance = 'd'.repeat(64)
  assert.equal((await run('view')).value.link.stale, true)
  assert.equal((await run('check', { revision: after.revision, instance: state.instance })).code, 'stale')
  assert.equal(state.scans.length, 0)
  await vault.remove('renamed')
  await vault.put(renamed)
  assert.equal((await run('view')).value.link, null)
})

test('rebind/unlink require writable VM, explicit confirmation and current revision, leaving both accounts intact', async t => {
  const { state, run, vault, link } = await fixture(t)
  const current = await link()
  await vault.put({ ...host, alias: 'two', host: nextIp })
  const view = (await run('view')).value
  const candidate = view.candidates.find(h => h.alias === 'two')
  assert.notEqual(candidate.host, nextIp)
  const rebind = { ...current, target: candidate.target }
  assert.equal((await run('link', rebind)).code, 'confirm')
  state.writable = false
  assert.equal((await run('unlink', { ...current, confirm: true })).code, 'denied')
  assert.equal((await run('link', { ...rebind, confirm: true })).code, 'denied')
  state.writable = true
  const moved = (await run('link', { ...rebind, confirm: true })).value.link
  assert.equal(moved.alias, 'two')
  assert.equal((await vault.get('lab')).vmLink, undefined)
  assert.equal((await run('unlink', { revision: moved.revision })).code, 'confirm')
  assert.deepEqual((await run('unlink', { revision: moved.revision, confirm: true })).value, { link: null })
  for (const row of await vault.list()) {
    assert.deepEqual(row.auth, host.auth)
    assert.equal(row.vmLink, undefined)
  }
  assert.deepEqual(state.scans, [])
})

test('ordinary host editor requires linked revision and a separate confirmation for manual endpoint changes', async t => {
  const { vault, link, post } = await fixture(t)
  const { revision } = await link()
  const request = { alias: host.alias, host: nextIp, username: host.username, port: host.port, authType: 'password' }
  assert.equal((await post('save', request)).ok, false)
  const view = (await post('list', {})).value.hosts[0]
  assert.equal(view.vmRevision, revision)
  assert.equal(view.manualProbe, true)
  assert.equal(view.vmLinked, true)
  const old = { ...request, renameFrom: 'lab', vmRevision: revision }
  assert.equal((await post('save', old)).ok, false)
  assert.equal((await vault.get('lab')).host, host.host)
  assert.equal((await post('save', { ...old, confirmDetach: true })).ok, true)
  const changed = await vault.get('lab')
  assert.equal(changed.host, nextIp)
  assert.equal(changed.vmLink, undefined)
  assert.equal((await post('save', { ...old, confirmDetach: true })).ok, false)
})

test('linked records and jump dependents skip automatic health, backups never transport the VM link', async t => {
  const { vault, link } = await fixture(t)
  await link()
  const row = await vault.get('lab')
  const hosts = new Map([['lab', row]])
  assert.equal(manualProbe(row, hosts), true)
  assert.equal(manualProbe({ ...host, alias: 'via', jump: 'lab' }, hosts), true)
  const clean = await fixture(t)
  const backup = await vault.backup('fixture-password')
  await clean.vault.restore(backup, 'fixture-password')
  assert.equal((await clean.vault.get('lab')).vmLink, undefined)
  assert.ok((await vault.get('lab')).vmLink)
})

test('only the linked endpoint is eligible. Invalid selectors and alternate host, port or credential fields fail closed', async t => {
  const { links, state, link, run } = await fixture(t)
  const current = await link()
  for (const extra of [{ host: nextIp }, { alias: 'lab' }, { port: 22 }, { address: nextIp }, { password: 'x' },
    { keys: [key] }, { target: 'x' }, { review: 'x' }, { wait: true, timeoutMs: 300001 }]) {
    assert.equal((await run('check', { ...current, ...extra })).code, 'invalid')
  }
  for (const params of [null, 'no', {}, [], { action: 'list', keys: ['no'] }, { action: 'view', key: nextIp }]) {
    assert.equal((await links.run(params)).code, 'invalid')
  }
  assert.deepEqual(state.scans, [])
})

test('VM off, paused, unknown runtime, no Tools, invalid IP and SSH down do not reuse the old address', async t => {
  const { link, state, run } = await fixture(t)
  const current = await link()
  for (const condition of ['stopped', 'paused', 'unavailable']) {
    state.state = condition
    assert.equal((await run('check', current)).value.state, condition)
  }
  state.state = 'running'
  state.source = undefined
  assert.equal((await run('check', current)).value.state, 'tools')
  state.source = 'tools'
  for (const address of ['', 'lab.example.invalid', '192.0.2.7 192.0.2.8', 'fe80::1%en0']) {
    state.address = address
    assert.equal((await run('check', current)).value.state, 'no-address')
  }
  state.address = nextIp
  state.offline = true
  assert.equal((await run('check', current)).value.state, 'unreachable')
  assert.deepEqual(state.scans, [{ host: nextIp, port: host.port }])
})

test('first trust is possible only for the same address and the exact reviewed, rescanned fingerprint', async t => {
  const { link, run, state, identities } = await fixture(t)
  const current = await link()
  const first = (await run('check', current)).value
  assert.equal(first.state, 'unknown')
  assert.equal(first.changed, false)
  assert.equal(first.fingerprint, first.scanned[0].fingerprint)
  assert.ok(first.review)
  const confirm = { ...current, review: first.review, confirm: true }
  state.keyNumber = 2
  assert.equal((await run('trust', confirm)).code, 'stale')
  assert.equal((await identities(host, { action: 'known' })).known.length, 0)
  state.writable = false
  assert.equal((await run('check', current)).value.review, undefined)
  state.writable = true
  const next = (await run('check', current)).value
  assert.equal((await run('trust', { ...current, review: next.review })).code, 'confirm')
  assert.equal((await run('trust', { ...confirm, review: next.review })).value.trusted, true)
  assert.equal((await run('trust', { ...confirm, review: next.review })).code, 'stale')
  assert.equal((await run('check', current)).value.state, 'ready')
  assert.deepEqual(state.opened, [])
})

test('verified DHCP move rechecks one IP and one port, transfers a matching pin and preserves record data', async t => {
  const { state, link, vault, run, writeKeys, readKeys, identities } = await fixture(t)
  const current = await link({ ...host, detectedOs: { icon: 'ubuntu' }, probe: { at: 'old' } })
  const before = await vault.get(host.alias)
  await writeKeys(pin(host.host))
  state.address = nextIp
  const result = (await run('check', current)).value
  assert.deepEqual([result.state, result.identity, result.oldHost, result.address, result.source],
    ['changed', 'verified', host.host, nextIp, 'tools'])
  assert.equal(await readKeys(), pin(host.host))
  assert.deepEqual(await vault.get(host.alias), before)
  assert.equal((await run('connect', { ...current, confirm: true })).value.state, 'changed')
  assert.deepEqual(state.opened, [])
  const body = { ...current, review: result.review, confirm: true }
  const saved = (await run('update', body)).value.link
  assert.notEqual(saved.revision, current.revision)
  assert.equal((await run('update', body)).code, 'stale')
  const after = await vault.get(host.alias)
  assert.equal(after.host, nextIp)
  for (const field of ['vmLink', 'auth', 'port', 'username', 'description', 'tags', 'compression', 'createdAt']) {
    assert.deepEqual(after[field], before[field])
  }
  assert.equal(after.detectedOs, undefined)
  assert.equal(after.probe, undefined)
  assert.ok(!(await readKeys()).includes(nextIp))
  for (const endpoint of [before, after]) {
    assert.equal((await identities(endpoint, { action: 'known' })).known[0].fingerprint, result.fingerprint)
  }
  assert.equal((await run('connect', { revision: saved.revision })).code, 'confirm')
  const connection = await run('connect', { revision: saved.revision, confirm: true })
  assert.equal(connection.value.opened, true)
  assert.deepEqual(state.opened, [nextIp])
  assert.deepEqual(state.scans, Array(4).fill({ host: nextIp, port: host.port }))
})

test('changed IP without a pin, wrong key, conflicting known target and occupied address all block update/connection', async t => {
  const { state, link, run, vault, writeKeys, readKeys } = await fixture(t)
  const current = await link()
  state.address = nextIp
  const blocked = async reason => {
    const report = (await run('check', current)).value
    assert.equal(report.state, reason)
    assert.equal(report.review, undefined)
    assert.equal((await run('connect', { ...current, confirm: true })).value.state, reason)
    assert.equal((await run('update', { ...current, confirm: true, review: 'forged' })).code, 'stale')
    assert.deepEqual(state.opened, [])
    assert.equal((await vault.get(host.alias)).host, host.host)
  }
  await blocked('unknown')
  await writeKeys(pin(host.host, 2))
  await blocked('mismatch')
  const raw = pin(host.host) + pin(nextIp, 2)
  await writeKeys(raw)
  await blocked('mismatch')
  const scans = state.scans.length
  await vault.put({ ...host, alias: 'other', host: nextIp })
  await blocked('conflict')
  assert.equal(state.scans.length, scans)
  assert.equal(await readKeys(), raw)
})

test('revocations and complex trust policies do not enable first trust or migration', async t => {
  const { state, run, link, writeKeys, readKeys } = await fixture(t)
  const current = await link()
  for (const raw of ['@revoked ' + pin(host.host), '@cert-authority * ' + publicKey(1)]) {
    await writeKeys(raw)
    assert.equal((await run('check', current)).code, 'policy')
    assert.equal((await run('connect', { ...current, confirm: true })).code, 'policy')
    assert.equal(await readKeys(), raw)
  }
  assert.deepEqual(state.opened, [])
})

test('a matching algorithm cannot mask a conflicting key of a different pinned type', () => {
  const a = { type: 'ssh-rsa', fingerprint: 'known-rsa' }
  const b = { type: 'ssh-ed25519', fingerprint: 'known-ed25519' }
  const bad = { ...b, fingerprint: 'different' }
  for (const scanned of [[a, bad], [bad], [b, bad], [{ type: 'other', fingerprint: 'other' }]]) {
    assert.equal(compareVmKeys({ known: [a, b], atTarget: [], scanned }, true).identity, 'mismatch')
  }
  assert.equal(compareVmKeys({ known: [a], atTarget: [bad], scanned: [a] }, true).identity, 'mismatch')
  assert.equal(compareVmKeys({ known: [b], atTarget: [], scanned: [b, a] }, true).identity, 'verified')
})

test('review expires and rejects changed source, IP, key set, permission, VM identity or a removed service', async t => {
  const { state, link, run, vault, writeKeys, readKeys } = await fixture(t)
  const current = await link()
  await writeKeys(pin(host.host))
  state.address = nextIp
  for (const [field, value, expected] of [
    ['clock', 120000, 'stale'], ['address', '192.0.2.9', 'stale'], ['source', 'static', 'stale'],
    ['keyNumber', 2, 'stale'], ['writable', false, 'denied'], ['instance', otherKey, 'stale'],
    ['disabled', true, 'missing'], ['offline', true, 'stale'],
  ]) {
    const { review } = (await run('check', current)).value
    const before = state[field]
    state[field] = value
    assert.equal((await run('update', { ...current, review, confirm: true })).code, expected, field)
    state[field] = before
    assert.equal((await vault.get(host.alias)).host, host.host)
    assert.equal(await readKeys(), pin(host.host))
  }
  const { review } = (await run('check', current)).value
  state.onScan = () => { state.address = '192.0.2.10' }
  assert.equal((await run('update', { ...current, review, confirm: true })).code, 'stale')
  assert.equal((await vault.get(host.alias)).host, host.host)
  assert.equal(await readKeys(), pin(host.host))
})

test('competing Vault instances cannot bind the same host to different VMs or reuse a stale selection', async t => {
  const { vault, store, links, linksFor, run } = await fixture(t)
  await vault.put(host)
  const second = linksFor(store())
  const target = (await run('view')).value.candidates[0].target
  const payload = { ...base, action: 'link', target, confirm: true }
  const results = await Promise.all([links.run(payload), second.run({ ...payload, key: otherKey })])
  assert.equal(results.filter(r => r.value?.link).length, 1)
  assert.equal(results.filter(r => r.code === 'stale').length, 1)
  const winner = results.find(r => r.value).value.link
  assert.equal((await store().get(host.alias)).vmLink.key, winner.key)
  const unlink = { ...base, action: 'unlink', key: winner.key, confirm: true, revision: winner.revision }
  const unlinks = await Promise.all([links.run(unlink), second.run(unlink)])
  assert.equal(unlinks.filter(r => r.value?.link === null).length, 1)
  assert.equal(unlinks.filter(r => r.code === 'stale').length, 1)
  assert.equal((await vault.get(host.alias)).vmLink, undefined)
})

test('simultaneous creates, mixed-case alias collisions and legacy importer cannot overwrite the winner', async t => {
  const { vault, post, run } = await fixture(t)
  const first = { ...record, alias: 'lab' }
  const second = { ...record, alias: 'LAB', vm: { ...base, key: otherKey } }
  const responses = await Promise.all([post('vmCreate', first), post('vmCreate', second)])
  assert.equal(responses.filter(r => r.ok).length, 1)
  assert.equal(responses.filter(r => r.error?.code === 'alias').length, 1)
  const [winner] = await vault.list()
  await assert.rejects(vault.put({ ...winner, host: nextIp }, { vmImport: true, expected: winner }))
  assert.equal((await vault.get(winner.alias)).host, host.host)
  const emptyKey = winner.vmLink.key === key ? otherKey : key
  assert.deepEqual((await run('view', { key: emptyKey })).value.candidates, [])
})

test('stale state during handshake invalidates the result and never opens a terminal', async t => {
  const { state, link, run, store, writeKeys } = await fixture(t)
  const current = await link()
  await writeKeys(pin(host.host))
  const entered = deferred(), resume = deferred()
  state.onScan = async () => { entered.resolve(); await resume.promise }
  const open = run('connect', { ...current, confirm: true })
  await entered.promise
  const second = store()
  const previous = await second.get(host.alias)
  await second.put({ ...previous, alias: 'moved' }, { renameFrom: host.alias, expected: previous })
  resume.resolve()
  assert.equal((await open).code, 'stale')
  assert.deepEqual(state.opened, [])
  assert.equal((await second.get('moved')).host, host.host)
})

test('failure to write Vault after a new pin restores known_hosts and does not lose a concurrent edit', async t => {
  const { state, vault, link, run, store, writeKeys, readKeys } = await fixture(t)
  const current = await link()
  await writeKeys(pin(host.host))
  state.address = nextIp
  const { review } = (await run('check', current)).value
  const original = vault.changeVmLink.bind(vault)
  let called = false
  vault.changeVmLink = async (...args) => {
    called = true
    assert.ok((await readKeys()).includes('|1|'))
    await store().put({ ...host, alias: 'other', host: nextIp })
    return original(...args)
  }
  assert.equal((await run('update', { ...current, review, confirm: true })).code, 'stale')
  assert.equal(called, true)
  assert.equal(await readKeys(), pin(host.host))
  assert.equal((await vault.get(host.alias)).host, host.host)
  assert.equal((await vault.get('other')).host, nextIp)
})

test('changed host keys during confirmation invalidate review, pin rollback never replaces a concurrent edit', async t => {
  const { state, vault, link, run, writeKeys, readKeys } = await fixture(t)
  const current = await link()
  await writeKeys(pin(host.host))
  state.address = nextIp
  const first = (await run('check', current)).value
  await writeKeys(pin(host.host, 2))
  assert.equal((await run('update', { ...current, review: first.review, confirm: true })).code, 'stale')
  await writeKeys(pin(host.host))
  const second = (await run('check', current)).value
  vault.changeVmLink = async () => {
    await writeKeys(pin('192.0.2.42', 3))
    throw Error('concurrent edit')
  }
  assert.equal((await run('update', { ...current, review: second.review, confirm: true })).code, 'pin-uncertain')
  assert.equal(await readKeys(), pin('192.0.2.42', 3))
  assert.equal((await vault.get('lab')).host, host.host)
})

test('deadline, explicit abort, HTTP close and plugin disposal stop pending checks without late writes', async t => {
  const { state, run, link, post, links, vault } = await fixture(t)
  const current = await link()
  state.state = 'stopped'
  assert.equal((await run('check', { ...current, wait: true, timeoutMs: 50 })).code, 'timeout')
  const aborted = new AbortController()
  aborted.abort()
  assert.equal((await run('check', current, aborted.signal)).code, 'cancelled')
  state.state = 'running'
  for (const kind of ['client', 'close', 'dispose']) {
    const entered = deferred(), resume = deferred()
    const outer = new AbortController(), res = new EventEmitter()
    state.onScan = async signal => { entered.resolve(signal); await resume.promise }
    const pending = kind === 'close'
      ? post('vmLinks', { action: 'check', ...base, ...current, wait: true }, { res })
      : run('check', { ...current, wait: true }, outer.signal)
    const signal = await entered.promise
    if (kind === 'client') outer.abort()
    else if (kind === 'close') { res.destroyed = true; res.emit('close') }
    else links.clear()
    const response = await pending
    assert.equal(signal.aborted, true)
    if (kind === 'close') assert.equal(response.status, undefined)
    else assert.equal(response.code, 'cancelled')
    resume.resolve()
    await tick()
  }
  assert.equal(vmRevision(await vault.get('lab')), current.revision)
  assert.deepEqual(state.opened, [])
})

test('vault lock and disabled terminal reject work without probing or disclosing records', async t => {
  const { vault, state, link, run } = await fixture(t, {
    terminal: false, vault: { keyProtection: 'passphrase', masterPassword: 'fixture-password' },
  })
  const current = await link()
  assert.equal((await run('view')).value.terminal, false)
  assert.equal((await run('connect', { ...current, confirm: true })).code, 'terminal')
  await vault.lock()
  for (const [action, params] of [['list', { keys: [key] }], ['view'], ['check', current]]) {
    assert.equal((await run(action, params)).code, 'locked')
  }
  assert.deepEqual(state.scans, [])
  await vault.unlock('fixture-password')
  assert.equal((await run('view')).value.link.revision, current.revision)
})

test('jump host routes and pending rotation never enable a direct move', async t => {
  const { state, vault, run, link, writeKeys } = await fixture(t)
  await vault.put({ ...host, alias: 'via', host: '192.0.2.25' })
  const current = await link({ ...host, jump: 'via' })
  assert.equal((await run('check', current)).code, 'direct')
  assert.equal(state.scans.length, 0)
  await vault.patch(host.alias, { jump: '', pendingRotation: { fingerprint: 'test' } })
  const { revision } = (await run('view')).value.link
  state.address = nextIp
  await writeKeys(pin(host.host))
  assert.equal((await run('check', { revision })).value.review, undefined)
})
