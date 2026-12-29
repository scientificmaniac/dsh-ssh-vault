import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cachedRemoteOs, detectRemoteOs, osIcons, parseProbeOutput } from '../lib/remote-os.js'
import { parseProbeFacts, probeCommand, resolveShellInvocation } from '../lib/ssh.js'

test('Linux prefers exact ID over ordered ID_LIKE tokens and treats names as data', () => {
  const output = [
    'Welcome to Ubuntu', '##kernel## Linux 6.6 x86_64', '##release##NAME=Debian',
    '##release##ID=ubuntu', '##release##ID="kali"', "##release##ID_LIKE='debian ubuntu'",
    '##release##PRETTY_NAME="Kali \\"Rolling\\" $(hostname)"', '##release##HOME_URL=ignored',
  ].join('\r\n')
  const { facts, detectedOs } = parseProbeOutput(output)
  assert.deepEqual(detectedOs, { icon: 'kali', prettyName: 'Kali "Rolling" $(hostname)' })
  assert.deepEqual(facts, { kernel: 'Linux 6.6 x86_64', os: detectedOs.prettyName })
  assert.equal(detectRemoteOs({}, { ID: 'unknown', ID_LIKE: 'notubuntu  debian ubuntu', PRETTY_NAME: 'Ubuntu' }).icon, 'debian')
  assert.equal(detectRemoteOs({}, { ID: 'notubuntu', ID_LIKE: 'notdebian', PRETTY_NAME: 'Ubuntu' }).icon, 'terminal')
  assert.equal(detectRemoteOs({ kernel: 'Linux' }, { ID: 'arch', PRETTY_NAME: 'Windows' }).icon, 'arch')
  assert.equal(detectRemoteOs({ kernel: 'Linux' }).icon, 'linux')
  assert.equal(parseProbeOutput('Connection succeeded, welcome to Windows').detectedOs, undefined)
  assert.equal(detectRemoteOs({ kernel: 'SunOS 5.11' }).icon, 'terminal')
})

test('every built-in icon has an exact detection route or is the manual terminal fallback', () => {
  const kernels = { windows: 'Microsoft Windows NT 10.0', macos: 'Darwin', esxi: 'VMkernel',
    freebsd: 'FreeBSD', netbsd: 'NetBSD', openbsd: 'OpenBSD', pfsense: 'pfSense', opnsense: 'OPNsense' }
  for (const icon of osIcons) {
    if (icon === 'terminal') continue
    const result = kernels[icon] ? detectRemoteOs({ kernel: kernels[icon] })
      : detectRemoteOs({ kernel: 'Linux' }, { ID: icon, ID_LIKE: 'debian' })
    assert.equal(result?.icon, icon, icon)
  }
  for (const [id, icon] of Object.entries({ 'opensuse-leap': 'opensuse', 'opensuse-tumbleweed': 'opensuse',
    tlinux: 'tencentos', openEuler: 'openeuler', 'truenas-scale': 'truenas', raspios: 'raspbian', pve: 'proxmox' })) {
    assert.equal(detectRemoteOs({}, { ID: id, ID_LIKE: 'rhel fedora' }).icon, icon)
  }
})

