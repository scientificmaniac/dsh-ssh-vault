// Optional integration test. Uses the system OpenSSH clients and a disposable ssh2 test server.
// No external hosts, user credentials, authorized_keys or user SSH config are used.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer, connect } from 'node:net'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { resetFilePermissions } from '../lib/key-acl.js'
import { Vault } from '../lib/vault.js'
import { apply } from '../index.js'

const { Server, utils } = createRequire(import.meta.url)('ssh2')
const dir = await mkdtemp(join(process.env.LOOP_DIR ?? tmpdir(), 'dsh-loop-'))
const watchdog = setTimeout(() => { console.error('SSH loopback test timeout'); process.exit(1) }, 160000)
watchdog.unref()
const resources = []
const connections = new Set()
let destination = 0
let forwarded = false
let reverse = false
let remote = Buffer.from('abc')
let firstOffset
const authorized = new Map()
const tempKeys = []
let allowKey = true
let osReply = '##release##ID=kali\n##release##ID_LIKE=debian\n##release##PRETTY_NAME="Kali GNU/Linux Rolling"\n'
let osReads = 0
let suppressIdentity = false
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  resources.push(() => server.close())
  return server.address().port
}
function server(user) {
  return new Server({ hostKeys: [utils.generateKeyPairSync('ed25519').private] }, (client) => {
    const debug = (...args) => { if (process.env.LOOP_DEBUG) console.log(user, ...args) }
    debug('connected')
    connections.add(client)
    client.on('close', () => connections.delete(client))
    client.on('error', (e) => debug(e.message)) // ssh-keyscan also requests algorithms this fixture does not serve.
    client.on('authentication', (ctx) => {
      debug('auth', ctx.method, ctx.username)
      if (ctx.method === 'password' && ctx.username === user && ctx.password === user + '-secret') ctx.accept()
      else if (allowKey && user === 'target' && ctx.username === user && ctx.method === 'publickey') {
        const key = authorized.get(ctx.key.data.toString('base64'))
        if (key && (!ctx.signature || key.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)) ctx.accept()
        else ctx.reject(['publickey', 'password'])
      } else ctx.reject(['publickey', 'password'])
    })
    client.on('tcpip', (accept, reject, info) => {
      debug('forward', info)
      if (user !== 'jump' || info.destPort !== destination || info.destIP !== '127.0.0.1') return reject()
      const socket = connect(destination, '127.0.0.1')
      const channel = accept()
      socket.on('error', () => channel.close())
      channel.on('close', () => socket.destroy())
      channel.pipe(socket).pipe(channel)
      forwarded = true
    })
    client.on('request', (accept, reject, name, info) => {
      if (name !== 'tcpip-forward' || info.bindAddr !== '127.0.0.1') return reject?.()
      reverse = true
      accept()
    })
    client.on('session', (accept) => {
      const session = accept()
      session.on('exec', (open, reject, { command }) => {
        debug('exec', command)
        assert.ok(!command.includes('test-script'))
        const stream = open()
        let script = ''
        stream.on('data', (chunk) => { script += chunk })
        stream.on('end', async () => {
          debug('end')
          if (script.includes('##identity##')) {
            if (!suppressIdentity) stream.write('##identity## test@loopback\n##kernel## Linux 6.8 x86_64\n')
            if (script.includes('/etc/os-release')) {
              osReads++
              stream.write(osReply)
            }
            if (script.includes('sshd -T')) stream.write('allowtcpforwarding yes\ngatewayports no\n')
          } else if (script.includes('.dsh-key-lock')) {
            // Only interpret the generated key marker. Never execute client commands.
            const match = /ssh-ed25519 ([a-zA-Z0-9+/=]+) dsh-ssh-vault/.exec(script)
            assert.ok(match)
            if (script.includes('awk -v target=')) authorized.delete(match[1])
            else authorized.set(match[1], utils.parseKey(match[0]))
          } else if (script.includes('DSH-FILE')) {
            const prefix = /head -c (\d+)/.exec(script)
            const hash = createHash('sha256').update(prefix ? remote.subarray(0, Number(prefix[1])) : remote).digest('hex')
            stream.write(`DSH-FILE ${remote.length} ${hash}\n`)
          } else if (script.includes('sha256sum')) stream.write(createHash('sha256').update(remote).digest('hex') + '  -\n')
          else if (script.includes('sshd -T')) stream.write('allowtcpforwarding yes\ngatewayports no\n')
          else {
            stream.write('live-' + user + '\n')
            await delay(450)
            stream.write('done-' + user + '\n')
          }
          stream.exit(0)
          stream.end()
        })
      })
      session.on('sftp', (open) => {
        const sftp = open()
        // scp requires an exit status for the subsystem, which ssh2's SFTP.end() omits.
        sftp.on('end', () => {
          if (sftp.outgoing.state === 'open') sftp._protocol.exitStatus(sftp.outgoing.id, 0)
          sftp.end()
        })
        const attrs = () => ({ mode: 0o100644, size: remote.length, atime: 0, mtime: 0, uid: 1, gid: 1 })
        sftp.on('REALPATH', (id) => sftp.name(id, [{ filename: '/', longname: '/', attrs: {} }]))
        for (const op of ['LSTAT', 'FSTAT', 'STAT']) sftp.on(op, (id) => sftp.attrs(id, attrs()))
        sftp.on('OPEN', (id) => sftp.handle(id, Buffer.from('abcd')))
        sftp.on('WRITE', (id, handle, offset, data) => {
          firstOffset ??= offset
          remote = Buffer.concat([remote.subarray(0, offset), data])
          sftp.status(id, 0)
        })
        sftp.on('READ', (id, handle, offset, len) => {
          if (offset >= remote.length) return sftp.status(id, 1)
          sftp.data(id, remote.subarray(offset, offset + len))
        })
        sftp.on('CLOSE', (id) => sftp.status(id, 0))
      })
    })
  })
}
try {
  destination = await listen(server('target'))
  const jumpPort = await listen(server('jump'))
  const tools = new Map()
  let api
  const ctx = {
    tools: { register(tool) { tools.set(tool.name, tool) } },
    get() {},
    inject([key], callback) { if (key === 'webServer') callback({ ...ctx, webServer: { register(route) { api = route.handler } } }) },
    effect(fn) { const off = fn(); if (off) resources.push(off) },
  }
  const activate = () => apply(ctx, { vaultDir: dir, keyProtection: 'file', vmControl: false, sshConfigFile: 'none', connectTimeoutSec: 25, defaultTimeoutMs: 35000, audit: true })
  activate()
  const call = (name, args) => tools.get(name).execute(args, { callId: name })
  const hosts = (args) => call('ssh_hosts', args)
  const silent = await listen(createServer(socket => {
    socket.on('error', () => {})
    socket.resume()
    socket.setTimeout(10000, () => socket.destroy())
  }))
  await hosts({ action: 'add', alias: 'stale', host: '127.0.0.1', port: silent, username: 'test', connectTimeoutSec: 2 })
  assert.match(await call('ssh_probe', { host: 'stale' }), /SSH banner/)
  const interrupted = await call('ssh_run', { host: 'stale', script: 'true', detach: true, detach_id: 'recover-1', timeoutMs: 100 })
  assert.match(interrupted, /detach_status="recover-1"/)
  assert.doesNotMatch(interrupted, /state=started/)
  assert.match(await hosts({ action: 'list' }), /SSH banner timeout/)
  await hosts({ action: 'update', alias: 'stale', port: destination })
  assert.doesNotMatch(await hosts({ action: 'show', alias: 'stale' }), /SSH banner timeout/)
  await hosts({ action: 'remove', alias: 'stale' })
  console.log('ok: TCP accept without SSH banner, stale result cleared on edit')
  for (const [alias, port] of [['jump', jumpPort], ['target', destination]]) {
    await hosts({ action: 'add', alias, host: '127.0.0.1', username: alias, password: alias + '-secret', port,
      hostKeyPolicy: 'strict', tags: ['demo'] })
    const scan = JSON.parse(await hosts({ action: 'scan', alias }))
    const { fingerprint } = scan.scanned[0]
    await hosts({ action: 'trust', alias, fingerprint, confirm: true })
  }
  console.log('ok: scan and trust two distinct host keys')
  await hosts({ action: 'update', alias: 'target', jump: 'jump' })
  const run = call('ssh_run', { host: 'target', command: 'test-script' })
  let live = false
  for (let i = 0; i < 400; i++) {
    await delay(80)
    let preview
    await api({ method: 'POST', url: '/ssh-vault/progress', headers: {},
      async *[Symbol.asyncIterator]() { yield Buffer.from('{"callId":"ssh_run"}') } },
    { writeHead() {}, end(body) { preview = JSON.parse(body).value } })
    if (!preview.active) break
    if (preview.text.includes('live-target') && !preview.text.includes('done-target')) { live = true; break }
  }
  assert.match(await run, /done-target/)
  assert.ok(live && forwarded)
  console.log('ok: isolated jump credentials, strict trust, foreground progress')
  const post = async (action, body = {}) => {
    let result
    await api({ method: 'POST', url: '/ssh-vault/' + action, headers: {},
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) } },
    { writeHead() {}, end(content) { result = JSON.parse(content) } })
    assert.ok(result.ok, result.error?.message)
    return result.value
  }
  const cachedOs = async () => (await post('list')).hosts.find((host) => host.alias === 'target').detectedOs
  const health = (automatic) => post('test', { alias: 'target', automatic })
  const first = await health(true)
  assert.equal(first.ok, true, first.detail)
  assert.deepEqual(first.detectedOs, { icon: 'kali', prettyName: 'Kali GNU/Linux Rolling' })
  assert.deepEqual(await cachedOs(), first.detectedOs)
  assert.doesNotMatch(first.detail, /##|ID_LIKE|PRETTY_NAME/)
  osReply = '##release##ID=ubuntu\n##release##PRETTY_NAME="Ubuntu 24.04 LTS"\n'
  assert.deepEqual((await health(true)).detectedOs, first.detectedOs)
  assert.equal(osReads, 1)
  assert.equal((await health(false)).detectedOs.icon, 'ubuntu')
  assert.equal((await cachedOs()).prettyName, 'Ubuntu 24.04 LTS')
  osReply = ''
  assert.equal((await health(false)).ok, true)
  assert.equal((await cachedOs()).icon, 'ubuntu')
  osReply = '##release##ID=arch\n##release##PRETTY_NAME="Arch Linux"\n'
  console.log('ok: initial OS detection, cached automatic check, manual refresh and missing release through jump')
  const batch = await call('ssh_run', { tag: 'demo', command: 'test-script' })
  assert.match(batch, /2\/2 succeeded/)
  assert.match(await call('ssh_probe', { tag: 'demo', concurrency: 2 }), /2\/2 succeeded/)
  assert.equal((await cachedOs()).icon, 'arch')
  assert.match(await hosts({ action: 'show', alias: 'target' }), /SSH verified/)
  suppressIdentity = true
  osReply = '##release##ID=debian\n'
  assert.match(await call('ssh_probe', { host: 'target' }), /Could not verify/)
  assert.equal((await health(false)).ok, false)
  assert.equal((await cachedOs()).icon, 'arch')
  assert.match(await hosts({ action: 'show', alias: 'target' }), /missing identity\/kernel/)
  suppressIdentity = false
  osReply = '##release##ID=arch\n##release##PRETTY_NAME="Arch Linux"\n'
  assert.match(await call('ssh_probe', { hosts: ['target', 'missing', 'target'] }), /1\/2 succeeded/)
  const audit = await hosts({ action: 'audit' })
  assert.match(audit, /"exitCode":0/)
  assert.doesNotMatch(audit, /test-script|secret|127\.0\.0\.1/)
  console.log('ok: batch and metadata audit')
  const local = join(dir, 'file.bin')
  const transfer = (direction) => call('ssh_transfer', { host: 'target', direction, local, remote: '/file.bin', resume: true, limit_kbps: 800 })
  await writeFile(local, 'abcdefgh')
  assert.match(await transfer('upload'), /SHA-256 verified/)
  assert.equal(firstOffset, 3)
  assert.match(await transfer('upload'), /already matches/)
  remote = Buffer.from('bad')
  assert.match(await transfer('upload'), /SHA-256 mismatch/)
  assert.equal(remote.toString(), 'bad')
  remote = Buffer.from('abcdefgh')
  await writeFile(local, 'ab')
  assert.match(await transfer('download'), /SHA-256 verified/)
  assert.equal(await readFile(local, 'utf8'), 'abcdefgh')
  const batchCopy = await call('ssh_transfer', { hosts: ['target', 'missing', 'jump'], direction: 'download',
    local: join(dir, '{host}', 'result.bin'), remote: '/file.bin', verify: true })
  assert.match(batchCopy, /2\/3 succeeded/)
  for (const alias of ['jump', 'target']) assert.equal(await readFile(join(dir, alias, 'result.bin'), 'utf8'), 'abcdefgh')
  await writeFile(local, 'zz')
  assert.match(await transfer('download'), /SHA-256 mismatch/)
  assert.equal(await readFile(local, 'utf8'), 'zz')
  console.log('ok: SFTP reput/reget and SHA-256 mismatch through jump')
  const slot = createServer()
  slot.listen(0, '127.0.0.1')
  await once(slot, 'listening')
  const port = slot.address().port
  slot.close()
  const tunnel = (args) => call('ssh_tunnel', args)
  assert.match(await tunnel({ action: 'start', host: 'target', forwards: [`D:${port}`, 'R:8030:127.0.0.1:8080'], persist: true }), /socks5:/)
  for (let n = 0; !reverse && n < 40; n++) await delay(100)
  assert.ok(reverse)
  const socks = connect(port, '127.0.0.1')
  socks.setTimeout(2000, () => socks.destroy(new Error('SOCKS timeout')))
  socks.write(Buffer.from([5, 1, 0]))
  const [reply] = await once(socks, 'data')
  socks.destroy()
  assert.deepEqual([...reply], [5, 0])
  const [persistent] = await new Vault({ dir, keyProtection: 'file' }).listTunnels()
  assert.ok((await tunnel({ action: 'list' })).includes(persistent.id))
  console.log('ok: SOCKS5 handshake and remote forward')
  while (resources.length > 2) await resources.pop()()
  await delay(400)
  reverse = false
  activate()
  let list
  for (let i = 0; i < 150; i++) {
    list = await tunnel({ action: 'list' })
    if (/persistent/.test(list) && reverse) break
    await delay(100)
  }
  assert.match(list, /running.*persistent/)
  assert.ok(reverse)
  const source = new Vault({ dir, keyProtection: 'file' })
  const backup = await source.backup('test-loopback-secret', { includeSecrets: true })
  assert.ok(list.includes(persistent.id))
  await tunnel({ action: 'stop', id: persistent.id })
  assert.deepEqual(await source.listTunnels(), [])
  for (const action of ['start', 'restore', 'stop']) assert.ok((await hosts({ action: 'audit', alias: 'target' })).includes(`"action":"${action}"`))
  assert.doesNotMatch(await tunnel({ action: 'list' }), /persistent/)
  console.log('ok: encrypted auto-restore after plugin reload and stop')
  while (resources.length > 2) await resources.pop()()
  const dest = join(dir, 'migrated')
  const migrated = new Vault({ dir: dest, keyProtection: 'file' })
  await migrated.restore(backup, 'test-loopback-secret')
  reverse = false
  apply(ctx, { vaultDir: dest, keyProtection: 'file', vmControl: false, sshConfigFile: 'none', connectTimeoutSec: 25, defaultTimeoutMs: 35000 })
  const paused = await tunnel({ action: 'list' })
  assert.match(paused, /\[paused\]/)
  assert.equal(reverse, false)
  const [item] = await migrated.listTunnels({ paused: true })
  assert.match(await tunnel({ action: 'resume', id: item.id }), /socks5:/)
  assert.deepEqual(await migrated.listTunnels({ paused: true }), [])
  assert.equal((await migrated.listTunnels()).length, 1)
  assert.ok((await tunnel({ action: 'list' })).includes(item.id))
  await tunnel({ action: 'stop', id: item.id })
  assert.deepEqual(await migrated.listTunnels(), [])
  console.log('ok: migrated trust and paused tunnel, explicit resume and stop')
  const manage = async (action, extra = {}) => {
    let response
    await api({ method: 'POST', url: '/ssh-vault/manageKey', headers: {},
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ action, alias: 'target', type: 'ed25519',
        passphrase: 'loopback phrase', confirm: true, ...extra })) } },
    { writeHead() {}, end(body) { response = JSON.parse(body) } })
    if (!response.ok) throw new Error(response.error.message ?? JSON.stringify(response.error))
    if (action === 'generate') tempKeys.push(response.value.privateKeyPath)
    return response.value
  }
  const old = await manage('generate')
  while (resources.length > 2) await resources.pop()()
  apply(ctx, { vaultDir: dest, keyProtection: 'file', vmControl: false, sshConfigFile: 'none' })
  assert.equal((await manage('list'))[0].fingerprint, old.fingerprint)
  assert.ok((await manage('deploy', { fingerprint: old.fingerprint })).verified)
  const replacement = await manage('generate')
  const rotate = { fingerprint: replacement.fingerprint, oldFingerprint: old.fingerprint }
  await assert.rejects(manage('rotate', { ...rotate, confirm: false }))
  allowKey = false
  await assert.rejects(manage('rotate', rotate), /Previous access was retained/)
  assert.ok(authorized.has(old.publicKey.split(' ')[1]))
  allowKey = true
  assert.ok((await manage('rotate', rotate)).rotated)
  assert.equal(authorized.size, 1)
  assert.ok(authorized.has(replacement.publicKey.split(' ')[1]))
  assert.ok((await manage('revoke', { fingerprint: replacement.fingerprint })).revoked)
  assert.equal(authorized.size, 0)
  console.log('ok: managed key restart, failed replacement preserves old access, verified rotation and revocation')
} finally {
  for (const close of resources.reverse()) await close()
  for (const client of connections) client.end()
  for (const file of tempKeys) await resetFilePermissions(file)
  await rm(dir, { recursive: true, force: true, maxRetries: 3 })
}
