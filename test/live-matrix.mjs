// Opt-in only. The two test VMs must be running and already trusted by the user's vault.
// Only the encrypted source files and known_hosts are copied. OpenSSH reads key files in place.
import { randomBytes, randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, createServer } from 'node:net'
import { once } from 'node:events'
import { Vault, defaultVaultDir } from '../lib/vault.js'
import { apply } from '../index.js'

const base = await mkdtemp(join(tmpdir(), 'dsh-matrix-'))
const remote = 'dsh-matrix-' + randomUUID() + '.bin'
const randomPassword = randomUUID()
const targets = ['centos', 'win10']
const tools = new Map()
const effects = []
const ctx = {
  tools: { register(tool) { tools.set(tool.name, tool) } },
  effect(setup) { const close = setup(); if (close) effects.push(close) },
  inject() {}, get() {},
}
const call = (name, args) => tools.get(name).execute(args, { callId: randomUUID() })
const transfer = (args) => call('ssh_transfer', { remote, ...args })
const tunnel = (args) => call('ssh_tunnel', args)
const check = (condition, name, detail = '') => {
  if (!condition) {
    // Log error markers only. Do not print credentials, addresses or host probe data.
    const markers = String(detail).match(/Permission denied|Host key verification failed|Connection timed out|Connection refused|SHA-256 mismatch|Cannot verify the remote prefix|Remote SHA-256 verification failed|No such file|exit code: \d+|[0-9]+\/[0-9]+ succeeded/ig)
    throw new Error(name + ' ' + (markers ?? []).join(', '))
  }
  console.log('ok:', name)
}
const shutdown = async () => { while (effects.length) await effects.pop()() }
const activate = (vaultDir) => apply(ctx, { vaultDir, keyProtection: 'dpapi', sshConfigFile: 'none',
  vmControl: false, connectTimeoutSec: 10, defaultTimeoutMs: 30000, audit: true })
const source = new Vault({ dir: join(base, 'source') })
const dir = join(base, 'work')
const work = new Vault({ dir })
let touched = false
try {
  await source.ensureDir()
  for (const file of ['vault.json', 'key.json', 'known_hosts']) {
    await copyFile(join(defaultVaultDir(), file), join(source.dir, file))
  }
  await work.ensureDir()
  await copyFile(source.knownHostsPath, work.knownHostsPath)
  for (const alias of targets) {
    const h = await source.get(alias)
    if (!h || h.jump || !/^192\.168\.\d+\.\d+$/.test(h.host)) throw new Error('Expected a direct local VM for ' + alias)
    await work.put({ alias, host: h.host, username: h.username, auth: h.auth, port: h.port, tags: ['matrix'],
      hostKeyPolicy: 'strict', shell: alias === 'win10' ? 'powershell,cmd' : 'bash' })
  }
  source.dispose()
  activate(dir)
  const probe = await call('ssh_probe', { tag: 'matrix', concurrency: 2 })
  for (const target of targets) check(probe.includes(target + ' [ok]'), 'probe ' + target, probe)
  const local = join(base, 'source.bin')
  const data = randomBytes(270001)
  const partial = data.subarray(0, 80003)
  await writeFile(local, partial)
  touched = true
  const batch = async (direction, options = {}) => {
    const text = await transfer({ direction, local, tag: 'matrix', ...options })
    check(text.includes('2/2 succeeded'), 'batch ' + direction + (options.resume ? ' resume' : ''), text)
  }
  await batch('upload', { verify: true })
  await writeFile(local, data)
  await batch('upload', { resume: true })
  const download = join(base, '{host}', 'download.bin')
  for (const host of targets) {
    await mkdir(join(base, host))
    await writeFile(join(base, host, 'download.bin'), partial)
  }
  await batch('download', { resume: true, local: download })
  for (const host of targets) {
    const bytes = await readFile(join(base, host, 'download.bin'))
    check(bytes.equals(data), host + ' downloaded bytes match')
  }
  const cmd = await transfer({ host: 'win10', shell: 'cmd', local, direction: 'upload', resume: true })
  check(cmd.includes('already matches') && cmd.includes('SHA-256 verified'), 'cmd equal-size prefix and final SHA-256', cmd)
  await writeFile(local, Buffer.alloc(63000, 23))
  await batch('upload')
  await writeFile(local, data)
  const mismatch = await transfer({ hosts: targets, local, direction: 'upload', resume: true })
  check((mismatch.match(/SHA-256 mismatch/g) ?? []).length === 2, 'both mismatched uploads rejected', mismatch)
  await batch('download', { local: download })
  for (const host of targets) {
    const bytes = await readFile(join(base, host, 'download.bin'))
    check(bytes.equals(Buffer.alloc(63000, 23)), host + ' remote damaged prefix unchanged')
  }
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  server.close()
  await once(server, 'close')
  await tunnel({ action: 'start', host: 'win10', forwards: [`${port}:127.0.0.1:22`], persist: true })
  const [saved] = await work.listTunnels()
  check((await tunnel({ action: 'list' })).includes(saved.id), 'persistent runtime ID')
  const backup = await work.backup(randomPassword, { includeSecrets: true })
  await shutdown()
  const imported = new Vault({ dir: join(base, 'import') })
  await imported.restore(backup, randomPassword)
  activate(imported.dir)
  const [paused] = await imported.listTunnels({ paused: true })
  check((await tunnel({ action: 'list' })).includes('[paused]'), 'migrated tunnel paused')
  const started = await tunnel({ action: 'resume', id: paused.id })
  check(started.includes(paused.id), 'same ID after resume')
  const socket = connect(port, '127.0.0.1')
  socket.setTimeout(8000, () => socket.destroy(new Error('banner timeout')))
  try {
    const [banner] = await once(socket, 'data')
    check(banner.toString().startsWith('SSH-'), 'forwarded SSH banner')
  } finally { socket.destroy() }
  await tunnel({ action: 'stop', id: paused.id })
  check(!(await imported.listTunnels()).length && !(await tunnel({ action: 'list' })).includes(paused.id), 'stop with paused ID clears definition')
  imported.dispose()
} finally {
  if (touched) {
    for (const host of targets) {
      const command = host === 'win10' ? `if (Test-Path -LiteralPath '${remote}') { Remove-Item -LiteralPath '${remote}' }; if (!(Test-Path -LiteralPath '${remote}')) { 'cleaned' }`
        : `rm -f -- '${remote}' && test ! -e '${remote}' && echo cleaned`
      try {
        const result = await call('ssh_run', { host, command, sudo: false })
        check(result.includes('cleaned'), host + ' test file removed')
      } catch { console.error('Check cleanup on', host, remote); process.exitCode = 1 }
    }
  }
  await shutdown()
  work.dispose()
  source.dispose()
  await rm(base, { recursive: true, force: true, maxRetries: 3 })
}
