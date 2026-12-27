// Offline only. All filesystem operations use disposable directories.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registerSshJob } from '../lib/background.js'
import { createSync } from '../lib/rsync.js'
import { createSyncDispatcher } from '../lib/sync-group.js'
import { captureText, installMerged, mergeText, resolveText } from '../lib/text-merge.js'
import { planChanges } from '../lib/two-way.js'
import { Vault } from '../lib/vault.js'
import { enqueueLocked, withVaultLock } from '../lib/vault-lock.js'

const hash = (value) => createHash('sha256').update(value).digest('hex')
const record = { alias: 'lab', host: 'lab.example.org', port: 22, username: 'alice', auth: { type: 'agent' } }
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sync-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('UTF-8, BOM, CRLF and missing final newline survive disjoint edits', () => {
  assert.equal(mergeText('\ufeff甲\r\n乙\r\n丙', '\ufeff一\r\n乙\r\n丙', '\ufeff甲\r\n乙\r\n三'), '\ufeff一\r\n乙\r\n三')
  assert.equal(mergeText('a\nb\nc\n', 'b\nc\n', 'a\nb\nd\n'), 'b\nd\n')
  assert.equal(mergeText('a\nb\n', 'a\nb\nc\n', 'a\nb\nc\n'), 'a\nb\nc\n')
})

test('ambiguous matches in either version and overlapping edits stay manual', () => {
  const base = 'A\nB\nC\n'
  const duplicate = 'X\nB\nY\nB\nZ\n'
  assert.equal(mergeText(base, duplicate, 'A\nD\nC\n'), undefined)
  assert.equal(mergeText(base, 'A\nD\nC\n', duplicate), undefined)
  assert.equal(mergeText('a\na\nb\n', 'a\nb\n', 'a\na\nc\n'), undefined)
  assert.equal(mergeText(base, 'A\nC\n', 'A\nD\nC\n'), undefined)
  assert.equal(mergeText(base, 'A\nx\nB\nC\n', 'A\ny\nB\nC\n'), undefined)
})

test('a repeated line with two optimal side positions is rejected even when the edits look stable', () => {
  const base = 'A\nB\n'
  // The old forward/reverse greedy tie-break accepted both sides of each case.
  for (const side of ['C\nA\nA\n', 'D\nA\nA\n', 'B\nB\nC\n', 'B\nB\nD\n']) {
    assert.equal(mergeText(base, side, base), undefined, side)
    assert.equal(mergeText(base, base, side), undefined, side)
  }
  // Repetition alone is not ambiguity: this edit has exactly one optimal alignment.
  assert.equal(mergeText('A\nB\nA\n', 'B\nA\nX\n', 'A\nB\nA\n'), 'B\nA\nX\n')
})

test('64 KiB and 2000 lines are inclusive, including the merged result', () => {
  const exact = 'x'.repeat(65536)
  assert.equal(mergeText('a', exact, 'a'), exact)
  assert.equal(mergeText('a', exact + 'x', 'a'), undefined)
  assert.equal(mergeText('a\nb', 'x'.repeat(40000) + '\nb', 'a\n' + 'y'.repeat(40000)), undefined)
  const lines = 'a\n'.repeat(2000)
  assert.equal(mergeText('', lines, ''), lines)
  assert.equal(mergeText('', lines + 'a', ''), undefined)
  for (const text of ['a\0b', '\ufffd', 'a\rb']) assert.equal(mergeText('', text, ''), undefined)
})

test('deletion versus edit needs an explicit choice and skip retains the old digest', () => {
  const plan = (args) => planChanges(new Map(), new Map([['a', 'new']]), [['a', 'old', 'prior']], args)
  assert.equal(plan({ conflict: 'prefer_remote' }).actions[0].action, 'conflict')
  assert.deepEqual(plan({ conflict: 'skip' }).files, [['a', 'old']])
  assert.equal(plan({ resolutions: [{ path: 'a', keep: 'archive' }] }).actions[0].action, 'archive-remote')
  assert.throws(() => plan({ resolutions: [{ path: 'other', keep: 'skip' }] }), /No current conflict/)
})

test('invalid ancestors and non-UTF-8 local data never trigger remote content reads', async (t) => {
  const local = await scratch(t)
  const raw = Buffer.from([0xc3, 0x28])
  await writeFile(join(local, 'a'), raw)
  for (const checksum of ['wrong', hash('base')]) {
    const actions = [{ name: 'a', action: 'conflict', reason: '' }]
    const merged = await resolveText({ local, actions, previous: [['a', checksum, 'base']], files: [],
      left: new Map([['a', hash(raw)]]), right: new Map([['a', hash('remote')]]),
      ssh: () => assert.fail('unexpected remote read') })
    assert.equal(merged.size, 0)
    assert.match(actions[0].reason, checksum === 'wrong' ? /invalid text baseline/ : /unsupported text/)
  }
})

