import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { apply } from '../index.js'
import { Vault } from '../lib/vault.js'
import { buildSshArgs, buildScpArgs, ensureAskpass, runProcess } from '../lib/ssh.js'
import { buildSftpBatchLines } from '../lib/ftp.js'
import { buildTunnelArgs, checkForwards, parseSshdForwarding } from '../lib/tunnel.js'
import { createIdentityManager, deployScript, generateKey } from '../lib/identity.js'
import { hardenFilePermissions, resetFilePermissions } from '../lib/vault-api.js'
import { Audit, LiveOutput, runBatch } from '../lib/operations.js'
import { copyWithRetry, validateTransfer } from '../lib/transfer.js'
import { openTerminal, terminalArgs } from '../lib/terminal.js'

const record = { alias: 'db', host: 'example.invalid', port: 2200, username: 'nobody', shell: 'bash', auth: { type: 'agent' } }
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-features-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}
function harness(t, vaultDir, options = {}) {
  const tools = new Map()
  let api
  const ctx = {
    tools: { register(spec) { tools.set(spec.name, spec) } },
    effect(fn) { const cleanup = fn(); if (cleanup) t.after(cleanup) },
    inject([service], setup) {
      if (service === 'webServer') setup({ ...ctx, webServer: { register(route) { api = route.handler } } })
    },
    get() {},
  }
  apply(ctx, { vaultDir, keyProtection: 'file', vmControl: false, ...options })
  return {
    async post(action, body = {}) {
      let result
      await api({ method: 'POST', url: '/ssh-vault/' + action, headers: {},
        async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) } },
      { writeHead() {}, end(content) { result = JSON.parse(content) } })
      return result
    },
    tool: (name, args) => tools.get(name).execute(args, {}),
  }
}

test('explicit agent clears password, private key and credential references, with matching UI and tool filters', async (t) => {
  const { post, tool } = harness(t, await scratch(t))
  const hosts = (args) => tool('ssh_hosts', args)
  await hosts({ action: 'add', ...record, credentialRef: 'vault-ref', tags: ['east'], description: 'Compute' })
  await hosts({ action: 'update', alias: record.alias, authType: 'agent' })
  assert.match(await hosts({ action: 'show', alias: 'db' }), /auth: agent/)
  assert.doesNotMatch(await hosts({ action: 'show', alias: 'db' }), /vault-ref/)
  assert.match(await hosts({ action: 'list', tag: 'east', query: 'COMPUTE' }), /db/)
  assert.doesNotMatch(await hosts({ action: 'list', tag: 'west' }), /db/)
  await assert.rejects(hosts({ action: 'update', alias: 'db', authType: 'agent', password: 'conflict' }), /Conflicting/)
  await assert.rejects(hosts({ action: 'update', alias: 'db', connectTimeoutSec: -1 }), /connectTimeoutSec/)
  assert.ok((await post('save', { ...record, authType: 'key', privateKeyPath: 'C:\\key', passphrase: 'phrase' })).ok)
  assert.ok((await post('save', { ...record, authType: 'agent' })).ok)
  const view = (await post('list')).value.hosts[0]
  assert.equal(view.authType, 'agent')
  assert.equal(view.privateKeyPath, '')
  assert.equal(view.hasPassword, false)
  assert.equal((await post('terminal', { alias: 'db', confirm: true })).ok, false)
  assert.ok((await post('saveSite', { ...record, authType: 'agent', protocol: 'sftp' })).ok)
  assert.equal((await post('list')).value.sites[0].authType, 'agent')
  await assert.rejects(tool('ssh_run', { host: 'db', tag: 'east', command: 'true' }), /exactly one/)
  await assert.rejects(tool('ssh_run', { hosts: ['db'], run_in_background: true, command: 'true' }), /foreground/)
})

