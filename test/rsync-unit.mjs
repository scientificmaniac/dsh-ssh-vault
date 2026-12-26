/**
 * 无主机单元回归：rsync 参数与确认规则、Windows SSH 配对、外部认证参数。
 *
 * 运行：node test/rsync-unit.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { externalAuth, manualProbe } from '../lib/hosts.js'
import { buildSyncArgs, pairedSshExecutable, syncFields, validateSync } from '../lib/rsync.js'
import { authOptions, connectionOptions, jumpRoute, promptHelper, remoteFileCommand, sshEnvironment } from '../lib/ssh.js'
import { progressLine, watchUpload } from '../lib/transfer.js'

let passed = 0
const failures = []
function check(name, fn) {
  try {
    const result = fn()
    if (result === false) throw new Error('断言为 false')
    passed += 1
  } catch (error) {
    failures.push(`${name}: ${error.message}`)
  }
}
async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
  } catch (error) {
    failures.push(`${name}: ${error.message}`)
  }
}
const throws = (fn, pattern) => assert.throws(fn, pattern)
const has = (list, value) => list.includes(value)
const optionValue = (list, key) => {
  const index = list.findIndex((item, i) => i + 1 < list.length && (item === '-o') && list[i + 1].startsWith(key + '='))
  return index < 0 ? undefined : list[index + 1].slice(key.length + 1)
}

// —— rsync 参数校验 ——
const base = { method: 'rsync', direction: 'upload', local: './dist', remote: '/srv/app', recursive: true }
check('自动传输保持兼容', () => validateSync({ direction: 'upload', local: 'a', remote: '/b' }) === undefined)
check('旧传输拒绝 rsync 选项', () => throws(() => validateSync({ method: 'auto', direction: 'upload', dry_run: true }), /requires method=rsync/))
check('未知传输方法被拒', () => throws(() => validateSync({ method: 'rsync2', direction: 'upload' }), /Unsupported transfer method/))
check('合法 rsync 预览通过', () => validateSync({ ...base, dry_run: true, exclude: ['.git/', '*.log'], conflict: 'skip_newer', checksum: true, resume: true, limit_kbps: 9 }) === undefined)
check('rsync 拒绝 verify', () => throws(() => validateSync({ ...base, verify: true }), /Omit verify/))
check('rsync 拒绝权限选项', () => throws(() => validateSync({ ...base, mode: '755' }), /Omit mode/))
check('rsync 拒绝 upload_progress', () => throws(() => validateSync({ ...base, upload_progress: true }), /Omit upload_progress/))
check('rsync 目录不可 flatten', () => throws(() => validateSync({ ...base, flatten: true }), /Omit flatten/))
check('rsync 排除项要求目录', () => throws(() => validateSync({ ...base, recursive: false, local: './a', remote: '/b/a', exclude: ['*.log'] }), /exclude patterns for a directory/))
check('rsync 排除项拒绝控制字符', () => throws(() => validateSync({ ...base, exclude: ['bad\nrule'] }), /exclude patterns/))
  check('rsync 拒绝未知冲突策略', () => throws(() => validateSync({ ...base, conflict: 'newest' }), /Unknown one-way rsync conflict policy/))
check('镜像删除必须预览确认', () => throws(() => validateSync({ ...base, delete_extra: true }), /confirm the plan first/))
check('镜像删除拒绝预览时带确认码', () => throws(() => validateSync({ ...base, delete_extra: true, dry_run: true, confirm_delete: 'x' }), /Unexpected confirmation code/))
check('镜像预览必须前台运行', () => throws(() => validateSync({ ...base, delete_extra: true, dry_run: true, run_in_background: true }), /Run previews in the foreground/))
check('镜像删除前台单机无重试', () => throws(() => validateSync({ ...base, delete_extra: true, confirm_delete: 'token', run_in_background: true }), /foreground execution and no retries/))
check('镜像删除拒绝重试', () => throws(() => validateSync({ ...base, delete_extra: true, dry_run: true, retries: 1 }), /foreground execution and no retries/))
check('镜像删除拒绝多主机', () => throws(() => validateSync({ ...base, hosts: ['a', 'b'], delete_extra: true, dry_run: true }), /one host/))
check('镜像预览允许', () => validateSync({ ...base, delete_extra: true, dry_run: true }) === undefined)
check('镜像确认允许', () => validateSync({ ...base, delete_extra: true, confirm_delete: 'token' }) === undefined)
check('rsync 远端必须是绝对 POSIX 路径', () => throws(() => validateSync({ ...base, remote: 'srv/app' }), /absolute POSIX remote path/))
check('rsync 拒绝远端点组件', () => throws(() => validateSync({ ...base, remote: '/srv/../etc' }), /absolute POSIX remote path/))
check('rsync 单文件拒绝远端尾斜杠', () => throws(() => validateSync({ ...base, recursive: false, local: './a', remote: '/srv/a/' }), /exact filenames/))
check('rsync 拒绝本地通配符', () => throws(() => validateSync({ ...base, local: './*.txt' }), /without wildcards/))
check('rsync 限速最小 9 KiB 以下被拒', () => throws(() => validateSync({ ...base, limit_kbps: 8 }), /at least 9/))
check('同步字段带删除确认说明', () => syncFields.confirm_delete.description.includes('dry_run=false'))

// —— Windows SSH 运行时配对 ——
const msysRsync = 'C:\\msys64\\usr\\bin\\rsync.exe'
const msysSsh = 'C:\\msys64\\usr\\bin\\ssh.exe'
check('未显式配置 SSH 时自动选同目录 ssh.exe', () => assert.equal(pairedSshExecutable({ rsyncExecutable: msysRsync }, 'ssh', (path) => path === msysSsh), msysSsh))
check('绝不覆盖显式配置的 SSH', () => assert.equal(pairedSshExecutable({ rsyncExecutable: msysRsync, sshExecutable: 'ssh' }, 'ssh', () => true), 'ssh'))
check('显式自定义 SSH 保持不变', () => assert.equal(pairedSshExecutable({ rsyncExecutable: msysRsync, sshExecutable: 'C:\\OpenSSH\\ssh.exe' }, 'C:\\OpenSSH\\ssh.exe', () => true), 'C:\\OpenSSH\\ssh.exe'))
check('同目录缺少 ssh.exe 时给出可操作错误', () => throws(() => pairedSshExecutable({ rsyncExecutable: msysRsync }, 'ssh', () => false), /No ssh\.exe was found alongside rsyncExecutable/))
check('仅给命令名时沿用调用方选择', () => assert.equal(pairedSshExecutable({ rsyncExecutable: 'rsync' }, 'ssh', () => true), 'ssh'))
check('未配置 rsyncExecutable 时沿用调用方选择', () => assert.equal(pairedSshExecutable({}, 'C:\\Windows\\System32\\OpenSSH\\ssh.exe', () => true), 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'))

// —— rsync 命令行构造 ——
const record = { alias: 'lab', host: 'lab.example.org', port: 2222, username: 'alice', auth: { type: 'password' }, hostKeyPolicy: 'accept-new', updatedAt: '2026-12-26T00:00:00Z' }
const connection = { record, sshExecutable: msysSsh, bindAddress: '127.0.0.1' }
const built = buildSyncArgs(connection, { direction: 'upload', local: 'C:\\Work Dir\\dist', remote: '/srv/app', recursive: true, checksum: true, conflict: 'skip_newer', resume: true, delete_extra: true, limit_kbps: 100, exclude: ['.git/', 'my logs/*.log'] }, 'C:\\Work Dir\\dist', 'msys')
check('MSYS 使用原生风格 rsync 路径', () => assert.equal(built.paths[0], '/c/Work Dir/dist/'))
check('远程目录参数保留末尾斜杠', () => assert.equal(built.paths[1], 'lab.example.org:/srv/app/'))
check('保持二进制安全与增量基础参数', () => assert.ok(['-s', '--times', '--no-whole-file', '--mkpath', '--itemize-changes', '--outbuf=L', '--out-format=%i %n%L'].every((flag) => has(built.flags, flag))))
check('递归校验与冲突策略', () => assert.ok(['--recursive', '--checksum', '--update', '--delete-after', '--bwlimit=12'].every((flag) => has(built.flags, flag))))
check('保留断点目录且不参与复制', () => assert.ok(has(built.flags, '--partial-dir=.dsh-rsync-partial') && has(built.flags, '--exclude=.dsh-rsync-partial/')))
check('排除模式原样传递', () => assert.ok(has(built.flags, '--exclude=.git/') && has(built.flags, '--exclude=my logs/*.log')))
const rsh = built.flags.find((flag) => flag.startsWith('--rsh='))?.slice(6) ?? ''
check('MSYS 配套 ssh.exe 以 /c 路径传给 rsync', () => assert.ok(rsh.startsWith("'/c/msys64/usr/bin/ssh.exe'"), rsh))
check('内层 SSH 使用指定源地址、端口和账户', () => assert.ok(rsh.includes("'-b' '127.0.0.1' '-p' '2222' '-l' 'alice' '--'"), rsh))
check('禁用本地命令和额外转发', () => assert.ok(rsh.includes("'-T' '-o' 'ClearAllForwardings=yes' '-o' 'PermitLocalCommand=no' '-o' 'RemoteCommand=none'"), rsh))

const cygwin = buildSyncArgs({ ...connection, sshExecutable: 'ssh', bindAddress: undefined }, { direction: 'download', local: 'D:\\data\\a.txt', remote: '/srv/a.txt' }, 'D:\\data\\a.txt', 'cygwin')
check('Cygwin 使用 /cygdrive 路径', () => assert.equal(cygwin.paths[0], 'lab.example.org:/srv/a.txt'))
check('下载本地路径排在远程之后', () => assert.equal(cygwin.paths[1], '/cygdrive/d/data/a.txt'))
check('默认 ssh 映射到 Windows 系统 OpenSSH', () => assert.ok(cygwin.flags.some((flag) => flag.includes('/OpenSSH/ssh.exe')), cygwin.flags.find((flag) => flag.startsWith('--rsh='))))
check('单文件不追加递归/校验等标志', () => assert.ok(!has(cygwin.flags, '--recursive') && !has(cygwin.flags, '--checksum') && !has(cygwin.flags, '--delete-after')))

const skipExisting = buildSyncArgs(connection, { ...base, local: 'C:\\d', conflict: 'skip_existing', delete_extra: false }, 'C:\\d', 'msys')
check('跳过已存在文件策略', () => assert.ok(has(skipExisting.flags, '--ignore-existing') && !has(skipExisting.flags, '--delete-after')))
const ipv6 = buildSyncArgs({ ...connection, record: { ...record, host: '2001:db8::1' } }, { ...base, local: 'C:\\d', remote: '/srv/app/' }, 'C:\\d', 'msys')
check('IPv6 主机使用方括号', () => assert.equal(ipv6.paths[1], '[2001:db8::1]:/srv/app/'))
check('拒绝带空格的非法主机', () => throws(() => buildSyncArgs({ ...connection, record: { ...record, host: 'lab; echo bad' } }, { ...base, local: 'C:\\d' }, 'C:\\d', 'msys'), /Invalid rsync SSH host/))
check('拒绝相对本地路径', () => throws(() => buildSyncArgs(connection, { ...base, local: 'dist' }, 'dist', 'msys'), /absolute Windows drive path/))
check('拒绝含冒号的本地路径部分', () => throws(() => buildSyncArgs(connection, { ...base, local: 'C:\\bad:dir' }, 'C:\\bad:dir', 'msys'), /absolute Windows drive path/))

// —— 外部认证安全边界 ——
for (const type of ['keyboard-interactive', 'fido', 'gssapi']) {
  check(`${type} 强制严格主机指纹`, () => {
    throws(() => connectionOptions({ record: { hostKeyPolicy: 'accept-new', auth: { type } } }), /requires a trusted host key and strict checking/)
    const options = connectionOptions({ record: { hostKeyPolicy: 'strict', auth: { type } }, sshConfigFile: 'C:\\Users\\alice\\.ssh\\config', knownHostsPath: 'C:\\kh' })
    assert.equal(optionValue(options, 'StrictHostKeyChecking'), 'yes')
    assert.ok(has(options, 'ControlPath=none') && options.includes('none'), options.join(' '))
  })
}
check('普通口令认证仍可使用 accept-new', () => assert.equal(optionValue(connectionOptions({ record: { hostKeyPolicy: 'accept-new', auth: { type: 'password' } }, knownHostsPath: 'C:\\kh' }), 'StrictHostKeyChecking'), 'accept-new'))
check('键盘交互不自动回退为口令认证', () => {
  const options = authOptions({ type: 'keyboard-interactive' })
  assert.equal(optionValue(options, 'BatchMode'), 'no')
  assert.equal(optionValue(options, 'PreferredAuthentications'), 'keyboard-interactive')
  assert.equal(optionValue(options, 'KbdInteractiveAuthentication'), 'yes')
  assert.equal(optionValue(options, 'PasswordAuthentication'), 'no')
  assert.equal(optionValue(options, 'PubkeyAuthentication'), 'no')
})
check('FIDO 仅允许 SK 公钥算法', () => {
  const options = authOptions({ type: 'fido' })
  assert.equal(optionValue(options, 'BatchMode'), 'yes')
  assert.equal(optionValue(options, 'PreferredAuthentications'), 'publickey')
  assert.deepEqual(optionValue(options, 'PubkeyAcceptedAlgorithms').split(','), ['sk-ssh-ed25519@openssh.com', 'sk-ecdsa-sha2-nistp256@openssh.com'])
})
check('GSSAPI 不委托凭据', () => {
  const options = authOptions({ type: 'gssapi' })
  assert.equal(optionValue(options, 'BatchMode'), 'yes')
  assert.equal(optionValue(options, 'PreferredAuthentications'), 'gssapi-with-mic')
  assert.equal(optionValue(options, 'GSSAPIAuthentication'), 'yes')
  assert.equal(optionValue(options, 'GSSAPIDelegateCredentials'), 'no')
})
check('键盘交互无受信助手时禁止外部 Askpass', () => assert.deepEqual(sshEnvironment({ alias: 'lab', auth: { type: 'keyboard-interactive' } }, 'C:\\askpass.cmd', 'secret'), { SSH_ASKPASS_REQUIRE: 'never' }))
check('键盘交互只把受信助手传给 OpenSSH', () => {
  const env = sshEnvironment({ alias: 'lab', auth: { type: 'keyboard-interactive' }, [promptHelper]: 'C:\\Tools\\askpass.exe' }, 'C:\\askpass.cmd', 'secret')
  assert.deepEqual(env, { SSH_ASKPASS: 'C:\\Tools\\askpass.exe', SSH_ASKPASS_REQUIRE: 'force', DSH_SSH_ALIAS: 'lab' })
})
check('键盘交互禁止作为跳板', () => throws(() => sshEnvironment({ alias: 'lab', auth: { type: 'keyboard-interactive' }, [jumpRoute]: { hops: [] } }, 'x', 'y'), /direct connection/))
check('外部认证目标跳过自动探活', () => assert.equal(manualProbe({ alias: 'lab', auth: { type: 'fido' } }, new Map()), true))
check('普通目标保持自动探活', () => assert.equal(manualProbe({ alias: 'lab', auth: { type: 'agent' } }, new Map()), false))
check('跳板使用外部认证时跳过自动探活', () => {
  const hosts = new Map([['bastion', { alias: 'bastion', host: 'b.example', username: 'ops', port: 22, auth: { type: 'gssapi' } }], ['lab', { alias: 'lab', host: '192.0.2.5', username: 'ops', port: 22, auth: { type: 'agent' }, jump: 'bastion' }]])
  assert.equal(manualProbe(hosts.get('lab'), hosts), true)
})
check('损坏的跳板链不触发自动登录', () => {
  const hosts = new Map([['lab', { alias: 'lab', auth: { type: 'agent' }, jump: 'missing' }]])
  assert.equal(manualProbe(hosts.get('lab'), hosts), true)
})
check('外部认证集合完整', () => assert.deepEqual(externalAuth, ['keyboard-interactive', 'fido', 'gssapi']))

// —— 摘要、上传进度监测 ——
check('POSIX 摘要兼容 shasum 并在缺失时明确报错', () => {
  const command = remoteFileCommand('posix', '/srv/a b.txt', null)
  assert.ok(command.includes('sha256sum') && command.includes('shasum -a 256') && command.includes('Remote SHA-256 requires sha256sum or shasum.'))
  assert.ok(command.includes("f='/srv/a b.txt'"))
})
check('POSIX 最终校验不依赖 wc/head', () => {
  const command = remoteFileCommand('posix', '/srv/a.txt')
  assert.ok(command.includes("hash_file < '/srv/a.txt'") && !command.includes('wc -c <'))
})
check('续传校验保留文件大小和前缀摘要', () => {
  const command = remoteFileCommand('posix', '/srv/a.txt', 3)
  assert.ok(command.includes('wc -c < "$f"') && command.includes("head -c 3 < \"$f\" | hash_file") && command.includes("${digest%% *}"))
})
check('上传进度使用独立标签', () => {
  assert.match(progressLine(25, 0, 1000, 100, 'remote'), /^remote 25 B · 25\.0% · 25 B\/s · ETA 3s\n$/)
  assert.match(progressLine(25, 10, 1000, 100, 'upload'), /^upload 25 B · 25\.0% · 15 B\/s · ETA 5s\n$/)
})

const temp = await mkdtemp(join(tmpdir(), 'dsh-rsync-unit-'))
try {
  const local = join(temp, 'upload.bin')
  await writeFile(local, '0123456789', 'utf8')
  await checkAsync('远程采样失败不阻断上传并输出最终进度', async () => {
    const output = []
    const result = await watchUpload({ local, offset: 0, onData: (line, channel) => output.push([channel, line]), monitor: async () => { throw new Error('stat unavailable') } }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1050))
      return { exitCode: 0, stdout: '', stderr: '' }
    })
    assert.equal(result.exitCode, 0)
    assert.ok(output.some(([channel, line]) => channel === 'stderr' && line.includes('Remote size unavailable. Upload continues.')), JSON.stringify(output))
    assert.ok(output.some(([channel, line]) => channel === 'stdout' && line.startsWith('upload 10 B · 100.0%')), JSON.stringify(output))
  })
  let releaseMonitor
  const monitorReady = new Promise((resolve) => { releaseMonitor = resolve })
  let finishMonitor
  const monitorGate = new Promise((resolve) => { finishMonitor = resolve })
  await checkAsync('长上传显示远端估算进度并在结束时补齐 100%', async () => {
    const output = []
    const pending = watchUpload({ local, offset: 0, onData: (line, channel) => output.push([channel, line]), monitor: async (_signal, onData) => {
      onData('noise\r\nDSH-SIZE 2\r\nDSH-SIZE 2\r\nDSH-', 'stdout')
      onData('SIZE 5\r\nDSH-SIZE 10\r\nDSH-SIZE 7\r\n', 'stdout')
      releaseMonitor()
      await monitorGate
    } }, async () => {
      await monitorReady
      finishMonitor()
      await new Promise((resolve) => setTimeout(resolve, 10))
      return { exitCode: 0, stdout: '', stderr: '' }
    })
    assert.equal((await pending).exitCode, 0)
    const progress = output.filter(([channel, line]) => channel === 'stdout' && line.startsWith('remote ')).map(([, line]) => line)
    assert.ok(progress.some((line) => line.startsWith('remote 2 B · 20.0%')), JSON.stringify(output))
    assert.ok(progress.some((line) => line.startsWith('remote 5 B · 50.0%')), JSON.stringify(output))
    assert.ok(!progress.some((line) => line.includes('10 B') || line.includes('999 B')), JSON.stringify(output))
    assert.ok(output.some(([channel, line]) => channel === 'stdout' && line.startsWith('upload 10 B · 100.0%')), JSON.stringify(output))
  })
  await checkAsync('复制失败不伪报上传完成', async () => {
    const output = []
    const result = await watchUpload({ local, offset: 0, onData: (line) => output.push(line), monitor: async (_signal) => {} }, async () => ({ exitCode: 1, stdout: '', stderr: 'network failed' }))
    assert.equal(result.exitCode, 1)
    assert.ok(!output.some((line) => line.startsWith('upload ')), JSON.stringify(output))
  })
} finally {
  await rm(temp, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`✖ rsync-unit: ${failures.length} 项失败 / ${passed + failures.length} 项`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`✔ rsync-unit: ${passed} 项全部通过`)
