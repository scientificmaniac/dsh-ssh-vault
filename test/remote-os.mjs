import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cachedRemoteOs, detectRemoteOs, osIcons, parseProbeOutput } from '../lib/remote-os.js'
import { parseProbeFacts, probeCommand, resolveShellInvocation, evaluateProbe } from '../lib/ssh.js'
import { t as translate } from '../lib/i18n.js'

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

test('POSIX probe falls back to /proc when hostname and other tools are missing (BusyBox/iStoreOS regression)', async (t) => {
  const bin = process.platform === 'win32' ? join(process.env.ProgramFiles, 'Git', 'usr', 'bin') : '/bin'
  const shells = [
    // 直接用 usr/bin 下的 bash，Git 的 bin/bash.exe 包装器会在 PATH 为空时自动补回 Git 工具目录。
    process.platform === 'win32' ? join(bin, 'bash.exe') : '/bin/sh',
    join(bin, process.platform === 'win32' ? 'dash.exe' : 'dash'),
  ].filter(existsSync)
  if (shells.length === 0) return t.skip('No POSIX shell installed')
  const bareEnv = { ...process.env }
  for (const key of Object.keys(bareEnv)) if (key.toLowerCase() === 'path') delete bareEnv[key]
  Object.assign(bareEnv, { PATH: '', ENV: '', BASH_ENV: '', USER: 'root', LOGNAME: 'root' })
  const cwd = await mkdtemp(join(tmpdir(), 'vault-busybox-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const command = probeCommand('ash').replaceAll('/etc/os-release', './etc-release')
    .replaceAll('/usr/lib/os-release', './lib-release').replaceAll('/etc/redhat-release', './redhat-release')
    .replaceAll('/proc/sys/kernel/hostname', './proc-hostname').replaceAll('/proc/sys/kernel/osrelease', './proc-osrelease')
  await writeFile(join(cwd, 'etc-release'), 'NAME="iStoreOS"\nID="istoreos"\nID_LIKE="lede openwrt"\nPRETTY_NAME="iStoreOS 25.12.7"\n')
  // 故意不带结尾换行：/proc 文件没有换行时 read 返回非 0，也不应丢掉已读到的内容。
  await writeFile(join(cwd, 'proc-hostname'), 'iStoreOS')
  await writeFile(join(cwd, 'proc-osrelease'), '6.12.122 aarch64')
  for (const shell of shells) {
    const input = "id() { echo root; }\nhostname() { return 127; }\n"
      + 'uname() { case "$1" in -s) echo Linux;; -rm) echo "6.12.122 aarch64";; -n) echo hostname-from-uname;; *) echo Linux;; esac; }\n'
      + command + '\n'
    const normal = spawnSync(shell, ['-s'], { cwd, input, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, ENV: '', BASH_ENV: '' }, timeout: 5000 })
    if (normal.stderr?.includes('NtCreateDirectoryObject')) return t.skip('Git Bash blocked by Windows sandbox')
    assert.equal(normal.status, 0, normal.stderr)
    assert.equal(normal.stderr, '')
    const parsed = parseProbeOutput(normal.stdout)
    assert.equal(parsed.facts.identity, 'root@iStoreOS')
    assert.equal(parsed.facts.kernel, 'Linux 6.12.122 aarch64')
    assert.deepEqual(parsed.detectedOs, { icon: 'openwrt', prettyName: 'iStoreOS 25.12.7' })
    assert.match(parsed.facts.cwd, /vault-busybox-/)
    const evaluated = evaluateProbe({ exitCode: normal.status, stdout: normal.stdout, stderr: normal.stderr,
      timedOut: false, aborted: false, category: 'none' }, undefined)
    assert.ok(evaluated.parsed, JSON.stringify(evaluated))
    assert.equal(evaluated.parsed.facts.identity, 'root@iStoreOS')

    // 完全清空 PATH：id/hostname/uname/uptime 全部不存在，只依靠 shell 内建命令与 /proc 回退。
    const bare = spawnSync(shell, ['-s'], { cwd, input: command + '\n', encoding: 'utf8', windowsHide: true,
      env: bareEnv, timeout: 5000 })
    assert.equal(bare.status, 0, bare.stderr)
    assert.equal(bare.stderr, '')
    const bareParsed = parseProbeOutput(bare.stdout)
    assert.equal(bareParsed.facts.identity, 'root@iStoreOS')
    assert.equal(bareParsed.facts.kernel, 'Linux 6.12.122 aarch64')
    assert.equal(bareParsed.facts.uptime, '')
    assert.deepEqual(bareParsed.detectedOs, { icon: 'openwrt', prettyName: 'iStoreOS 25.12.7' })
    assert.match(bareParsed.facts.cwd, /vault-busybox-/)
  }

  // 身份回退也不可用时：脚本仍以 0 退出且无 not found 噪音，评估为「已连接但采集失败」，不是认证失败。
  await unlink(join(cwd, 'proc-hostname'))
  const noIdentity = spawnSync(shells[0], ['-s'], { cwd, input: command + '\n', encoding: 'utf8', windowsHide: true,
    env: bareEnv, timeout: 5000 })
  assert.equal(noIdentity.status, 0, noIdentity.stderr)
  assert.equal(noIdentity.stderr, '')
  assert.match(noIdentity.stdout, /^##identity## root@$/m)
  const missing = evaluateProbe({ exitCode: 0, stdout: noIdentity.stdout, stderr: '', timedOut: false, aborted: false, category: 'none' }, undefined)
  assert.equal(missing.reason, 'missing identity/kernel')
  assert.equal(missing.detail, translate('ssh.missingFacts'))
  assert.notEqual(missing.detail, translate('ssh.authFailed'))
})

test('evaluateProbe separates SSH authentication failures from system info collection failures', () => {
  const output = [
    '##identity## root@iStoreOS', '##kernel## Linux 6.12.122 aarch64',
    '##release##NAME="iStoreOS"', '##release##ID="istoreos"', '##release##ID_LIKE="lede openwrt"',
    '##release##PRETTY_NAME="iStoreOS 25.12.7"', '##uptime## ', '##cwd## /root',
  ].join('\n')
  const ok = evaluateProbe({ exitCode: 0, stdout: output, stderr: 'ash: hostname: not found\n',
    timedOut: false, aborted: false, category: 'none' }, undefined)
  assert.equal(ok.parsed.facts.identity, 'root@iStoreOS')
  assert.deepEqual(ok.parsed.detectedOs, { icon: 'openwrt', prettyName: 'iStoreOS 25.12.7' })

  for (const stderr of [
    'root@192.0.2.50: Permission denied (publickey).',
    'root@192.0.2.50: Permission denied, please try again.',
  ]) {
    const auth = evaluateProbe({ exitCode: 255, stdout: '', stderr, timedOut: false, aborted: false }, undefined)
    assert.equal(auth.reason, 'auth failed', stderr)
    assert.equal(auth.detail, translate('ssh.authFailed'), stderr)
  }
  const authCategorised = evaluateProbe({ exitCode: 255, stdout: '', stderr: 'Permission denied (publickey).',
    timedOut: false, aborted: false, category: 'auth' }, undefined)
  assert.equal(authCategorised.reason, 'auth failed')

  const missing = evaluateProbe({ exitCode: 0, stdout: '##identity## root@\n##kernel## Linux 6.12.122 aarch64\n',
    stderr: '', timedOut: false, aborted: false, category: 'none' }, undefined)
  assert.equal(missing.reason, 'missing identity/kernel')
  assert.equal(missing.detail, translate('ssh.missingFacts'))
  assert.notEqual(missing.detail, authCategorised.detail)

  const noKernel = evaluateProbe({ exitCode: 0, stdout: '##identity## root@iStoreOS\n##kernel## \n',
    stderr: '', timedOut: false, aborted: false, category: 'none' }, undefined)
  assert.equal(noKernel.reason, 'missing identity/kernel')

  // 只有某个采集命令缺失的 stderr 时，非 0 退出也不能归类成认证失败或缺失 shell。
  const singleTool = evaluateProbe({ exitCode: 255, stdout: '', stderr: 'ash: eval: line 0: hostname: not found\n',
    timedOut: false, aborted: false }, undefined)
  assert.equal(singleTool.reason, 'probe failed')
  assert.equal(singleTool.detail, undefined)

  const conn = evaluateProbe({ exitCode: 255, stdout: '', stderr: 'ssh: connect to host 192.0.2.50 port 22: Connection refused',
    timedOut: false, aborted: false, category: 'connection' }, undefined)
  assert.equal(conn.reason, 'connection failed')
  assert.equal(conn.detail, translate('ssh.recheckHost'))
  const timeout = evaluateProbe({ exitCode: null, stdout: '', stderr: '', timedOut: true, aborted: false, category: 'timeout' }, undefined)
  assert.equal(timeout.reason, 'probe timeout')
  assert.equal(timeout.detail, translate('ssh.recheckHost'))
  const banner = evaluateProbe({ exitCode: 255, stdout: '', stderr: 'Connection timed out during banner exchange',
    timedOut: false, aborted: false, category: 'connection' }, undefined)
  assert.equal(banner.reason, 'banner timeout')
  assert.equal(banner.detail, translate('ssh.bannerTimeout'))
})