test('jump references survive rename and reject missing hosts, deletion and cycles', async (t) => {
  const vault = new Vault({ dir: await scratch(t), keyProtection: 'file' })
  await assert.rejects(vault.put({ ...record, jump: 'ghost' }), /Unknown jump/)
  await vault.put({ ...record, alias: 'gw' })
  await vault.put({ ...record, jump: 'gw' })
  await assert.rejects(vault.put({ ...record, alias: 'gw', jump: 'db' }), /cycle/)
  await assert.rejects(vault.remove('gw'), /jump host/)
  await vault.put({ ...record, alias: 'edge' }, { renameFrom: 'gw' })
  assert.equal((await vault.get('db')).jump, 'edge')
  assert.equal(await vault.get('gw'), undefined)
  await vault.saveTunnel({ alias: 'db', forwards: ['D:1080'] }, 'id1')
  const reopened = new Vault({ dir: vault.dir, keyProtection: 'file' })
  assert.deepEqual(await reopened.listTunnels(), [{ id: 'id1', alias: 'db', forwards: ['D:1080'] }])
  await reopened.saveTunnel(null, 'id1')
  assert.deepEqual(await reopened.listTunnels(), [])
})

test('SSH, SCP, PTY and tunnel apply strict host policy and per-host parameters identically', async () => {
  const spec = { record: { ...record, hostKeyPolicy: 'strict', compression: true, serverAliveInterval: 9,
    serverAliveCountMax: 7, connectTimeoutSec: 26 }, knownHostsPath: 'C:\\My Vault\\known_hosts' }
  for (const args of [buildSshArgs(spec), buildScpArgs(spec), terminalArgs(spec), buildTunnelArgs({ ...spec, forwards: ['D:1080'] })]) {
    for (const flag of ['StrictHostKeyChecking=yes', 'Compression=yes', 'ConnectTimeout=26', 'BatchMode=yes',
      'ServerAliveInterval=9', 'ServerAliveCountMax=7', 'UserKnownHostsFile="C:\\My Vault\\known_hosts"']) assert.ok(args.includes(flag), flag)
  }
  assert.equal(terminalArgs(spec)[0], '-tt')
  await openTerminal({ ...spec, secret: 'hidden' }, async (exe, args, { env }) => {
    assert.ok(!args.join(' ').includes('hidden'))
    assert.ok(!args.join(' ').includes(record.host))
    assert.ok(env.DSH_TERMINAL_ARGS.includes(record.host))
    assert.ok(!env.DSH_TERMINAL_ARGS.includes('hidden'))
    return { exitCode: 0, stdout: '456' }
  })
})

test('mixed forwarding directions reject conflicting listeners and forced wildcard binds', () => {
  const forwards = ['D:1080', 'R:8080:127.0.0.1:80', 'L:8080:localhost:8080']
  const args = buildTunnelArgs({ record, forwards })
  assert.equal(args[args.indexOf('-D') + 1], '127.0.0.1:1080')
  assert.equal(args[args.indexOf('-R') + 1], '127.0.0.1:8080:127.0.0.1:80')
  assert.equal(args[args.indexOf('-L') + 1], '127.0.0.1:8080:localhost:8080')
  assert.throws(() => checkForwards(['D:1080', '1080:host:22']), /Duplicate/)
  assert.throws(() => checkForwards(['D:0.0.0.0:1080']), /loopback/)
  assert.throws(() => checkForwards(forwards, { allowTcpForwarding: 'remote' }), /blocks -D/)
  assert.throws(() => checkForwards(forwards, { allowTcpForwarding: 'local' }), /blocks -R/)
  assert.throws(() => checkForwards([forwards[1]], parseSshdForwarding('##gatewayports##yes')), /wildcard/)
  assert.throws(() => checkForwards(['R:0.0.0.0:8080:a:80'], parseSshdForwarding('gatewayports no')), /loopback/)
  assert.deepEqual(checkForwards([forwards[1]], { allowTcpForwarding: 'remote', gatewayPorts: 'no' }), [])
})