test('an ineligible ancestor is rejected before any local or remote content read even with a matching digest', async (t) => {
  const local = await scratch(t)
  for (const base of ['a\0b', '\ufffd\n', 'x'.repeat(65537)]) {
    const actions = [{ name: 'a', action: 'conflict', reason: '' }]
    const merged = await resolveText({ local, actions, previous: [['a', hash(base), base]], files: [],
      left: new Map([['a', hash('mine')]]), right: new Map([['a', hash('remote')]]),
      ssh: () => assert.fail('unexpected remote read') })
    assert.equal(merged.size, 0)
    assert.match(actions[0].reason, /invalid text baseline/)
    assert.equal(actions[0].action, 'conflict')
  }
})

test('merged file replaces only verified input and keeps a backup', async (t) => {
  const local = await scratch(t)
  const base = 'a\nb\n', mine = 'x\nb\n', theirs = 'a\ny\n'
  const left = new Map([['a', hash(mine)]])
  await writeFile(join(local, 'a'), mine)
  const files = [], actions = [{ name: 'a', action: 'conflict', reason: '' }]
  const merged = await resolveText({ local, actions, files, previous: [['a', hash(base), base]],
    left, right: new Map([['a', hash(theirs)]]), root: '/work', ssh: async () => theirs })
  assert.equal(actions[0].action, 'merge')
  await installMerged(local, 'backup', merged, left)
  assert.equal(await readFile(join(local, 'a'), 'utf8'), 'x\ny\n')
  assert.equal(await readFile(join(local, 'backup', 'replaced', 'a'), 'utf8'), mine)
  await assert.rejects(installMerged(local, 'stale', merged, left), /changed/)
  await captureText(files, [], actions, local)
  assert.deepEqual(files, [['a', hash('x\ny\n'), 'x\ny\n']])
})

test('skipped files retain the previous text within the 1 MiB JSON budget', async () => {
  const text = 'x'.repeat(65536)
  const previous = Array.from({ length: 16 }, (_, i) => [String(i), hash(text), text])
  const files = previous.map((row) => row.slice(0, 2))
  await captureText(files, previous, files.map(([name]) => ({ name, action: 'skip' })))
  assert.equal(files.filter((row) => row[2] === text).length, 15)
})

test('cancellation and timeout take precedence over a late zero exit', async () => {
  for (const [result, cancel, expected] of [[{}, true, 'killed'], [{ aborted: true }, false, 'killed'], [{ timedOut: true }, false, 'failed']]) {
    const hooks = registerSshJob({ start: (job) => job.run({}) }, { record }, {
      runner: async () => ({ exitCode: 0, ...result }),
    })
    if (cancel) hooks.cancel()
    assert.equal((await hooks.done).status, expected)
  }
})

test('queued cancellation completes promptly without letting the next task overtake the owner', async () => {
  let release
  const busy = new Promise((resolve) => { release = resolve })
  const calls = []
  const controller = new AbortController()
  const waiting = enqueueLocked(busy, () => calls.push('cancelled'), controller.signal)
  const next = enqueueLocked(waiting.tail, () => calls.push('next'))
  controller.abort()
  await assert.rejects(waiting.result, { name: 'AbortError' })
  assert.deepEqual(calls, [])
  release()
  await next.result
  assert.deepEqual(calls, ['next'])
})

test('active cancellation waits for task cleanup before releasing the queue', async () => {
  const controller = new AbortController()
  let finish
  const cleanup = new Promise((resolve) => { finish = resolve })
  const running = enqueueLocked(Promise.resolve(), () => {
    controller.abort()
    return cleanup
  }, controller.signal)
  await Promise.resolve()
  assert.ok(controller.signal.aborted)
  finish('cleaned')
  assert.equal(await running.result, 'cleaned')
})

test('an aborted waiter never starts behind a failing owner and an already aborted signal is inert', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const calls = []
  const first = enqueueLocked(Promise.resolve(), async () => {
    calls.push('first')
    await gate
    throw new Error('owner failed')
  })
  await Promise.resolve()
  const controller = new AbortController()
  const waiting = enqueueLocked(first.tail, () => calls.push('never'), controller.signal)
  const next = enqueueLocked(waiting.tail, () => { calls.push('next'); return 'ok' })
  controller.abort()
  await assert.rejects(waiting.result, { name: 'AbortError' })
  assert.deepEqual(calls, ['first'])
  release()
  await assert.rejects(first.result, /owner failed/)
  assert.equal(await next.result, 'ok')
  assert.deepEqual(calls, ['first', 'next'])
  const early = new AbortController()
  early.abort('stopped before enqueue')
  const skipped = enqueueLocked(Promise.resolve(), () => assert.fail('unexpected start'), early.signal)
  await assert.rejects(skipped.result, (error) => error === 'stopped before enqueue')
  await skipped.tail
})

