/**
 * 单元回归：shell 翻译、八进制转义解码与失败归因。不需要真实主机。
 * 运行：node test/diagnose.mjs
 */
import { decodeOctalEscapes, diagnose, resolveShellInvocation } from '../lib/ssh.js'

let passed = 0
const failures = []

function check(name, condition, detail) {
  if (condition) {
    passed += 1
    return
  }
  failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

const notesFor = (stderr, timedOut = false, target = {}) => diagnose(
  { stderr, timedOut, exitCode: timedOut ? null : 255 },
  { port: 22, timeoutMs: 1000, ...target },
).join('\n')

for (const message of ['Connection timed out during banner exchange', 'banner exchange: Connection timed out']) {
  const advice = notesFor(message)
  check('TCP 成功但缺少 SSH banner', /SSH banner/.test(advice) && /ARP/.test(advice) && !advice.includes('网络不可达'), advice)
}
check('普通超时不能断言缺少 SSH banner', !notesFor('Connection timed out').includes('SSH banner'))

// —— shell 翻译 ——
// POSIX：argv 里只有固定的 `eval "$(cat)"`，命令文本经 stdin 传入；
// 因此远程 ps 看不到命令文本，`pkill -f` 也不会再匹配到承载它的 shell。
const bashInv = resolveShellInvocation(undefined, 'echo hi\n')
check('shell 默认 bash', bashInv.argv[0] === 'bash' && bashInv.argv[1] === '--norc' && bashInv.argv[2] === '-c', bashInv.argv.join(' '))
check('POSIX argv 只有固定 eval runner', bashInv.argv.at(-1) === "'eval \"$(cat)\"'", bashInv.argv.at(-1))
check('POSIX 命令文本不进 argv', !bashInv.argv.join(' ').includes('echo hi'), bashInv.argv.join(' '))
check('POSIX 命令经 stdin 传入', bashInv.mode === 'stdin-eval' && bashInv.input === 'echo hi\n', JSON.stringify({ mode: bashInv.mode, input: bashInv.input }))
check('POSIX 登录 shell 走 -l -c', resolveShellInvocation(undefined, 'id\n', { login: true }).remoteShell === 'bash -l -c')
check('POSIX sudo wrap 把 sudo -n 前置到外层', resolveShellInvocation(undefined, 'id\n', { sudoWrap: true }).remoteShell === 'sudo -n bash --norc -c')
check('shell /bin/sh', resolveShellInvocation('/bin/sh', 'echo hi\n').argv[0] === '/bin/sh')
check('shell 自定义路径', resolveShellInvocation('/usr/bin/zsh', 'echo hi\n').argv[0] === '/usr/bin/zsh')
// cmd / PowerShell 仍走原生参数。
const cmdInv = resolveShellInvocation('cmd', 'dir')
check('shell cmd', resolveShellInvocation('cmd', '').argv.join(' ') === 'cmd.exe /Q /D', resolveShellInvocation('cmd', '').argv.join(' '))
check('shell cmd.exe', resolveShellInvocation('cmd.exe', '').argv.join(' ') === 'cmd.exe /Q /D')
check('shell cmd 带脚本走 /Q /D /C', cmdInv.argv.slice(0, 4).join(' ') === 'cmd.exe /Q /D /C', cmdInv.argv.join(' '))
check('shell cmd 脚本作为单个参数', cmdInv.argv[4] === 'dir', JSON.stringify(cmdInv.argv))
check('shell powershell', resolveShellInvocation('powershell', '').argv.join(' ').startsWith('powershell -NoProfile'), resolveShellInvocation('powershell', '').argv.join(' '))
check('shell pwsh', resolveShellInvocation('pwsh', '').argv.join(' ').startsWith('pwsh -NoProfile'))

// —— 八进制转义解码 ——
const escaped = String.raw`E:\\ai project\\\346\223\215\344\275\234\\id_rsa`
check('八进制还原中文', decodeOctalEscapes(escaped).includes('操作'), JSON.stringify(decodeOctalEscapes(escaped)))
const asciiPath = String.raw`C:\Windows\System32\cmd.exe`
check('八进制不动纯 ASCII', decodeOctalEscapes(asciiPath) === asciiPath)
check('八进制不动可打印转义', decodeOctalEscapes(String.raw`\101\102`) === String.raw`\101\102`)
check('八进制无转义原样', decodeOctalEscapes('plain text') === 'plain text')

// —— 本地密钥问题必须最优先 ——
const keyPermission = notesFor(
  'Warning: UNPROTECTED PRIVATE KEY FILE!\n'
  + "Permissions for 'C:\\x\\id_rsa' are too open.\n"
  + 'This private key will be ignored.\n'
  + 'root@host: Permission denied (publickey,password).',
)
check('归因 私钥权限最优先', keyPermission.split('\n')[0].includes('权限过宽'), keyPermission)
check('归因 私钥权限不误报口令', !keyPermission.includes('账号或口令不正确'))

const pubAsKey = notesFor('Load key "C:\\x\\id_rsa.pub": invalid format\nroot@host: Permission denied (publickey).')
check('归因 误用公钥', pubAsKey.includes('公钥'), pubAsKey)

// 本地密钥根本没被加载时，不应再对服务器侧下公钥结论（真实环境踩到过）。
const keyUnloaded = notesFor(
  'WARNING: UNPROTECTED PRIVATE KEY FILE!\n'
  + "Permissions for 'C:\\x\\id_rsa' are too open.\n"
  + 'This private key will be ignored.\n'
  + 'user@192.0.2.10: Permission denied (publickey,keyboard-interactive).',
  false,
  { authType: 'key' },
)
check('归因 本地密钥未加载时不误判服务器公钥', !keyUnloaded.includes('administrators_authorized_keys'), keyUnloaded)

// —— 服务器侧：区分“列举认证方式”与“公钥被拒” ——
const multiMethod = notesFor(
  'user@192.0.2.11: Permission denied (publickey,password,keyboard-interactive).',
  false,
  { authType: 'password' },
)
check('归因 多方式被拒不误报公钥', !multiMethod.includes('administrators_authorized_keys'), multiMethod)
check('归因 多方式被拒落到认证失败', multiMethod.includes('账号或口令不正确'), multiMethod)

const publickeyOnly = notesFor('root@192.0.2.10: Permission denied (publickey).', false, { authType: 'password' })
check('归因 仅 publickey 判为公钥未装', publickeyOnly.includes('administrators_authorized_keys'), publickeyOnly)

const keyDenied = notesFor(
  'user@192.0.2.10: Permission denied (publickey,keyboard-interactive).',
  false,
  { authType: 'key' },
)
check('归因 密钥认证被拒判为公钥未装', keyDenied.includes('administrators_authorized_keys'), keyDenied)

const wrongPassword = notesFor('root@192.0.2.10: Permission denied, please try again.')
check('归因 口令错误', wrongPassword.includes('账号或口令不正确'), wrongPassword)

const tooMany = notesFor('Received disconnect from 192.0.2.10: Too many authentication failures')
check('归因 尝试次数过多', tooMany.includes('IdentitiesOnly'), tooMany)

// —— 传输层 ——
const bindFailure = notesFor(
  'bind 203.0.113.7: Unknown error\nssh: connect to host 192.0.2.11 port 22: failure',
  false,
  { bindAddress: '203.0.113.7' },
)
check('归因 源地址在本机不可用', bindFailure.includes('源地址在本机不可用'), bindFailure)

const refused = notesFor('ssh: connect to host 192.0.2.10 port 2222: Connection refused')
check('归因 端口拒绝', refused.includes('拒绝连接'), refused)

const unroutable = notesFor('ssh: connect to host 192.0.2.10 port 22: Network is unreachable', false, { bindAddress: '192.0.2.150' })
check('归因 网络不可达带上源地址', unroutable.includes('192.0.2.150'), unroutable)

const reset = notesFor('kex_exchange_identification: Connection closed by remote host')
check('归因 握手被切断', reset.includes('防火墙'), reset)

const changed = notesFor('@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@')
check('归因 主机密钥变更', changed.includes('known_hosts'), changed)

const missingShell = notesFor('bash: line 1: cmd.exe: command not found')
check('归因 缺少 shell 指向 cmd/powershell', missingShell.includes('powershell'), missingShell)

// —— 单项系统信息采集命令缺失不等于远端 shell 缺失或认证失败 ——
for (const stderr of [
  'ash: eval: line 0: hostname: not found',
  'bash: line 1: hostname: command not found',
  'sh: df: not found',
  'zsh: command not found: free',
]) {
  const advice = notesFor(stderr)
  check('单项命令缺失不误报缺少 shell: ' + stderr, !advice.includes('缺少指定的 shell'), advice)
  check('单项命令缺失不误报认证失败: ' + stderr, !advice.includes('账号或口令不正确') && !advice.includes('认证失败'), advice)
}
const missingAsh = notesFor('bash: line 1: ash: command not found')
check('归因 缺少 ash 仍提示 shell 缺失', missingAsh.includes('缺少指定的 shell'), missingAsh)
check('归因 口令失败仍提示认证失败', wrongPassword.includes('认证失败'), wrongPassword)

// —— sudo 未取到口令：本地问题，不是认证失败 ——
const sudoNoTty = notesFor(
  "sudo: a terminal is required to read the password; either use ssh's -t option or configure an askpass helper\nsudo: 需要密码",
  false,
  { authType: 'password' },
)
check('归因 sudo 未取到口令', sudoNoTty.includes('sudo 没有取到口令'), sudoNoTty)
check('归因 sudo 指出管道退出码陷阱', sudoNoTty.includes('退出码取决于管道最后一段'), sudoNoTty)
check('归因 sudo 建议 sudo:true', sudoNoTty.includes('sudo: true'), sudoNoTty)

const timedOut = notesFor('', true)
check('归因 超时指向后台执行', timedOut.includes('run_in_background'), timedOut)

// —— 账户锁定：Windows OpenSSH 对锁定账户直接断开，伪装成网络故障 ——
const resetLooksLikeLock = notesFor('ssh: connect to host 192.0.2.10 port 22: Connection reset by peer')
check('归因 连接重置提示账户锁定', resetLooksLikeLock.includes('账户已被锁定'), resetLooksLikeLock)
check('归因 连接重置给出检查命令', resetLooksLikeLock.includes('net user') || resetLooksLikeLock.includes('faillock'), resetLooksLikeLock)
check('归因 连接重置不会只归因防火墙', !/^\s*连接在握手阶段被对端关闭：通常是防火墙/.test(resetLooksLikeLock), resetLooksLikeLock)

const explicitLock = notesFor('Permission denied (publickey,password). Account active Locked')
check('归因 明确锁定文案被识别', explicitLock.includes('账户已被锁定'), explicitLock)
check('归因 明确锁定说明密钥同样无效', explicitLock.includes('任何凭据'), explicitLock)

// 普通认证失败不应误报锁定：否则每次密码错都会被引向账户状态。
const plainDenied = notesFor('kxfz@192.0.2.10: Permission denied (publickey,password)', false, { authType: 'password' })
check('归因 普通认证失败不误报锁定', !plainDenied.includes('账户已被锁定'), plainDenied)

console.log(`${passed} 项通过，${failures.length} 项失败`)
for (const failure of failures) console.error(`FAIL: ${failure}`)
if (failures.length > 0) process.exit(1)
console.log('全部通过')