test('bounded live previews are isolated and discarded after completion or failure', async () => {
  const live = new LiveOutput()
  await live.run('a', async (push) => {
    push('x'.repeat(20000))
    assert.equal(live.read({ callId: 'a' }).text.length, 16384)
    assert.equal(live.read({ callId: 'a', version: 1 }).text, undefined)
    assert.deepEqual(live.read({ callId: 'b' }), { active: false })
  })
  await assert.rejects(live.run('b', async () => { throw new Error('failed') }))
  for (const callId of ['a', 'b']) assert.equal(live.read({ callId }).active, false)
})

test('bounded batch runs once per alias and preserves order and partial failures', async () => {
  let count = 0
  let max = 0
  const text = await runBatch(['slow', 'missing', 'other', 'slow'], 2, undefined, async (alias) => {
    max = Math.max(++count, max)
    await delay(alias === 'slow' ? 50 : 10)
    count--
    if (alias === 'missing') throw new Error('no such alias')
    return { ok: true, text: alias }
  })
  assert.equal(max, 2)
  assert.match(text, /2\/3 succeeded.*slow.*missing.*no such alias.*other.*exit code: 1/s)
  await assert.rejects(runBatch(['a'], 100), /concurrency/)
  await assert.rejects(runBatch(['a'], 1, AbortSignal.abort()), { name: 'AbortError' })
})

test('audit keeps only metadata and rotates', async (t) => {
  const dir = await scratch(t)
  const audit = new Audit(dir, true, 1)
  const run = () => ({ stdout: 'never store this', exitCode: 0 })
  await audit.track('ssh_run', 'first', 'run', 'user', run)
  await audit.track('ssh_run', 'second', 'run', 'user', run)
  assert.match(await readFile(audit.file + '.1', 'utf8'), /first/)
  assert.doesNotMatch(await audit.recent(), /first|never store/)
  assert.match(await audit.recent(), /second/)
})

test('SFTP resume and mkdir commands, rate validation and selective retries', async () => {
  const spec = { remotePath: '/a/b/file', localPath: 'file', resume: true }
  assert.deepEqual(buildSftpBatchLines({ ...spec, operation: 'upload', createDirs: true }),
    ['-mkdir "/a"', '-mkdir "/a/b"', 'reput "file" "/a/b/file"'])
  assert.deepEqual(buildSftpBatchLines({ ...spec, operation: 'download' }), ['reget "/a/b/file" "file"'])
  assert.throws(() => buildSftpBatchLines({ ...spec, remotePath: '/a\nb' }), /Invalid/)
  assert.throws(() => validateTransfer({ verify: true, recursive: true }), /single/)
  assert.throws(() => validateTransfer({ resume: true, sudo: true }), /sudo/)
  assert.throws(() => validateTransfer({ limit_kbps: 0 }), /Invalid/)
  let count = 0
  await copyWithRetry({ retries: 1 }, () => (++count === 1 ? { exitCode: 1, stderr: 'Connection reset' } : { exitCode: 0 }))
  assert.equal(count, 2)
  await copyWithRetry({ retries: 3 }, () => { count++; return { exitCode: 1, stderr: 'Permission denied. Connection closed' } })
  assert.equal(count, 3)
})