test('cancelling a lock waiter leaves the current owner intact', async (t) => {
  const dir = await scratch(t)
  const controller = new AbortController()
  await withVaultLock(dir, async () => {
    const waiter = withVaultLock(dir, () => assert.fail('ran after cancellation'), 1000, controller.signal)
    setTimeout(() => controller.abort(), 20)
    await assert.rejects(waiter, { name: 'AbortError' })
    assert.deepEqual(await readdir(dir), ['vault.lock'])
  })
  assert.deepEqual(await readdir(dir), [])
})

test('batch preflight accounts for all hosts before writes and cancellation keeps the baseline', async (t) => {
  const vault = new Vault({ dir: await scratch(t), keyProtection: 'file' })
  const host = await vault.put(record)
  const files = [['a', hash('a')]]
  const growth = new Map()
  const preview = { files, previous: [], historyGrowth: growth, checkOnly: true }
  await vault.syncBase(host, 'one', preview)
  assert.ok(growth.get('one') > 0)
  growth.set('other', 16 * 1024 * 1024 - growth.get('one') - 2)
  await assert.rejects(vault.syncBase(host, 'two', preview), /16 MiB/)
  await assert.rejects(vault.syncBase(host, 'one', { files, previous: [] }, AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(await vault.syncBase(host, 'one'), [])
  await vault.syncBase(host, 'one', { files, previous: [] })
  assert.deepEqual(await vault.syncBase(host, 'one'), files)
})

test('batch preview reservations accumulate, block overflow without persisting, and remain until each owner commits', async (t) => {
  const vault = new Vault({ dir: await scratch(t), keyProtection: 'file' })
  const host = await vault.put(record)
  const rows = (id) => [[id + '.bin', 'a'.repeat(6_000_000)]]
  const [alpha, beta, gamma] = ['alpha', 'beta', 'gamma'].map(rows)
  const growth = new Map()
  const check = (id, files) => vault.syncBase(host, id, { previous: [], files, checkOnly: true, historyGrowth: growth })
  await check('alpha', alpha)
  await check('beta', beta)
  assert.ok(growth.get('alpha') > 6_000_000)
  assert.ok(growth.get('beta') > 6_000_000)
  assert.deepEqual([...growth.keys()], ['alpha', 'beta'])
  await assert.rejects(check('gamma', gamma), /16 MiB/)
  for (const id of ['alpha', 'beta', 'gamma']) assert.deepEqual(await vault.syncBase(host, id), [])
  // A fresh batch rechecks both pairs before applying them with that same reservation map.
  const reservations = new Map()
  await vault.syncBase(host, 'alpha', { previous: [], files: alpha, checkOnly: true, historyGrowth: reservations })
  await vault.syncBase(host, 'beta', { previous: [], files: beta, checkOnly: true, historyGrowth: reservations })
  assert.deepEqual([...reservations.keys()], ['alpha', 'beta'])
  await vault.syncBase(host, 'alpha', { previous: [], files: alpha, historyGrowth: reservations })
  assert.deepEqual([...reservations.keys()], ['beta'])
  assert.deepEqual((await vault.syncBase(host, 'alpha')).map(([name]) => name), ['alpha.bin'])
  assert.deepEqual(await vault.syncBase(host, 'beta'), [])
  await vault.syncBase(host, 'beta', { previous: [], files: beta, historyGrowth: reservations })
  assert.equal(reservations.size, 0)
  assert.deepEqual((await vault.syncBase(host, 'beta')).map(([name]) => name), ['beta.bin'])
})

test('aborted merge installation leaves the original and staging area intact', async (t) => {
  const local = await scratch(t)
  const mine = 'x\nb\n'
  await writeFile(join(local, 'a'), mine)
  const merged = new Map([['a', 'x\ny\n']])
  const left = new Map([['a', hash(mine)]])
  await assert.rejects(installMerged(local, 'pre-aborted', merged, left, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(await readFile(join(local, 'a'), 'utf8'), mine)
  assert.deepEqual(await readdir(local), ['a'])
  const controller = new AbortController()
  const installing = installMerged(local, 'during-copy', merged, left, controller.signal)
  controller.abort()
  await assert.rejects(installing, { name: 'AbortError' })
  assert.equal(await readFile(join(local, 'a'), 'utf8'), mine)
  const leftovers = await readdir(join(local, 'during-copy'), { recursive: true })
  assert.ok(!leftovers.some((name) => name.endsWith('merge.tmp')), leftovers.join(','))
})

async function batchFixture(t) {
  const cwd = await scratch(t)
  const hosts = ['alpha', 'beta']
  const records = hosts.map((alias) => ({ ...record, alias, host: alias + '.example.org' }))
  for (const alias of hosts) await mkdir(join(cwd, alias))
  const calls = []
  const state = {}
  const dispatch = createSyncDispatcher({
    vault: { list: async () => records, ensureDir: async () => cwd },
    transferOne: async ({ host, resolutions }, { syncBatch: { phase, plans, historyGrowth } }) => {
      calls.push([phase, host])
      assert.ok(resolutions.every((choice) => choice.host === host))
      if (phase === 'preview' && host !== state.conflict) plans.set(host, {})
      if (phase === 'preflight') historyGrowth.set(host, 10)
      if (phase === 'apply') assert.equal(historyGrowth.size, hosts.length)
      return { ok: !(phase === 'preflight' && host === state.changed), text: host }
    },
  })
  const args = { method: 'rsync', direction: 'bidirectional', hosts, local: '{host}', remote: '/srv/test',
    recursive: true, dry_run: true, concurrency: 1, resolutions: [{ host: 'alpha', path: 'a', keep: 'local' }] }
  const run = (overrides = {}, id = 'owner') => dispatch({ ...args, ...overrides }, { agent: { id, session: { header: { cwd } } } })
  const approve = async () => {
    const code = (await run()).match(/confirm_sync="([^"]+)"/)?.[1]
    assert.ok(code)
    return { dry_run: false, confirm_sync: code }
  }
  return { run, approve, calls, state }
}

test('one unresolved host blocks approval, one changed host blocks the entire apply', async (t) => {
  const { run, approve, calls, state } = await batchFixture(t)
  state.conflict = 'beta'
  assert.doesNotMatch(await run(), /confirm_sync=/)
  state.conflict = undefined
  const apply = await approve()
  state.changed = 'beta'
  assert.match(await run(apply), /Batch blocked/)
  assert.ok(!calls.some(([phase]) => phase === 'apply'))
  await assert.rejects(run(apply), /Expired batch approval/)
})

test('approval binds owner and selection and all preflights finish before apply', async (t) => {
  const { run, approve, calls } = await batchFixture(t)
  const apply = await approve()
  await assert.rejects(run(apply, 'another'), /changed host selection/)
  await assert.rejects(run({ ...apply, hosts: ['alpha'] }), /changed host selection/)
  assert.match(await run(apply), /2\/2 succeeded/)
  assert.deepEqual(calls.map(([phase]) => phase), ['preview', 'preview', 'preflight', 'preflight', 'apply', 'apply'])
  await assert.rejects(run(apply), /Expired batch approval/)
})

const rejection = { exitCode: 12, stdout: '', stderr: 'rsync: on remote machine: --mkpath: unknown option\n' }
async function upload(local, { mode, preview = false, failure = rejection, manualAuth = false } = {}) {
  const calls = []
  const sync = createSync({ rsyncPathStyle: 'msys', rsyncMkpath: mode }, undefined, async (_, argv) => {
    calls.push(argv)
    if (calls.length === 1 && argv.includes('--mkpath')) return { ...failure }
    return { exitCode: 0, stdout: '', stderr: '' }
  })
  const result = await sync({ record, local, manualAuth, sshExecutable: 'ssh',
    args: { method: 'rsync', direction: 'upload', recursive: true, remote: '/srv/my app/files', dry_run: preview } })
  return { calls, result }
}

test('rsyncMkpath auto retries once, true stays strict, false skips the unsupported flag', async (t) => {
  const dir = await scratch(t)
  for (const [mode, flags] of [[undefined, [true, false]], [true, [true]], [false, [false]]]) {
    const { calls, result } = await upload(dir, { mode })
    assert.deepEqual(calls.map((argv) => argv.includes('--mkpath')), flags)
    assert.equal(result.exitCode, mode === true ? 12 : 0)
    if (mode !== true) assert.ok(calls.at(-1).includes("--rsync-path=mkdir -p '/srv/my app' && exec rsync"))
  }
  const { calls } = await upload(dir, { preview: true })
  assert.equal(calls.length, 2)
  assert.ok(calls.every((argv) => argv.includes('--dry-run') && !argv.some((arg) => arg.includes('mkdir'))))
})

test('no fallback after partial output, cancellation, signal, timeout, unrelated errors or interactive auth', async (t) => {
  const dir = await scratch(t)
  for (const override of [{ stdout: 'sent data' }, { stdoutTruncated: true }, { stderrTruncated: true },
    { timedOut: true }, { aborted: true }, { signal: 'SIGTERM' }, { stderr: 'protocol error' }, { exitCode: 23 }]) {
    const { calls } = await upload(dir, { failure: { ...rejection, ...override } })
    assert.equal(calls.length, 1, JSON.stringify(override))
  }
  assert.equal((await upload(dir, { manualAuth: true })).calls.length, 1)
})
