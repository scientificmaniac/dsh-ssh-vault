import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Vault } from '../lib/vault.js'
import { Audit } from '../lib/operations.js'
import { allow, allowFiles, policy, securityView } from '../lib/access.js'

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
