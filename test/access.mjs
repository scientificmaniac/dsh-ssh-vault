import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Vault } from '../lib/vault.js'
import { Audit } from '../lib/operations.js'
import { allow, allowFiles, policy, securityView } from '../lib/access.js'
import { sessionPolicy } from '../lib/session-policy.js'

function sessionFixture() {
  let before, guard
  const ctx = {
    get: name => name === 'permissionPresets' ? { current: session => session.mode } : undefined,
    on(name, fn) { assert.equal(name, 'tools/pre-execute'); before = fn },
    tools: { guard(fn) { guard = fn } },
  }
  const register = sessionPolicy(ctx)
  const call = (name, action, mode = 'workspace-write') => ({
    name, definition: register({ name }), arguments: { action, password: 'private', command: 'private' },
    agent: { session: { mode } },
  })
  return { call, guard, decide: (exec, result = { kind: 'allow' }) => before(exec, async () => result) }
}

test('DSH presets distinguish fixed reads from commands, transfers, writes and vault mutations', async () => {
  const { call, decide, guard } = sessionFixture()
  for (const [name, action] of [
    ['ssh_run'], ['ssh_hosts', 'trust'], ['ssh_hosts', 'update'], ['ssh_tunnel', 'resume'],
    ['ssh_transfer'], ['ssh_workspace', 'create'], ['ssh_workspace', 'write'],
    ['ftp', 'download'], ['ftp', 'delete'], ['ftp_sites', 'remove'],
  ]) {
    const exec = call(name, action)
    const gate = await decide(exec)
    assert.equal(gate.kind, 'ask')
    assert.doesNotMatch(gate.reason, /private/)
    assert.equal(guard(exec), undefined)
    exec.agent.session.mode = 'read-only'
    assert.ok(guard(exec), 'downgrade during approval must deny')
    assert.equal((await decide(exec)).kind, 'deny')
    for (const mode of ['auto', 'danger-full-access']) {
      assert.equal((await decide(call(name, action, mode))).kind, 'allow')
    }
  }
  for (const [name, action] of [
    ['ssh_hosts', 'list'], ['ssh_workspace', 'folders'], ['ssh_workspace', 'read'], ['ssh_probe'],
    ['ftp', 'stat'], ['ftp_sites', 'show'], ['ssh_tunnel', 'list'],
  ]) {
    assert.equal((await decide(call(name, action, 'read-only'))).kind, 'allow')
  }
})

test('session policy preserves host decisions and handles derived entries without matching unrelated definitions', async () => {
  const { call, decide, guard } = sessionFixture()
  const nested = call('ssh_run')
  nested.parent = { token: Symbol() }
  nested.definition = { origin: nested.definition }
  assert.ok(guard(nested))
  for (const prior of [{ kind: 'cancel' }, { kind: 'deny', reason: 'host' }, { kind: 'ask', reason: 'host' }]) {
    assert.equal(await decide(nested, prior), prior)
  }
  assert.equal((await decide(nested)).kind, 'ask')
  const shadow = { ...nested, definition: { name: 'ssh_run' } }
  assert.equal((await decide(shadow)).kind, 'allow')
  assert.equal(guard(shadow), undefined)
  const auto = call('ssh_run', undefined, 'auto')
  assert.equal((await decide(auto, { kind: 'deny', reason: 'review' })).kind, 'deny')
})

test('connection restrictions survive renaming, edits and reopening. Audit searches rotated denials', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vault-permissions-'))
  const options = { dir, keyProtection: 'file' }
  const vault = new Vault(options)
  t.after(async () => { vault.dispose(); await rm(dir, { recursive: true, force: true }) })
  const original = await vault.put({ alias: 'dev', host: 'localhost', username: 'tester' })
  const access = policy('host', { denied: ['write', 'terminal', 'agent'], expires: '2027-01-01' })
  const saved = await vault.put(original, { expected: original, access })
  await vault.put({ ...saved, access: {}, alias: 'qa' }, { renameFrom: 'dev' })
  const reopened = new Vault(options)
  const row = await reopened.get('qa')
  reopened.dispose()
  assert.equal(securityView(row, Date.parse('2026-12-30')).due, 2)
  assert.throws(() => policy('host', { ...access, expires: '2026-02-29' }))
  assert.throws(() => allow(row, 'terminal'))
  assert.throws(() => allowFiles(row, 'list', true))
  allowFiles(row, 'list')
  const audit = new Audit(dir, true, 1)
  await assert.rejects(audit.track('remote-files', 'qa', 'saveText', 'settings', () => allowFiles(row, 'saveText')), /permission/)
  await audit.track('settings', 'dev', 'save', 'settings', async () => ({ exitCode: 0 }))
  assert.equal((await audit.search({ query: 'SAVETEXT', status: 'denied', alias: 'qa' })).total, 1)
  assert.equal((await audit.search({ alias: 'dev', status: 'denied' })).total, 0)
})