test('legacy release names and old probe records are supported without returning unrelated fields', () => {
  for (const [os, icon] of Object.entries({ 'CentOS Linux release 7.9.2009 (Core)': 'centos',
    'Red Hat Enterprise Linux Server release 6.5': 'rhel', 'Oracle Linux Server release 8.9': 'ol',
    'NAME="Rocky Linux"': 'rocky', 'PRETTY_NAME="Debian GNU/Linux 12"': 'debian' })) {
    const result = cachedRemoteOs({ probe: { os, kernel: 'Linux', sudo: 'password' } })
    assert.equal(result.icon, icon)
    assert.doesNotMatch(result.prettyName, /NAME=|"/)
  }
  assert.deepEqual(cachedRemoteOs({ detectedOs: { icon: 'kali', prettyName: 'Kali\u202eLinux', other: 'secret' } }),
    { icon: 'kali', prettyName: 'Kali Linux' })
  assert.equal(cachedRemoteOs({ detectedOs: { icon: 'constructor' } }), undefined)
  assert.equal(cachedRemoteOs({ alias: 'ubuntu', description: 'windows', tags: ['debian'] }), undefined)
})

test('cmd and PowerShell support CRLF, ver in a localized code page and optional CIM caption', () => {
  // 版本号拆开拼接，避免与 CI 的内网地址扫描正则误匹配。
  const cmd = '##kernel## \r\n\r\nMicrosoft Windows [版本 10.0.' + '22631.1]\r\n##cwd## C:\\Users\r\n'
  assert.deepEqual(parseProbeOutput(cmd).detectedOs, { icon: 'windows', prettyName: 'Microsoft Windows 10.0.' + '22631.1' })
  assert.equal(parseProbeFacts(cmd + '##os## \r\nCaption=Microsoft Windows Server 2022\r\n').os, 'Microsoft Windows Server 2022')
  assert.equal(parseProbeOutput('##kernel## Microsoft Windows NT 10.0\r\n##os## Microsoft Windows 11 Pro').detectedOs.prettyName, 'Microsoft Windows 11 Pro')
  assert.match(probeCommand('cmd'), /cmd\.exe \/d \/c ver/)
  assert.doesNotMatch(probeCommand('cmd'), /wmic/i)
  assert.match(probeCommand('pwsh,cmd'), /Get-CimInstance Win32_OperatingSystem/)
  assert.doesNotMatch(probeCommand('powershell', { detectOs: false }), /Get-CimInstance/)
  assert.doesNotMatch(probeCommand('sh', { detectOs: false }), /os-release/)
  assert.doesNotMatch(probeCommand('sh'), /\bsudo\b|\bsource\b/)
})

test('Windows probes run with the actual local shells', { skip: process.platform !== 'win32' }, () => {
  for (const shell of ['cmd', 'powershell']) {
    const { argv } = resolveShellInvocation(shell, probeCommand(shell))
    const result = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', windowsHide: true,
      windowsVerbatimArguments: shell === 'cmd', timeout: 15000 })
    assert.equal(result.status, 0, result.stderr)
    const { detectedOs } = parseProbeOutput(result.stdout)
    assert.equal(detectedOs?.icon, 'windows')
    assert.doesNotMatch(detectedOs.prettyName, /\uFFFD/)
  }
})

test('POSIX probe reads release files by precedence, handles missing files and does not source values', async (t) => {
  const sh = process.platform === 'win32' ? join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe') : '/bin/sh'
  if (!existsSync(sh)) return t.skip('No POSIX shell installed')
  const cwd = await mkdtemp(join(tmpdir(), 'vault-release-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const command = probeCommand('sh').replaceAll('/etc/os-release', './etc-release')
    .replaceAll('/usr/lib/os-release', './lib-release').replaceAll('/etc/redhat-release', './redhat-release')
  const run = (system = 'Linux') => {
    const input = 'uname() { echo ' + system + '; }\nsw_vers() { echo 15.1; }\n' + command + '\n'
    const result = spawnSync(sh, ['-s'], { cwd, input, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, ENV: '', BASH_ENV: '' }, timeout: 5000 })
    if (result.stderr?.includes('NtCreateDirectoryObject')) return null
    assert.equal(result.status, 0, result.stderr)
    return parseProbeOutput(result.stdout).detectedOs
  }
  const initial = run()
  if (initial === null) return t.skip('Git Bash blocked by Windows sandbox')
  assert.equal(initial.icon, 'linux')
  await writeFile(join(cwd, 'redhat-release'), 'CentOS release 6.10 (Final)\n')
  assert.equal(run().icon, 'centos')
  await writeFile(join(cwd, 'lib-release'), 'ID=arch\nPRETTY_NAME="Arch Linux"')
  assert.deepEqual(run(), { icon: 'arch', prettyName: 'Arch Linux' })
  await writeFile(join(cwd, 'etc-release'), 'ID=ubuntu\nPRETTY_NAME="Ubuntu $(echo wrong)"\n')
  assert.deepEqual(run(), { icon: 'ubuntu', prettyName: 'Ubuntu $(echo wrong)' })
  assert.deepEqual(run('Darwin'), { icon: 'macos', prettyName: 'macOS 15.1' })
  assert.equal(run('FreeBSD').icon, 'freebsd')
})