test('master password unlock, idle lock, backup authenticity and atomic restore', async (t) => {
  const dir = await scratch(t)
  const { post } = harness(t, dir, { keyProtection: 'passphrase', idleLockMs: 600 })
  assert.equal((await post('list')).value.locked, true)
  const password = 'temporary master'
  assert.ok((await post('unlock', { password })).ok)
  assert.ok((await post('save', { ...record, password: 'login123' })).ok)
  assert.ok((await post('saveSite', { ...record, protocol: 'ftp', password: 'ftp123' })).ok)
  assert.ok((await post('lock')).ok)
  assert.equal((await post('unlock', { password: 'wrong' })).ok, false)
  assert.equal((await post('list')).value.locked, true)
  assert.ok((await post('unlock', { password })).ok)
  const backupPassword = 'different backup password'
  const backup = (await post('backup', { password: backupPassword })).value
  assert.doesNotMatch(JSON.stringify(backup), /login123|ftp123|example.invalid/)
  const dest = harness(t, await scratch(t))
  const restore = (data) => dest.post('restore', { backup: data, password: backupPassword, confirm: true })
  assert.equal((await restore({ ...backup, tag: '' })).ok, false)
  assert.equal((await restore({ ...backup, data: 'AA==' })).ok, false)
  assert.equal((await dest.post('list')).value.hosts.length, 0)
  assert.deepEqual((await restore(backup)).value, { hosts: 1, sites: 1 })
  assert.equal((await restore(backup)).ok, false)
  assert.equal((await dest.post('list')).value.hosts[0].hasPassword, true)
  await delay(700)
  assert.equal((await post('lockState')).value.locked, true)
})

test('encrypted key generation, SHA256 pinning, hashed non-default port lookup by OpenSSH and safe removal', async (t) => {
  const dir = await scratch(t)
  const askpass = await ensureAskpass(dir)
  const key = await generateKey(dir, 'ed25519', 'test-only-phrase', askpass, hardenFilePermissions)
  const file = join(dir, 'known_hosts')
  try {
    const known = createIdentityManager(file, async () => 'host ' + key.publicKey)
    const identity = { action: 'trust', confirm: true, fingerprint: key.fingerprint }
    await writeFile(file, '## preserve this line\n')
    await assert.rejects(known(record, { ...identity, confirm: false }), /confirm/)
    await assert.rejects(known(record, { ...identity, fingerprint: 'SHA256:' + 'x'.repeat(43) }), /mismatch/)
    assert.equal((await known(record, identity)).known.length, 1)
    assert.equal((await known(record, identity)).known.length, 1)
    assert.equal((await known(record, { action: 'scan' })).scanned[0].trusted, true)
    assert.equal((await known({ ...record, port: 22 }, { action: 'known' })).known.length, 0)
    const result = await runProcess('ssh-keygen', ['-l', '-F', '[example.invalid]:2200', '-f', file], { env: process.env, timeoutMs: 5000 })
    assert.ok(result.stdout.includes(key.fingerprint), result.stderr || result.stdout)
    assert.doesNotMatch(await readFile(file, 'utf8'), /example.invalid/)
    const removed = await known(record, { ...identity, action: 'forget' })
    assert.deepEqual(removed.known, [])
    assert.match(await readFile(file, 'utf8'), /preserve this line/)
    assert.match(deployScript(key.publicKey), /chmod 600/)
    assert.throws(() => deployScript('ssh-ed25519 invalid'), /Invalid/)
  } finally {
    await resetFilePermissions(key.privateKeyPath)
  }
})

test('OpenSSH config preview and import skip executable directives and detect conflicts atomically', async (t) => {
  const { post } = harness(t, await scratch(t))
  const text = 'Host gw\n User bob\nHost app\n Hostname app.invalid\n Port 2222\n ProxyJump gw\n Compression yes\nHost *\n Include ignored\nHost unsafe\n ProxyCommand ignored'
  const preview = (await post('importConfig', { text })).value
  assert.deepEqual(preview.aliases, ['gw', 'app'])
  assert.deepEqual(preview.skipped, ['*', 'unsafe'])
  assert.equal((await post('list')).value.hosts.length, 0)
  assert.equal((await post('importConfig', { text, confirm: true })).value.hosts, 2)
  assert.equal((await post('importConfig', { text: 'Host new\n' + text, confirm: true })).ok, false)
  const { hosts } = (await post('list')).value
  assert.equal(hosts.length, 2)
  assert.equal(hosts[0].hostKeyPolicy, 'strict')
  assert.equal(hosts[0].jump, 'gw')
  assert.equal(hosts[0].authType, 'agent')
})
