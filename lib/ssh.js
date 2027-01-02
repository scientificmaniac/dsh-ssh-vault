/**
 * OpenSSH 驱动 —— 让模型可以通过别名调用本机 `ssh` / `scp`，而口令从不出现在命令行。
 *
 * 密码注入原理：Windows OpenSSH 9.x 支持 `SSH_ASKPASS_REQUIRE=force`，
 * 在没有终端时改用 `SSH_ASKPASS` 指定的辅助程序索取口令。我们生成一个
 * `.cmd` 包装器，由它以 Node 模式启动辅助脚本，脚本把口令写到标准输出。
 * 口令仅存在于本次 `ssh` 子进程的环境变量中，既不落盘也不进入命令行。
 *
 * @module dsh-ssh-vault/ssh
 */

import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { certificateOption, externalAuth } from './hosts.js'
import { parseProbeOutput } from './remote-os.js'
import { copyWithRetry, fileHash, watchUpload } from './transfer.js'
import { t } from './i18n.js'

/** 生成 askpass 辅助脚本时使用的文件基名。 */
const ASKPASS_JS = 'askpass.js'
const ASKPASS_CMD = 'askpass.cmd'

/** Windows 的退出码是 32 位无符号数：超过 2^31-1 的值其实是负数。 */
const UINT32 = 0x100000000
const INT32_MAX = 0x7fffffff

/**
 * 把 Node 在 Windows 上给出的退出码还原成有符号 32 位整数。
 *
 * Windows 的进程退出码是 DWORD（无符号 32 位），而远端 sshd 把 `-1` 之类的状态原样
 * 回传时，本地 ssh.exe 就以 0xFFFFFFFF 退出；Node 照抄这个无符号值，于是结果里出现
 * `4294967295` 这种看起来像「巨大错误码」的数字。它其实就是 -1。
 *
 * @param code - Node `close` 事件给出的退出码。
 * @returns 归一化后的退出码；`null` 保持 `null`。
 */
export function normalizeExitCode(code) {
  if (typeof code !== 'number' || Number.isNaN(code)) return code ?? null
  return code > INT32_MAX ? code - UINT32 : code
}

/**
 * 在保险库目录中准备好 askpass 辅助脚本（内容固定、不含任何机密）。
 * @param dir - 保险库目录。
 * @returns `.cmd` 包装器的绝对路径，供 `SSH_ASKPASS` 使用。
 */
export async function ensureAskpass(dir) {
  const jsPath = path.join(dir, ASKPASS_JS)
  const cmdPath = path.join(dir, ASKPASS_CMD)
  await writeFile(
    jsPath,
    '// 由 ssh 以 askpass 身份调用：把本次连接的口令写到标准输出。\n'
    + 'process.stdout.write(process.env.DSH_SSH_ASKPASS_SECRET ?? "");\n',
    'utf8',
  )
  // 以 Node 模式启动宿主可执行文件；路径中的 % 需要在批处理中转义。
  const exe = /[^\x20-\x7e]/.test(process.execPath) ? '%DSH_SSH_NODE%' : process.execPath.replace(/%/g, '%%')
  const cmd = [
    '@echo off',
    'setlocal',
    'set ELECTRON_RUN_AS_NODE=1',
    `"${exe}" "%~dp0${ASKPASS_JS}"`,
    '',
  ].join('\r\n')
  await writeFile(cmdPath, cmd, 'ascii')
  return cmdPath
}

/**
 * PowerShell 的错误流压平器。
 *
 * `powershell.exe` 在输出被重定向时会把 error 流序列化成 CLIXML 写进 stderr——连脚本源码
 * 都被当成错误上下文回显，真正的错误信息淹没在一大段 XML 里。`-OutputFormat` 只作用于
 * stdout，压不住它。所以脚本内部就把 error 流并进 stdout，再用这个过滤器把 ErrorRecord
 * 压成一行 `[error] 消息`，避免 CategoryInfo 之类的框架细节。
 */
const POWERSHELL_ERROR_FILTER = 'ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) '
  + '{ "[error] " + $_.Exception.Message } else { $_ } }'

/**
 * 支持 `-l` 的 POSIX 登录 shell 白名单。
 *
 * 这里刻意不收录 `sh` / `dash` / `ash`：它们不认 `-l`，加上去只会让远端直接报
 * “invalid option”。对它们 `login_shell` 不生效（与旧实现一致）。
 */
const LOGIN_SHELLS = new Set(['bash', 'zsh', 'ksh', 'ksh93', 'mksh'])

/**
 * POSIX 的「stdin + eval」执行器。
 *
 * 为什么不把脚本直接交给 `bash -c '<script>'`：
 * - 命令文本会进入承载 shell 的 argv，`pkill -f` / `pgrep -f` / `ps aux | grep <词>`
 *   会匹配到 shell 自己，把会话杀掉；这是执行模型的副作用，用户无从提前预料。
 * - `sudoMode: "prime"` 的口令就写在脚本里，也会随之进入远端 `ps`。
 * - 命令长度受单个 argv 上限约束。
 *
 * 也不直接把脚本从 stdin 喂给 `bash -s`：脚本本身就是 stdin 时，命令里任何读 stdin
 * 的动作（`head` / `cat` / `read`）都会把后续脚本行吃掉，命令会静默地少执行几行。
 *
 * 做法：外层 argv 只放**固定**的 `eval "$(cat)"`（不含任何用户文本），用户脚本经
 * ssh 的 stdin 传进去，由 `cat` 一次性读到 EOF 后再 `eval`。于是：
 * - argv / 远端的 `ps` 里只有固定字符串；
 * - 脚本执行时 stdin 已在 EOF，命令读 stdin 的行为与旧的 `-c` 完全一致；
 * - `$0`、`$$`、退出码、`set -e`、heredoc、后台任务都与 `-c` 一致；
 * - 不落盘，不需要临时文件与清理。
 *
 * `sudoMode: "wrap"` 时把 `sudo -n` 前置到外层 argv：sudo 不读 stdin（`-n`），
 * 脚本照旧由 root 的 shell 通过 `eval "$(cat)"` 执行，命令文本仍不进 argv。
 *
 * @param shell - 主机记录里的 shell。
 * @param options - 是否登录 shell、是否以 `sudo -n` 执行。
 * @returns 外层 argv 与可回显的说明。
 */
function buildPosixEvalArgv(shell, { login = false, sudoWrap = false } = {}) {
  const name = primaryShell(shell)
  const base = name.toLowerCase().split('/').pop() ?? name.toLowerCase()
  // 登录 shell 与 --norc 的取舍与旧实现一致：bash 默认关掉 ~/.bashrc（RHEL/CentOS 的
  // SSH_SOURCE_BASHRC 补丁会让非交互 bash 也 source 它）；sh/dash/ash 不认 -l。
  const flags = login && LOGIN_SHELLS.has(base) ? ['-l'] : (base === 'bash' ? ['--norc'] : [])
  const argv = [
    ...(sudoWrap ? ['sudo', '-n'] : []),
    name,
    ...flags,
    '-c',
    shellQuote('eval "$(cat)"'),
  ]
  return {
    argv,
    remoteShell: `${sudoWrap ? 'sudo -n ' : ''}${name}${flags.length > 0 ? ` ${flags.join(' ')}` : ''} -c`,
  }
}

/**
 * 构造 PowerShell 的 `-EncodedCommand` 调用。
 *
 * `-Command -` 是从标准输入逐行读取的，here-string（`@'…'@`）、`foreach (…) {…}` 这类
 * 多行块会在读的过程中被拆散——拆散后产生的语法错误不会以非零退出码回传，于是整条命令
 * 看起来"执行了但什么都没发生"。`-EncodedCommand` 把整段脚本作为 Base64(UTF-16LE) 参数
 * 一次传过去，由 PowerShell 一次性解析，没有 stdin 依赖。
 *
 * @param name - PowerShell 可执行文件。
 * @param script - 要执行的脚本。
 * @returns 远端 argv。
 */
function powershellArgv(name, script) {
  // 脚本头部：固定输出编码（否则非 ASCII 变乱码）、关掉进度偏好。
  const head = '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8\n'
    + '$ProgressPreference="SilentlyContinue"\n'
  const body = script.endsWith('\n') || script.length === 0 ? script : `${script}\n`
  // **在脚本内部把 error 流并入 stdout**。powershell.exe 在输出被重定向时会把 error 流
  // 序列化成 CLIXML 写到 stderr，连脚本源码都被当成错误上下文回显；-OutputFormat 只管
  // stdout，压不住它。合并之后这条路径就不再被触发，Out-String -Stream 同时保住对象的
  // 常规文本形态，不至于让 Get-Process 之类变成一行类型名。
  const wrapped = `${head}& {\n${body}} 2>&1 | ${POWERSHELL_ERROR_FILTER} | Out-String -Stream\n`
  const encoded = Buffer.from(wrapped, 'utf16le').toString('base64')
  return [name, '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded]
}

/**
 * 决定一次远端调用实际怎么把脚本送过去。
 *
 * 把「拼 argv」与「写 stdin」放在同一处判断，避免 `buildSshArgs` 与 `runRemote`
 * 各算一次得出不一致的结论。POSIX 目标返回的 `input` 是用户脚本，会被写入 ssh 的
 * stdin，由远端固定的 `eval "$(cat)"` 执行——远端 argv 里没有命令文本。
 *
 * @param shell - 主机记录里的 shell 字段。
 * @param script - 完整脚本（已包含 sudo 前置等）。
 * @param options - 登录 shell 与 sudo 包装选项。
 * @returns 远端 argv、需要写入 stdin 的文本（无则 `undefined`）、以及可回显的说明。
 */
export function resolveShellInvocation(shell, script, { login = false, sudoWrap = false } = {}) {
  const kind = shellKind(shell)
  const name = primaryShell(shell)
  if (kind === 'cmd') {
    // `cmd.exe /Q /D /C <script>`：脚本在参数里，stdin 不参与。cmd 没有「从 stdin 读
    // 脚本、又不显示 banner」的模式；不带 /C 会进交互模式，banner 与提示符混进 stdout。
    const argv = script.length > 0 ? ['cmd.exe', '/Q', '/D', '/C', script] : ['cmd.exe', '/Q', '/D']
    const useArgument = script.length > 0
    return {
      argv,
      input: useArgument ? undefined : script,
      remoteShell: useArgument ? `${name} /Q /D /C` : `${name} (stdin)`,
      mode: useArgument ? 'argument' : 'stdin',
    }
  }
  if (kind === 'powershell') {
    return { argv: powershellArgv(name, script), input: undefined, remoteShell: `${name} (encoded)`, mode: 'encoded' }
  }
  // 没有脚本（只构造连接 argv，例如探测/测试）时退回 `-s`，不生成空的 eval 调用。
  if (script.length === 0) {
    return { argv: [name, '-s'], input: '', remoteShell: `${name} -s`, mode: 'stdin' }
  }
  const invocation = buildPosixEvalArgv(shell, { login, sudoWrap })
  return {
    argv: invocation.argv,
    input: script,
    remoteShell: invocation.remoteShell,
    mode: 'stdin-eval',
  }
}

/**
 * 把 `##key##value` 形式的探测输出拆成键值表。
 *
 * 必须先归一化换行：PowerShell / cmd 的输出是 CRLF，而 JS 正则里的 `.` **不匹配 `\r`**，
 * 于是 `^##key##(.*)$` 在 Windows 目标上永远匹配不上，facts 会静默变成空表——探针明明
 * 输出了全部信息，插件却只显示一行标题。
 *
 * @param stdout - 远端标准输出。
 * @returns 键值映射。
 */
export function parseProbeFacts(stdout) {
  return parseProbeOutput(stdout).facts
}

/**
 * 远端 shell 是否从标准输入读取脚本。
 *
 * PowerShell 走 `-EncodedCommand`，脚本已经在参数里了；再往 stdin 写内容不会被执行，
 * 只会被当成输入残留。
 *
 * @param shell - 主机记录里的 shell 字段。
 * @returns PowerShell 目标返回 false。
 */
export function shellReadsStdin(shell) {
  return shellKind(shell) !== 'powershell'
}

/**
 * 把主机记录的 `shell` 字段拆成列表。
 *
 * 设置界面里允许用逗号声明多个终端，例如 `powershell,cmd`：同一个 Windows 主机既能用
 * PowerShell 跑结构化命令，也能用 cmd 跑只有 cmd 才认的老工具。中英文逗号都认
 * （中文输入法下打出来的是全角「，」）。
 *
 * @param shell - 主机记录里的 shell 字段（单值或多值）。
 * @returns 非空 shell 列表；未声明时退回 `['bash']`。
 */
export function parseShellList(shell) {
  const raw = typeof shell === 'string' ? shell : ''
  const parts = raw.split(/[,，]/).map((item) => item.trim()).filter((item) => item.length > 0)
  return parts.length > 0 ? parts : ['bash']
}

/**
 * 取列表里的主 shell（第一个）。
 * @param shell - 主机记录里的 shell 字段。
 * @returns 主 shell 名称。
 */
export function primaryShell(shell) {
  return parseShellList(shell)[0]
}

/**
 * 在声明列表里选出本次实际使用的 shell。
 *
 * 显式指定时必须命中声明列表：cmd 与 PowerShell 的语法没有任何交集，打错一个字母就会
 * 换一套完全不同的执行路径，静默回落只会产生更难查的失败。
 *
 * @param declared - 记录的 shell 字段（可能多值）。
 * @param requested - 本次调用显式指定的 shell；省略时用主 shell。
 * @returns 选中的 shell 名称。
 * @throws 显式指定的 shell 不在声明列表里时。
 */
export function pickShell(declared, requested) {
  const list = parseShellList(declared)
  if (typeof requested !== 'string' || requested.trim().length === 0) return list[0]
  const wanted = requested.trim()
  const found = list.find((item) => item.toLowerCase() === wanted.toLowerCase())
  if (found === undefined) {
    throw new Error(t('err.shellNotDeclared', { requested: wanted, list: list.join(', ') }))
  }
  return found
}

/**
 * 归一化 shell 名称，用于选择探测命令与说明文字。
 * @param shell - 主机记录里的 shell（多值时取主 shell）。
 * @returns `cmd` / `powershell` / `posix` 之一。
 */
export function shellKind(shell) {
  const lower = primaryShell(shell).toLowerCase()
  if (lower === 'cmd' || lower === 'cmd.exe') return 'cmd'
  if (lower.startsWith('powershell') || lower.startsWith('pwsh')) return 'powershell'
  return 'posix'
}

/**
 * 按目标平台的 shell 生成自检命令。
 *
 * Windows 的 cmd 与 PowerShell 不认 `uname` / `id`，因此自检必须换一套命令，
 * 否则在 Windows 目标上探测会永远失败。
 *
 * @param shell - 主机记录里的 shell。
 * @param options.detectOs - 是否读取发行版或详细系统版本。
 * @returns 远端自检脚本。
 */
export function probeCommand(shell, { detectOs = true } = {}) {
  const kind = shellKind(shell)
  if (kind === 'cmd') {
    return 'echo ##identity## %USERNAME%@%COMPUTERNAME%'
      + ' & echo ##kernel## & cmd.exe /d /c ver'
      + ' & echo ##cwd## %CD%'
  }
  if (kind === 'powershell') {
    return 'Write-Output "##identity## $env:USERNAME@$env:COMPUTERNAME";'
      + ' Write-Output "##kernel## $([Environment]::OSVersion.VersionString)";'
      + (detectOs ? ' try { $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop;'
        + ' Write-Output "##os## $($os.Caption)"; Write-Output "##uptime## $((Get-Date) - $os.LastBootUpTime)"'
        + ' } catch { Write-Output "##os##"; cmd.exe /d /c ver };' : '')
      + ' Write-Output "##cwd## $($PWD.Path)"'
  }
  // 仅读取白名单字段，不 source 远端文件。先选一个文件，再解析，避免把两个发行版混在一起。
  const release = `case "$dsh_system" in
  Linux|'')
    if [ -r /etc/os-release ]; then dsh_release_file=/etc/os-release
    elif [ -r /usr/lib/os-release ]; then dsh_release_file=/usr/lib/os-release
    else dsh_release_file=''; fi
    if [ -n "$dsh_release_file" ]; then
      while IFS= read -r dsh_line || [ -n "$dsh_line" ]; do
        case "$dsh_line" in ID=*|ID_LIKE=*|PRETTY_NAME=*|NAME=*) printf '##release##%s\\n' "$dsh_line";; esac
      done < "$dsh_release_file"
    elif [ -r /etc/redhat-release ]; then
      dsh_line=''
      IFS= read -r dsh_line < /etc/redhat-release 2>/dev/null || :
      if [ -n "$dsh_line" ]; then printf '##os##%s\\n' "$dsh_line"; fi
    fi;;
  Darwin)
    if command -v sw_vers >/dev/null 2>&1; then
      dsh_ver=$(sw_vers -productVersion 2>/dev/null) || dsh_ver=''
      if [ -n "$dsh_ver" ]; then printf '##os##macOS %s\\n' "$dsh_ver"; fi
    fi;;
esac 2>/dev/null || :`
  return [
    // identity：OpenWrt/iStoreOS 等 BusyBox 精简系统常没有 hostname，回退读取内核导出的主机名。
    // 所有外部命令先经 command -v 判断，缺失时不产生 not found 噪音，也不影响其余字段。
    "dsh_user=''",
    "if command -v id >/dev/null 2>&1; then dsh_user=$(id -un 2>/dev/null) || dsh_user=''; fi",
    "if [ -z \"$dsh_user\" ] && command -v whoami >/dev/null 2>&1; then dsh_user=$(whoami 2>/dev/null) || dsh_user=''; fi",
    "if [ -z \"$dsh_user\" ]; then dsh_user=${USER:-${LOGNAME:-}}; fi",
    "dsh_host=''",
    "if command -v hostname >/dev/null 2>&1; then dsh_host=$(hostname 2>/dev/null) || dsh_host=''; fi",
    "if [ -z \"$dsh_host\" ] && [ -r /proc/sys/kernel/hostname ]; then IFS= read -r dsh_host < /proc/sys/kernel/hostname 2>/dev/null || :; fi",
    "if [ -z \"$dsh_host\" ] && command -v uname >/dev/null 2>&1; then dsh_host=$(uname -n 2>/dev/null) || dsh_host=''; fi",
    "printf '##identity## %s@%s\\n' \"$dsh_user\" \"$dsh_host\"",
    "dsh_system=''",
    "dsh_kernel=''",
    "if command -v uname >/dev/null 2>&1; then dsh_system=$(uname -s 2>/dev/null) || dsh_system=''; dsh_kernel=$(uname -rm 2>/dev/null) || dsh_kernel=''; fi",
    "if [ -z \"$dsh_kernel\" ] && [ -r /proc/sys/kernel/osrelease ]; then IFS= read -r dsh_kernel < /proc/sys/kernel/osrelease 2>/dev/null || :; if [ -n \"$dsh_kernel\" ] && [ -z \"$dsh_system\" ]; then dsh_system=Linux; fi; fi",
    "printf '##kernel## %s %s\\n' \"$dsh_system\" \"$dsh_kernel\"",
    detectOs ? release : '',
    "dsh_uptime=''",
    "if command -v uptime >/dev/null 2>&1; then dsh_uptime=$(uptime -p 2>/dev/null) || dsh_uptime=''; if [ -z \"$dsh_uptime\" ]; then dsh_uptime=$(uptime 2>/dev/null) || dsh_uptime=''; fi; fi",
    "printf '##uptime## %s\\n' \"$dsh_uptime\"",
    "dsh_cwd=$(pwd 2>/dev/null) || dsh_cwd=''",
    "printf '##cwd## %s\\n' \"$dsh_cwd\"",
    // 单项缺失或失败不改变整条探测脚本的退出状态；用 : 而不是 exit，避免截断追加其后的完整体检脚本。
    ':',
  ].filter(Boolean).join('\n')
}

/**
 * 还原 OpenSSH 用 vis 风格八进制转义写出的非 ASCII 路径。
 *
 * ssh 客户端会把错误信息里的中文路径写成 `\346\223\215\344\275\234` 这样的形式，
 * 直接展示几乎无法阅读。这里把连续的八进制转义还原成 UTF-8 文本；只有确实解出
 * 非 ASCII 内容时才替换，避免破坏正常路径。
 *
 * @param text - 原始文本。
 * @returns 可读文本。
 */
export function decodeOctalEscapes(text) {
  if (typeof text !== 'string' || !text.includes('\\')) return text
  return text.replace(/(?:\\[0-7]{3})+/g, (match) => {
    const bytes = []
    for (const part of match.matchAll(/\\([0-7]{3})/g)) bytes.push(Number.parseInt(part[1], 8))
    if (!bytes.some((byte) => byte > 0x7f)) return match
    const decoded = Buffer.from(bytes).toString('utf8')
    return decoded.includes('\uFFFD') ? match : decoded
  })
}

function keyOptions(auth) {
  const { certificatePath } = certificateOption(auth.certificatePath)
  return [
    '-i', auth.privateKeyPath, '-o', 'IdentitiesOnly=yes',
    ...(auth.verifyOnly ? ['-o', 'IdentityAgent=none', '-o', 'CertificateFile=none', '-o', 'ControlPath=none'] : []),
    ...(certificatePath ? ['-o', `CertificateFile="${certificatePath.replaceAll('\\', '/')}"`] : []),
  ]
}

/**
 * 组装一次 SSH 调用的认证选项。
 * @param auth - 主机认证配置。
 * @returns 追加到命令行末尾的选项数组。
 */
export function authOptions(auth, interactive = false) {
  if (auth?.type === 'keyboard-interactive') {
    return ['-o', 'BatchMode=no', '-o', 'PreferredAuthentications=keyboard-interactive',
      '-o', 'KbdInteractiveAuthentication=yes', '-o', 'PasswordAuthentication=no', '-o', 'PubkeyAuthentication=no']
  }
  if (auth?.type === 'fido') {
    return ['-o', 'PreferredAuthentications=publickey', '-o', 'BatchMode=yes',
      '-o', 'PubkeyAcceptedAlgorithms=sk-ssh-ed25519@openssh.com,sk-ecdsa-sha2-nistp256@openssh.com']
  }
  if (auth?.type === 'gssapi') {
    return ['-o', 'PreferredAuthentications=gssapi-with-mic', '-o', 'BatchMode=yes',
      '-o', 'GSSAPIAuthentication=yes', '-o', 'GSSAPIDelegateCredentials=no']
  }
  if (interactive) {
    const order = auth?.type === 'password' ? 'keyboard-interactive,password' : 'publickey,keyboard-interactive,password'
    return ['-o', 'BatchMode=no', '-o', 'KbdInteractiveAuthentication=yes', '-o', `PreferredAuthentications=${order}`,
      ...(auth?.type === 'key' ? keyOptions(auth) : auth?.type === 'password' ? ['-o', 'PubkeyAuthentication=no'] : [])]
  }
  switch (auth?.type) {
    case 'password':
      return ['-o', 'PreferredAuthentications=password,keyboard-interactive', '-o', 'PubkeyAuthentication=no']
    case 'key':
      return [...keyOptions(auth), '-o', 'PreferredAuthentications=publickey']
    case 'agent':
      return ['-o', 'PreferredAuthentications=publickey', '-o', 'BatchMode=yes']
    default:
      return []
  }
}

// Only transient connection objects carry this symbol. JSON storage never persists resolved secrets.
export const promptHelper = Symbol('promptHelper')
export const jumpRoute = Symbol('jumpRoute')

function proxyCommand() {
  const args = [process.execPath, fileURLToPath(new URL('./jump.js', import.meta.url))]
  if (args.some((p) => /["%$\x60\r\n]/.test(p))) throw new Error('Unsafe path for SSH jump helper.')
  return args.map((p) => `"${p.replaceAll('\\', '/')}"`).join(' ')
}

export function sshEnvironment(record, askpassPath, secret) {
  const route = record[jumpRoute]
  if (record.auth?.type === 'keyboard-interactive') {
    if (route) throw new Error('Keyboard-interactive requires a direct connection.')
    // Manual terminals read from their own console. Only connectionFor can
    // attach a trusted executable, never a tool argument or imported JSON.
    if (!record[promptHelper]) return { SSH_ASKPASS_REQUIRE: 'never' }
    return { SSH_ASKPASS: record[promptHelper], SSH_ASKPASS_REQUIRE: 'force', DSH_SSH_ALIAS: record.alias }
  }
  return {
    ...askpassEnvironment(askpassPath, secret),
    ...(route ? { ELECTRON_RUN_AS_NODE: '1', DSH_SSH_ROUTE: JSON.stringify(route) } : {}),
  }
}

/**
 * 公共连接选项：连接超时、主机密钥策略、保活与保险库私有的 known_hosts。
 *
 * `HashKnownHosts` 让 known_hosts 只保存主机名的哈希，避免地址以明文落盘；
 * `UserKnownHostsFile` 永远指向保险库目录，因此不会去写用户的 `~/.ssh`。
 * `ServerAliveInterval` 让长时间无输出的命令不被中间设备静默切断。
 *
 * @param options - 连接与超时设置。
 * @returns 选项数组。
 */
export function connectionOptions({ record = {}, knownHostsPath, connectTimeoutSec = 10, sshConfigFile }) {
  // The proxy executable is fixed. No vault fields or credentials are interpolated into shell text.
  if (externalAuth.includes(record.auth?.type)) {
    if (record.hostKeyPolicy !== 'strict') throw new Error('This authentication mode requires a trusted host key and strict checking.')
    sshConfigFile = 'none'
  }
  const proxy = record[jumpRoute] ? proxyCommand() : undefined
  const known = knownHostsPath && /\s/.test(knownHostsPath) ? `"${knownHostsPath}"` : knownHostsPath
  return [
    ...(typeof sshConfigFile === 'string' && sshConfigFile.length > 0 ? ['-F', sshConfigFile] : []),
    ...(proxy ? ['-o', `ProxyCommand=${proxy}`] : []),
    ...(externalAuth.includes(record.auth?.type) ? ['-o', 'ControlPath=none'] : []),
    '-o', `ConnectTimeout=${record.connectTimeoutSec ?? connectTimeoutSec}`,
    '-o', `StrictHostKeyChecking=${record.hostKeyPolicy === 'strict' ? 'yes' : 'accept-new'}`,
    ...(record.hostKeyPolicy === 'strict' ? ['-o', 'GlobalKnownHostsFile=none', '-o', 'UpdateHostKeys=no'] : []),
    '-o', 'HashKnownHosts=yes',
    ...(known ? ['-o', `UserKnownHostsFile=${known}`] : []),
    '-o', 'NumberOfPasswordPrompts=1',
    '-o', `ServerAliveInterval=${record.serverAliveInterval ?? 30}`,
    '-o', `ServerAliveCountMax=${record.serverAliveCountMax ?? 4}`,
    ...(record.compression !== undefined ? ['-o', `Compression=${record.compression ? 'yes' : 'no'}`] : []),
    '-o', 'LogLevel=ERROR',
  ]
}

/**
 * 组装一次 `ssh` 调用的完整参数。
 *
 * `shellInvocation` 由 {@link resolveShellInvocation} 产出时直接复用，避免这里与
 * `runRemote` 对「走参数还是走 stdin」各判一次而得出不同结论。
 *
 * @param options - 主机记录、连接设置与要执行的远端命令。
 * @returns 传给 ssh 的参数数组。
 */
export function buildSshArgs({
  record, knownHostsPath, connectTimeoutSec, sshConfigFile, bindAddress, remoteCommand = '', shellInvocation, loginShell = false,
}) {
  const invocation = shellInvocation ?? resolveShellInvocation(record.shell, remoteCommand, { login: loginShell === true })
  return [
    '-T',
    ...connectionOptions({ record, knownHostsPath, connectTimeoutSec, sshConfigFile }),
    ...authOptions(record.auth),
    ...(typeof bindAddress === 'string' && bindAddress.length > 0 ? ['-b', bindAddress] : []),
    '-p', String(record.port),
    '--',
    `${record.username}@${record.host}`,
    ...invocation.argv,
  ]
}

/**
 * 组装一次 `scp` 调用的完整参数。
 * @param options - 主机记录、传输方向与连接设置。
 * @returns 传给 scp 的参数数组。
 */
export function buildScpArgs({
  record, direction, local, remote, recursive, limitKbps,
  knownHostsPath, connectTimeoutSec, sshConfigFile, bindAddress,
}) {
  const remoteSpec = `${record.username}@${record.host}:${remote}`
  return [
    '-P', String(record.port),
    ...connectionOptions({ record, knownHostsPath, connectTimeoutSec, sshConfigFile }),
    ...authOptions(record.auth),
    ...(typeof bindAddress === 'string' && bindAddress.length > 0 ? ['-o', `BindAddress=${bindAddress}`] : []),
    ...(limitKbps ? ['-l', String(limitKbps)] : []),
    ...(recursive === true ? ['-r'] : []),
    '--',
    ...(direction === 'upload' ? [local, remoteSpec] : [remoteSpec, local]),
  ]
}

/**
 * 把子进程的输出收集成有界的字符串；超出上限时把**完整**内容落盘。
 *
 * 只截断不落地等于让调用方丢失证据：一次 `seq 1 500000` 的真失败日志被砍掉头部后，
 * 既看不出原因，也没有地方可查。因此第一次溢出时把已收到的部分补写进溢出文件，
 * 之后的每个数据块直接流式写入——内存里只保留上限那么多字符。
 *
 * 内存里保留的是**开头 + 结尾**，而不是只有开头：日志的结论几乎总在最后几行
 * （报错、失败原因），只留开头反而把最有用的部分扔了；只留结尾又看不出命令在做什么。
 * 中间被省略的字符数会写进结果文本，完整内容仍在溢出文件里。
 *
 * @param stream - 可读流。
 * @param limit - 保留在内存中的最大字符数。
 * @param channel - 该流的通道名。
 * @param onData - 可选的实时回调，用于把输出同步送进后台任务的环形缓冲。
 * @param overflowPath - 溢出时写入的本地文件路径；省略时只截断。
 * @returns 读取最终文本的异步函数。
 */
function collector(stream, limit, channel, onData, overflowPath) {
  // 上限 <= 0 表示「不截断」，与 timeoutMs=0 的约定一致。
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0
  const headLimit = cap === 0 ? 0 : Math.max(1, Math.ceil(cap / 2))
  const tailLimit = cap === 0 ? 0 : Math.max(0, cap - headLimit)
  const logPath = typeof overflowPath === 'string' && overflowPath.length > 0 ? overflowPath : undefined
  let head = ''
  let tail = ''
  let total = 0
  let truncated = false
  let sink = null
  let sinkError
  let sinkDone = Promise.resolve()
  const writeSink = (text) => {
    if (sink === null || sinkError !== undefined || sink.destroyed || sink.writableEnded) return
    try {
      sink.write(text)
    } catch (error) {
      sinkError = error
      sink.destroy()
    }
  }
  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    try {
      onData?.(chunk, channel)
    } catch {
      // 后台任务可能已经结算，实时回调失败不影响本次调用结果。
    }
    total += chunk.length
    if (cap === 0) {
      head += chunk
      return
    }
    if (!truncated) {
      const combined = head + chunk
      if (combined.length <= cap) {
        head = combined
        return
      }
      // 只有真正超过上限才截断；首次溢出时把此前收到的完整内容写入旁路日志。
      truncated = true
      head = combined.slice(0, headLimit)
      tail = tailLimit > 0 ? combined.slice(-tailLimit) : ''
      if (logPath !== undefined) {
        try {
          sink = createWriteStream(logPath, { flags: 'w' })
          sinkDone = new Promise((resolve) => {
            sink.on('error', (error) => {
              sinkError ??= error
              resolve()
            })
            sink.on('close', resolve)
          })
          writeSink(combined)
        } catch (error) {
          sinkError = error
          sink = null
        }
      }
      return
    }
    writeSink(chunk)
    if (tailLimit > 0) tail = (tail + chunk).slice(-tailLimit)
  })
  return async () => {
    if (sink !== null) {
      try {
        sink.end()
      } catch (error) {
        sinkError ??= error
      }
      await sinkDone
    }
    const hasLog = truncated && sink !== null && logPath !== undefined && sinkError === undefined
    // 省略的字符数只在截断时有意义；中英两边都用同一段英文标记，和 `[output truncated]` 的旧风格一致。
    const omitted = truncated ? Math.max(0, total - head.length - tail.length) : 0
    const marker = hasLog
      ? `[... ${omitted} characters omitted (total ${total}); the full output is in the file on disk ...]`
      : `[... ${omitted} characters omitted (total ${total}); full output log is not available ...]`
    const text = truncated ? `${head}\n${marker}\n${tail}` : head
    return {
      text,
      truncated,
      total,
      omitted,
      ...(hasLog ? { overflowPath: logPath } : {}),
      ...(sinkError !== undefined ? { overflowError: sinkError.message } : {}),
    }
  }
}

/**
 * 执行一次子进程并等待结束，支持超时、取消与实时输出回调。
 *
 * 无论超时还是取消，已收到的输出都会随结果返回——中断不等于失明。输出超过
 * `maxOutputBytes` 时，若给了 `outputBase`，完整内容会写到
 * `<outputBase>.stdout.log` / `<outputBase>.stderr.log`，响应里只留摘要与路径。
 *
 * @param exe - 可执行文件。
 * @param args - 参数数组。
 * @param options - 标准输入、环境变量、超时、取消信号、回调与溢出落地路径前缀。
 * @returns 退出码、标准输出、标准错误、是否超时或取消、以及溢出日志路径。
 */
export function runProcess(exe, args, { input, env, timeoutMs, signal, maxOutputBytes, onSpawn, onData, outputBase }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      resolve({ exitCode: null, stdout: '', stderr: '', timedOut: false, aborted: true })
      return
    }
    const child = spawn(exe, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env,
    })
    const withSuffix = (suffix) => (typeof outputBase === 'string' && outputBase.length > 0 ? `${outputBase}.${suffix}` : undefined)
    const readOut = collector(child.stdout, maxOutputBytes, 'stdout', onData, withSuffix('stdout.log'))
    const readErr = collector(child.stderr, maxOutputBytes, 'stderr', onData, withSuffix('stderr.log'))
    let timedOut = false
    let aborted = false
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn(value)
    }
    const kill = () => {
      try { child.kill() } catch { /* 进程可能已退出 */ }
      // scp / sftp and jump helpers may hold inherited pipes after the direct child exits.
      child.stdin.destroy()
      child.stdout.destroy()
      child.stderr.destroy()
    }
    // timeoutMs 为 0 表示不限时，供后台任务使用。
    const timer = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs) : undefined
    const onAbort = () => {
      aborted = true
      kill()
    }
    if (signal !== undefined) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    try {
      onSpawn?.(child)
    } catch {
      // 回调失败不应让本次调用挂起。
    }
    child.stdin.on('error', (error) => {
      if (!['EPIPE', 'ECONNRESET', 'EOF'].includes(error.code)) { kill(); finish(reject, error) }
    })
    child.on('error', (error) => finish(reject, error))
    child.on('close', (code, signal) => {
      // 等待溢出文件落盘完成，否则调用方拿着路径去读时可能只看到半截。
      Promise.all([readOut(), readErr()]).then(([out, err]) => {
        finish(resolve, {
          // Windows 上 ssh.exe 可能把远端状态 -1 以 4294967295 回传；统一还原成有符号数。
          exitCode: normalizeExitCode(code),
          // 本地客户端被信号终止时（POSIX），code 为 null，signal 才是真正的死因。
          ...(typeof signal === 'string' && signal.length > 0 ? { signal } : {}),
          stdout: out.text,
          stdoutTruncated: out.truncated,
          stdoutTotal: out.total,
          stdoutOmitted: out.omitted,
          stderr: err.text,
          stderrTruncated: err.truncated,
          stderrTotal: err.total,
          stderrOmitted: err.omitted,
          ...(out.overflowPath !== undefined ? { stdoutPath: out.overflowPath } : {}),
          ...(err.overflowPath !== undefined ? { stderrPath: err.overflowPath } : {}),
          ...(out.overflowError !== undefined || err.overflowError !== undefined
            ? { outputError: out.overflowError ?? err.overflowError }
            : {}),
          timedOut,
          aborted,
        })
      }, (error) => finish(reject, error))
    })
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

/**
 * 把一次失败翻译成可执行的诊断建议。
 *
 * 顺序很重要：本地密钥文件的问题（权限过宽、误传公钥、路径不存在）常常与
 * `Permission denied` 同时出现，必须先于服务器侧结论给出，否则会把本地问题
 * 误报成“账号或口令不正确”。
 *
 * @param result - 子进程结果。
 * @param target - 连接目标描述。
 * @returns 去重后的诊断行数组。
 */
export function diagnose(result, target) {
  const err = decodeOctalEscapes(result.stderr ?? '')
  const local = []
  const server = []
  const transport = []

  // —— 本地密钥与配置：ssh 客户端在发起认证前就失败了 ——
  if (/UNPROTECTED PRIVATE KEY FILE|are too open|bad permissions|Permissions for/i.test(err)) {
    local.push(t('ssh.keyPermissionsTooOpen'))
  }
  if (/Load key .*(invalid format|error in libcrypto)|invalid format/i.test(err)) {
    local.push(t('ssh.publicKeyAsPrivate'))
  }
  if (/Could not open a connection to your authentication agent|No such file or directory.*(private|identity)/i.test(err)) {
    local.push(t('ssh.keyUnavailable'))
  }
  if (/a terminal is required to read the password|no tty present|askpass program specified|需要密码|sudo: .*password/i.test(err)) {
    local.push(t('ssh.sudoNoPassword'))
  }

  // —— 服务器侧认证 ——
  // `Permission denied (publickey,password,...)` 只是服务器在列举它接受的方式，不能据此断言公钥被拒；
  // 只有确实在用密钥认证（且本地密钥已被加载），或列表里只剩下 publickey 时，公钥结论才成立。
  const localKeyProblem = /UNPROTECTED PRIVATE KEY FILE|are too open|bad permissions|Permissions for|invalid format|Load key/i.test(err)
  const denied = err.match(/Permission denied \(([^)]*)\)/i)
  const methods = denied === null
    ? []
    : denied[1].split(',').map((method) => method.trim().toLowerCase()).filter((method) => method.length > 0)
  const publickeyOnly = methods.length > 0 && methods.every((method) => method === 'publickey')
  const specific = externalAuthAdvice(err, target.authType)
  if (specific) {
    server.push(specific)
  } else if (!localKeyProblem && /Permission denied/i.test(err) && (target.authType === 'key' || publickeyOnly)) {
    server.push(t('ssh.publicKeyNotInstalled'))
  }
  if (/Too many authentication failures/i.test(err)) {
    server.push(t('ssh.tooManyAuthAttempts'))
  }
  if (/no mutual signature algorithm|unsupported public key algorithm/i.test(err)) {
    server.push(t('ssh.algorithmMismatch'))
  }
  // 直接出现的锁定提示（部分平台会明确报出来）。
  if (/account is locked|account has been locked|Account active\s+Locked|账户.*锁定/i.test(err)) {
    server.push(t('ssh.accountLocked'))
  }

  // —— 传输层 ——
  if (/bind .*: (Unknown error|Cannot assign requested address)|bind: Cannot assign|Cannot assign requested address/i.test(err)) {
    transport.push(t('ssh.bindUnavailable', {
      address: target.bindAddress ? t('ssh.bindAddressSuffix', { address: target.bindAddress }) : '',
    }))
  }
  if (/Connection refused/i.test(err)) {
    transport.push(t('ssh.portRefused', { port: target.port }))
  }
  if (bannerTimedOut(err)) {
    transport.push(t('ssh.bannerTimeout'))
  } else if (/Connection timed out|No route to host|Network is unreachable/i.test(err)) {
    transport.push(t('ssh.networkUnreachable', {
      bound: target.bindAddress ? t('ssh.boundSuffix', { address: target.bindAddress }) : '',
    }))
  }
  if (!bannerTimedOut(err) && /Connection reset by peer|Connection closed by .* port|kex_exchange_identification/i.test(err)) {
    // Windows OpenSSH 对**已锁定**的账户是直接断开连接，而不是回 Permission denied，
    // 因此这里不能只归因于防火墙——否则「端口通、banner 正常、就是连不上」会被引向错误方向。
    transport.push(t('ssh.handshakeClosed'))
  }
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(err)) {
    transport.push(t('ssh.hostKeyChanged'))
  } else if (/Host key verification failed/i.test(err)) {
    transport.push(t('ssh.hostKeyRejected'))
  }
  if (missingShellEvidence(err)) {
    transport.push(t('ssh.shellMissing'))
  }
  if (result.timedOut) {
    transport.push(t('ssh.timeout', { ms: target.timeoutMs }))
  }
  // 退出码 -1（Windows 上原始值是 0xFFFFFFFF）只可能来自「连接在拿到远端退出状态前断开」。
  // 最常见的成因就是命令把承载自己的会话进程杀掉了——把这条结论直接说出来，
  // 否则一个 -1 既不像远端退出码，也不像本地错误，很容易被误读成"远端命令失败"。
  // 其它负值是本地客户端崩溃码（0xC0000005 之类），这里不猜原因。
  if (result.exitCode === -1 && result.timedOut !== true && result.aborted !== true) {
    transport.push(t('ssh.sessionKilled', {
      code: result.exitCode,
      raw: String(result.exitCode + UINT32),
    }))
    // 「没有任何 stdout + 负退出码」这个组合几乎只有一种解释：会话在第一条产生输出的
    // 命令之前就被杀掉了。再补一句可执行的修法，避免只留下一个费解的数字。
    if (String(result.stdout ?? '').length === 0) {
      transport.push(t('ssh.sessionKilledEmpty'))
    }
  }

  // 只有在没有更具体结论时，才给出“账号或口令不正确”这一通用判断。
  // 判据必须比裸 `Permission denied` 更严：scp 的 `remote open "...": Permission denied`
  // 是远端文件权限问题，把它写成「认证失败」会让人去改口令，越修越远。
  // 但 `Permission denied, please try again.` 恰好是口令认证失败的真实输出，必须认。
  if (local.length === 0 && server.length === 0
    && (denied !== null || /Authentication failed|Permission denied to|please try again|请再试一次/i.test(err))) {
    server.push(t('ssh.authFailed'))
  }
  return [...local, ...server, ...transport]
}

// 远端 shell 自身缺失才给出「缺少指定的 shell」建议。探测脚本里某个工具缺失（如 BusyBox 的
// hostname: not found）属于单条信息采集失败，不能误导成 shell 配置错误或认证失败。
const SHELL_COMMANDS = new Set([
  'sh', 'bash', 'ash', 'dash', 'zsh', 'ksh', 'fish', 'busybox',
  'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe',
])

function missingShellEvidence(err) {
  if (/No such file or directory.*shell|没有那个文件或目录.*shell/i.test(err)) return true
  const names = []
  // zsh 的 `zsh: command not found: free` 不能把行首的 zsh 当成缺失的命令。
  for (const match of err.matchAll(/(?:^|[\s:])([A-Za-z0-9_./\\-]+): (?:command )?not found\b(?!:)/gim)) names.push(match[1])
  for (const match of err.matchAll(/command not found:\s*([A-Za-z0-9_./\\-]+)/gi)) names.push(match[1])
  for (const match of err.matchAll(/['"`]([^'"`\r\n]+)['"`] is not recognized as an internal or external command/gi)) names.push(match[1])
  return names.some((name) => SHELL_COMMANDS.has(name.split(/[\\/]/).pop().toLowerCase()))
}

const externalAuthFailure = /Permission denied \(|Authentication failed|please try again|Bad configuration option:?\s*(?:gssapi|pubkeyaccepted|kbdinteractive)|(?:unsupported|unknown) option.*(?:gssapi|pubkeyaccepted|kbdinteractive)|no Kerberos credentials|sign_and_send_pubkey: signing failed|ssh_askpass: exec/i

export function bannerTimedOut(err) {
  return /(?:timed out|timeout) during banner exchange|banner exchange[^\r\n]*(?:timed out|timeout)/i.test(err)
}

export function externalAuthAdvice(err, type) {
  if (!externalAuthFailure.test(err)) return
  if (type === 'gssapi') return t('ssh.gssapiFailed')
  if (type === 'fido') return t('ssh.fidoFailed')
  if (type === 'keyboard-interactive') return t('ssh.keyboardFailed')
}

/**
 * 把一次失败归入一个稳定的类别，供渲染层加一行分类标签。
 *
 * 顺序即优先级：sudo 失败常常同时带着 `Permission denied`，连接层失败又常常让远端
 * 命令根本没启动——先归因到最靠外的那一层，才不会把「连不上」写成「命令出错」。
 *
 * @param result - 子进程结果。
 * @param target - 连接目标描述。
 * @returns `timeout` / `connection` / `auth` / `sudo` / `remote` / `truncated` / `none`。
 */
export function diagnoseCategory(result, target) {
  const err = decodeOctalEscapes(result.stderr ?? '')
  // 超时是「命令没跑完」，不是「远端命令失败」，也不等于连接层故障：
  // 单独一类，渲染层才能明确提示「输出不完整、远端可能仍在运行」。
  if (result.timedOut === true) return 'timeout'
  // 负退出码 = 本地客户端异常终止：连接在拿到远端退出状态之前就断了，
  // 归到「连接层」才符合事实；归成「远端命令」会把排查方向带错。
  if (typeof result.exitCode === 'number' && result.exitCode < 0) return 'connection'
  if (/sudo:|不在 sudoers|a password is required|需要密码|requiretty/i.test(err)) return 'sudo'
  if (externalAuth.includes(target?.authType) && externalAuthFailure.test(err)) return 'auth'
  if (/no mutual signature|Too many authentication failures|Authentication failed/i.test(err)) return 'auth'
  if (/Permission denied/i.test(err)) return 'auth'
  if (bannerTimedOut(err) || /Connection (refused|timed out|reset|closed)|No route to host|Network is unreachable|kex_exchange_identification|REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|client_loop/i.test(err)) {
    return 'connection'
  }
  if (result.stdoutTruncated === true || result.stderrTruncated === true) return 'truncated'
  // 255 是 ssh 客户端自己的连接层退出码，不代表远端命令的结论。
  if (typeof result.exitCode === 'number' && result.exitCode !== 0 && result.exitCode !== 255) return 'remote'
  return 'none'
}

/**
 * 评估一次主机探测结果，区分「SSH 认证失败」与「已连上但身份/系统信息采集失败」。
 *
 * 探针脚本由独立且带容错的采集项组成，单项缺失时仍以 0 退出；只有退出码为 0 且
 * 至少拿到合法的 identity（user@host）与 kernel 才视为可用的探测结果。认证失败发生在
 * 命令执行之前，按认证类别单独给出凭据建议，不能笼统归为探测失败或 shell 缺失。
 *
 * @param result - runRemote 的返回结果。
 * @param cached - 上次缓存的系统识别信息（release 缺失时保留 Linux 系图标）。
 * @returns `{ parsed }` 或 `{ reason, detail? }`。
 */
export function evaluateProbe(result, cached) {
  if (result.exitCode === 0 && !result.timedOut && !result.aborted && !result.signal) {
    const parsed = parseProbeOutput(result.stdout ?? '', cached)
    if (/^.+@.+$/.test(parsed.facts.identity ?? '') && parsed.facts.kernel) return { parsed }
    return { reason: 'missing identity/kernel', detail: t('ssh.missingFacts') }
  }
  if (bannerTimedOut(result.stderr ?? '')) return { reason: 'banner timeout', detail: t('ssh.bannerTimeout') }
  if (result.timedOut || result.category === 'connection') {
    return { reason: result.timedOut ? 'probe timeout' : 'connection failed', detail: t('ssh.recheckHost') }
  }
  // 优先使用 runRemote 已算好的类别；直接传入原始结果时再现场归类。
  const category = result.category ?? diagnoseCategory(result, {})
  if (category === 'auth') return { reason: 'auth failed', detail: t('ssh.authFailed') }
  return { reason: 'probe failed' }
}

/** 用单引号把一段文本安全地嵌进 POSIX shell 脚本。 */
export function shellQuote(text) {
  return `'${String(text).replace(/'/g, `'\\''`)}'`
}

/** 用单引号把一段文本安全地嵌进 PowerShell 脚本（单引号内双写转义）。 */
function powerShellQuote(text) {
  return `'${String(text).replace(/'/g, "''")}'`
}

/**
 * 生成「切换到工作目录」的远端前缀。
 *
 * POSIX 与 PowerShell 各有一套写法，语义一致：cd 失败就立刻带着明确信息退出，
 * 绝不能让命令悄悄在登录目录里执行——那会产生"文件写错地方"这种最难查的故障。
 * cmd 目标明确拒绝：Windows sshd 会在插件自己的一层 cmd 之外再包一层
 * `cmd.exe /c "<整段命令>"`，带引号的 `cd /D "…"` 会被外层解析拆开。
 *
 * @param shell - 主机声明（或本次选中）的 shell。
 * @param workdir - 远端目录；空值表示不切换。
 * @returns 前缀脚本；不需要切换时返回空串。
 * @throws cmd 目标带 workdir 时。
 */
export function workdirPrefix(shell, workdir) {
  const dir = typeof workdir === 'string' ? workdir.trim() : ''
  if (dir.length === 0) return ''
  const kind = shellKind(shell)
  if (kind === 'cmd') {
    // 不是懒：Windows sshd 会把整段命令再包一层 `cmd.exe /c "<S>"`，而插件自己还要
    // 套一层 `cmd.exe /Q /D /C ...`。`cd /D "C:\Program Files"` 这种带引号的 cd 在
    // 两层解析里会被拆开——实测 cd 收到空参数、后续命令被外层 shell 执行。与其给一个
    // 看起来成功、实际跑错目录的 workdir，不如明确拒绝。
    throw new Error(t('err.workdirCmdUnsupported', { shell: primaryShell(shell) }))
  }
  if (kind === 'powershell') {
    return `Set-Location -LiteralPath ${powerShellQuote(dir)} -ErrorAction Stop\n`
  }
  return `cd ${shellQuote(dir)} || { echo "[dsh-ssh-vault] 无法进入工作目录，命令未执行" >&2; exit 1; }\n`
}

/**
 * 把命令前置成「先进入 workdir 再运行」。
 * @param command - 远端命令或脚本。
 * @param shell - 远端 shell。
 * @param workdir - 远端工作目录。
 * @returns 加了 cd 前缀的脚本。
 */
export function withWorkdir(command, shell, workdir) {
  return `${workdirPrefix(shell, workdir)}${command}`
}

/**
 * 判断一个路径是不是 Windows 形式（盘符或 UNC）。
 * @param target - 路径。
 * @returns 形如 `C:\x` 或 `\\server\share` 时为 true。
 */
export function isWindowsPath(target) {
  const text = String(target ?? '')
  return /^[A-Za-z]:[\\/]/.test(text) || /^\\\\/.test(text)
}

/**
 * 把路径改写成「这个目录的内容」。
 *
 * `scp -r src dst` 在 dst 已存在时会把 src 整体塞成 dst/src，于是目录上传变成
 * `dst/src/*`，目录下载变成 `local/src/*`——调用方每次都要再 `cp -f src/* . && rm -rf src`
 * 收拾一遍。`src/.` 让 scp 复制的是目录内容：目标已存在就合并进去，不存在就建成该目录，
 * 两种情况下落点都一致。POSIX 与 Windows OpenSSH 的 scp 都接受这个写法（已用 9.5p2 实测）。
 *
 * @param target - 源路径（上传时的本地目录 / 下载时的远端目录）。
 * @returns 带 `/.` 或 `\.` 后缀的源路径。
 */
export function withContentsPath(target) {
  const text = String(target ?? '')
  if (text.length === 0) return text
  // 已经写成 `dir/.` 或 `dir\.` 时不再追加，避免 `/./.`。
  if (/(^|[\\/])\.$/.test(text)) return text
  const separator = /[\\/]$/.test(text) ? '' : (isWindowsPath(text) ? '\\' : '/')
  return `${text}${separator}.`
}

/**
 * 生成 sudo 预热脚本。
 *
 * 口令以字面量写进脚本，脚本本身通过 SSH 的**标准输入**送进远端 shell，因此口令
 * 不出现在本地命令行、不出现在 ssh 进程参数、不出现在远端的 `ps` 输出里，也不落盘。
 * 预热后 `sudo` 在时间戳窗口内免密，用户命令里照常写 `sudo ...` 即可。
 *
 * @param password - 用于 sudo 的口令。
 * @returns 拼在用户命令之前的脚本片段。
 */
export function sudoPrelude(password) {
  return `printf '%s\\n' ${shellQuote(password)} | sudo -S -p '' -v 2>/dev/null`
    + ' || { echo "[dsh-ssh-vault] sudo 凭据校验失败：保存的口令可能不是该账户的 sudo 口令，'
    + '或目标 sudoers 要求 tty（Defaults requiretty）。" >&2; exit 1; }\n'
}

/** sudo 探测输出行的标记。 */
const SUDO_PROBE_MARK = '##sudo##'

/**
 * 生成远端 sudo 能力探测脚本。
 *
 * 三种结论决定后续走哪条路：`nopasswd`（root 或 NOPASSWD，可直接 `sudo -n`）、
 * `password`（需要口令，可用保险库里的 sudoPassword）、`none`（没有 sudo 或当前账号无权）。
 * 提前问清比事后从 "sudo: a password is required" 反推更省一次往返。
 *
 * @returns 远端脚本。
 */
export function buildSudoProbeCommand() {
  return [
    'if command -v sudo >/dev/null 2>&1; then',
    '  if sudo -n true 2>/dev/null; then',
    `    echo "${SUDO_PROBE_MARK}nopasswd"`,
    '  elif sudo -n -l >/dev/null 2>&1 || sudo -n -v >/dev/null 2>&1; then',
    `    echo "${SUDO_PROBE_MARK}nopasswd"`,
    '  else',
    `    echo "${SUDO_PROBE_MARK}password"`,
    '  fi',
    'else',
    `  echo "${SUDO_PROBE_MARK}none"`,
    'fi',
  ].join('\n')
}

/**
 * 解析 {@link buildSudoProbeCommand} 的输出。
 * @param stdout - 远端标准输出。
 * @returns `nopasswd` / `password` / `none` / `unknown`。
 */
export function parseSudoProbe(stdout) {
  const match = new RegExp(`${SUDO_PROBE_MARK}(nopasswd|password|none)`).exec(String(stdout ?? ''))
  return match?.[1] ?? 'unknown'
}

/**
 * 生成"临时脚本 + sudo 执行"的远端运行器。
 *
 * 这是 sudo 的推荐形态，因为它把命令与 shell 解析隔离开了：
 * - 命令经 base64 传过去再解码，`$()`、反引号、单双引号、heredoc、`&&`、后台 `&`
 *   都不会被中途的 shell 改写；
 * - 整段流程在一个 root 脚本里执行，不存在"子 shell 丢掉 sudo 缓存"的问题；
 * - 脚本执行完立刻删除，不留在磁盘上。
 *
 * 口令同样 base64 后经管道喂给 `sudo -S`，因此它不会出现在远端的进程列表里。
 *
 * @param options - 命令、可选口令与本次调用的唯一标记。
 * @returns 远端脚本。
 */
export function buildSudoScriptRunner({ command, password, token }) {
  const payload = Buffer.from(String(command), 'utf8').toString('base64')
  const temp = `/tmp/.dsh-ssh-sudo-${token}.sh`
  const hasPassword = typeof password === 'string' && password.length > 0
  const secret = hasPassword ? Buffer.from(password, 'utf8').toString('base64') : ''
  // 解码后必须补一个换行：sudo -S 从标准输入读口令，读到 EOF 而没有换行时，
  // sudo 1.8.23（CentOS 7）会报 `sudo: no password was provided` 并直接失败。
  // 加在 base64 输入上是没用的——解码出来的字节里照样没有换行，必须在管道下游补。
  const invoke = hasPassword
    ? `{ printf '%s' ${shellQuote(secret)} | base64 -d; echo; } | sudo -S -p '' bash ${shellQuote(temp)}`
    : `sudo -n bash ${shellQuote(temp)}`
  return [
    'DSH_SUDO_UMASK=$(umask)',
    'umask 077',
    `DSH_SUDO_TMP=${shellQuote(temp)}`,
    `printf '%s' ${shellQuote(payload)} | base64 -d > "$DSH_SUDO_TMP" 2>/dev/null`
      + ' || { echo "[dsh-ssh-vault] 无法写入 sudo 临时脚本：base64 不可用或 /tmp 不可写。" >&2; exit 1; }',
    'chmod 700 "$DSH_SUDO_TMP"',
    'umask "$DSH_SUDO_UMASK"',
    `${invoke}; DSH_SUDO_RC=$?`,
    'rm -f "$DSH_SUDO_TMP"',
    'exit $DSH_SUDO_RC',
  ].join('\n')
}

/**
 * 把 sudo 失败归因到可执行的结论。
 *
 * 三种失败长得像但修法完全不同：要口令（补存 sudoPassword）、不在 sudoers（加组）、
 * 缓存失效（重试）。归错了会把「权限问题」误报成「口令问题」，让人反复改密码。
 *
 * @param stderr - 远端标准错误。
 * @returns 归因类别与匹配到的原始行。
 */
export function classifySudoFailure(stderr) {
  const text = String(stderr ?? '')
  if (/is not in the sudoers file|不在 sudoers|not allowed to run sudo|may not run sudo|不在 sudoers 文件中/i.test(text)) {
    return { kind: 'not-in-sudoers', evidence: (text.match(/[^\n]*sudoers[^\n]*/i) ?? [''])[0].trim() }
  }
  if (/a terminal is required|no tty present|a password is required|需要密码|password is required|sorry, try again/i.test(text)) {
    return { kind: 'need-password', evidence: (text.match(/[^\n]*(?:密码|password)[^\n]*/i) ?? [''])[0].trim() }
  }
  if (commandMissingError(text, 'sudo')) {
    return { kind: 'no-sudo', evidence: (text.match(/[^\n]*sudo[^\n]*/i) ?? [''])[0].trim() }
  }
  return { kind: 'unknown', evidence: '' }
}

/**
 * 判断错误文本里是否在说某个命令不存在。
 * @param text - 标准错误。
 * @param name - 命令名。
 * @returns 是否缺失。
 */
function commandMissingError(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`${escaped}[:\\s]+(?:command )?not found|command not found:?\\s*${escaped}`, 'i').test(text)
}

/**
 * 生成远端条件等待脚本。
 *
 * 长任务（升级、扩容、扫描）不必再用「sleep + 读日志」轮询：把等待条件交给远端，
 * 一次调用就等到满足或超时，命中时回传匹配到的最后一行。配合 run_in_background
 * 使用时，等待本身也不占用一次前台调用的额度。
 *
 * @param options - 目标路径、可选正则、超时与轮询间隔。
 * @returns 远端脚本。
 */
export function buildWaitScript({ path, regex, timeoutMs, intervalMs }) {
  const waitSeconds = Math.max(1, Math.ceil((Number.isFinite(timeoutMs) ? timeoutMs : 600000) / 1000))
  const interval = Math.max(1, Math.ceil((Number.isFinite(intervalMs) ? intervalMs : 3000) / 1000))
  const hasPattern = typeof regex === 'string' && regex.length > 0
  const lines = [
    `DSH_TARGET=${shellQuote(path)}`,
    `DSH_DEADLINE=$(( $(date +%s) + ${waitSeconds} ))`,
  ]
  if (hasPattern) lines.push(`DSH_PATTERN=${shellQuote(regex)}`)
  lines.push('while :; do')
  lines.push('  if [ -e "$DSH_TARGET" ]; then')
  if (hasPattern) {
    lines.push('    if grep -qE "$DSH_PATTERN" "$DSH_TARGET" 2>/dev/null; then')
    lines.push('      echo "[dsh-ssh-vault] 条件满足，匹配行："')
    lines.push('      grep -E "$DSH_PATTERN" "$DSH_TARGET" | tail -1')
    lines.push('      exit 0')
    lines.push('    fi')
  } else {
    lines.push('    echo "[dsh-ssh-vault] 目标已出现：$DSH_TARGET"')
    lines.push('    exit 0')
  }
  lines.push('  fi')
  lines.push('  if [ "$(date +%s)" -ge "$DSH_DEADLINE" ]; then')
  lines.push('    echo "[dsh-ssh-vault] 等待超时：$DSH_TARGET 未满足条件" >&2')
  lines.push('    exit 124')
  lines.push('  fi')
  lines.push(`  sleep ${interval}`)
  lines.push('done')
  return lines.join('\n')
}

// A quoted heredoc keeps the payload out of argv. The child shell reads a file,
// so it owns all expansions (including $? and nested heredocs) and can exit.
function scriptFile(command) {
  if (typeof command !== 'string' || !command.trim() || command.includes('\0')) throw new Error('Invalid POSIX script.')
  const payload = Buffer.from(command.replace(/\r\n/g, '\n')).toString('base64')
  return [
    'DSH_CMD="$DSH_DIR/command.sh"',
    'base64 -d > "$DSH_CMD" <<\'DSH_PAYLOAD\'',
    payload,
    'DSH_PAYLOAD',
    'if [ "$?" -ne 0 ]; then rm -f "$DSH_CMD"; rmdir "$DSH_DIR"; exit 1; fi',
  ]
}

export function buildScriptFileRunner({ command, shell = 'sh' }) {
  return [
    'DSH_DIR=$(mktemp -d /tmp/.dsh-script-XXXXXXXXXX) || exit 1',
    ...scriptFile(command),
    'trap \'rm -f "$DSH_CMD"; rmdir "$DSH_DIR"\' EXIT',
    `${shellQuote(shell)} "$DSH_CMD" </dev/null`,
    'exit "$?"',
  ].join('\n')
}

function jobPaths(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(token)) throw new Error('Invalid detach ID.')
  return [
    'DSH_UID=$(id -u) || exit 1',
    `DSH_DIR="/tmp/.dsh-ssh-$DSH_UID-${token}"`,
    'DSH_LOG="$DSH_DIR/output.log"',
    'DSH_PID="$DSH_DIR/pid"',
    'DSH_EXIT="$DSH_DIR/exit"',
    `echo "detach_id=${token} log=$DSH_LOG pid_file=$DSH_PID exit_file=$DSH_EXIT"`,
  ]
}

// mkdir is the reservation. Never overwrite a previous run, even if the launch
// response was lost or the process disappeared without publishing its result.
export function buildDetachScript({ command, token, shell = 'sh' }) {
  const supervisor = [
    'dir=$1',
    'echo "$$" > "$dir/pid.tmp" && mv "$dir/pid.tmp" "$dir/pid" || exit 1',
    '(umask "$3" && exec "$2" "$dir/command.sh")',
    'rc=$?',
    'rm -f "$dir/command.sh"',
    'echo "$rc" > "$dir/exit.tmp" && mv "$dir/exit.tmp" "$dir/exit"',
    'exit "$rc"',
  ].join('\n')
  return [
    ...jobPaths(token),
    'command -v setsid >/dev/null && command -v nohup >/dev/null || { echo "detach requires setsid and nohup" >&2; exit 1; }',
    'DSH_ORIGINAL_UMASK=$(umask)',
    'umask 077',
    'mkdir "$DSH_DIR" || { echo "state=not_started directory unavailable or ID already reserved; check detach_status" >&2; exit 1; }',
    ...scriptFile(command),
    `nohup setsid sh -c ${shellQuote(supervisor)} dsh-${token} "$DSH_DIR" ${shellQuote(shell)} "$DSH_ORIGINAL_UMASK" > "$DSH_LOG" 2>&1 < /dev/null &`,
    'sleep 1',
    'if [ -s "$DSH_EXIT" ]; then echo "state=finished exit_code=$(cat "$DSH_EXIT")"',
    'elif [ -s "$DSH_PID" ]; then echo "state=started pid=$(cat "$DSH_PID")"',
    'else echo "state=unknown check detach_status before retrying" >&2; exit 1; fi',
  ].join('\n')
}

export function buildDetachStatus(token) {
  return [
    ...jobPaths(token),
    // A stale PID alone is not enough to identify the supervisor.
    'if [ -L "$DSH_DIR" ] || [ ! -d "$DSH_DIR" ] || [ ! -O "$DSH_DIR" ]; then echo "state=unknown no owned job directory" >&2; exit 1; fi',
    'pid=$(cat "$DSH_PID" 2>/dev/null)',
    'case "$pid" in ""|*[!0-9]*) pid="";; esac',
    'state=unknown',
    'if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then',
    `  case "$(ps -ww -p "$pid" -o args= 2>/dev/null)" in *" dsh-${token} $DSH_DIR "*) state=running;; esac`,
    'fi',
    'if [ -s "$DSH_EXIT" ]; then state=finished; echo "state=finished exit_code=$(cat "$DSH_EXIT") pid=$pid"',
    'else echo "state=$state pid=$pid"; fi',
    'if [ -f "$DSH_LOG" ]; then echo "--- log tail ---"; tail -c 16384 "$DSH_LOG" | tail -n 40; echo; fi',
    '[ "$state" != unknown ] || { echo "Check logs and processes before retrying." >&2; exit 1; }',
  ].join('\n')
}

/**
 * 把命令数组转成引号安全的远端命令行。
 *
 * `ssh` 只能传一个命令字符串，真正意义上的 execv 无法表达；这里对每个元素单独做
 * 单引号转义，效果是**远端 shell 不会对任何元素做变量展开、通配或分词**——元素边界
 * 与调用方给出的完全一致。这解决 `find . -name '*.log'`、`grep '^\[x\]'` 这类在
 * 双层 shell 里被改写的引号问题。
 *
 * @param argv - 命令与参数数组，第一个元素是程序。
 * @returns 可交给远端 shell 的一行命令。
 */
export function quoteArgv(argv) {
  if (!Array.isArray(argv) || argv.length === 0) throw new Error(t('err.commandArrayEmpty'))
  return argv.map((part) => {
    if (typeof part !== 'string' || part.length === 0) throw new Error(t('err.commandArrayBadElement'))
    return shellQuote(part)
  }).join(' ')
}

/**
 * 把 sudo 失败翻译成修复建议。
 * @param result - 执行结果。
 * @param record - 主机记录，用于填充别名与账号。
 * @returns 诊断行数组。
 */
function sudoFailureNotes(result, record) {
  const classified = classifySudoFailure(result.stderr ?? '')
  const alias = record.alias ?? '(host)'
  const user = record.username ?? '(user)'
  switch (classified.kind) {
    case 'need-password':
      return [t('sudo.needPassword', { alias }), t('sudo.needPasswordHint', { alias })]
    case 'not-in-sudoers':
      return [t('sudo.notInSudoers', { alias, user })]
    case 'no-sudo':
      return [t('sudo.probeNone')]
    default:
      return []
  }
}

/**
 * 在一台已保存的主机上执行命令。
 *
 * `sudoMode` 由调用层解析后传入（`none` / `wrap` / `script` / `prime`），执行层不再
 * 猜「要不要提权」——探测与决策留在 `index.js`，这里只负责把选定形态拼成远端脚本。
 *
 * @param options - 调用参数。
 * @returns 归一化后的执行结果，含本次使用的远端 shell 与 sudo 形态。
 */
export async function runRemote({
  record,
  secret,
  command,
  commandArray,
  shell: shellOption,
  askpassPath,
  knownHostsPath,
  connectTimeoutSec,
  timeoutMs,
  maxOutputBytes,
  signal,
  bindAddress,
  sshConfigFile,
  sudoMode = 'none',
  sudoPassword,
  loginShell = false,
  workdir,
  outputBase,
  extraNotes,
  sshExecutable = 'ssh',
  env = process.env,
  onSpawn,
  onData,
}) {
  const childEnv = { ...env, ...sshEnvironment(record, askpassPath, secret) }
  // 记录里可能声明了多个终端（`powershell,cmd`）：本次调用用 `shell` 选一个，
  // 省略时用主 shell。后面所有包装判断都基于这个「实际使用」的 shell。
  const effectiveShell = pickShell(record.shell, shellOption)
  const effectiveRecord = effectiveShell === record.shell ? record : { ...record, shell: effectiveShell }
  // command_array 的逐元素单引号化是 POSIX 规则：cmd 不认单引号，PowerShell 会把 'x' 当成
  // 字符串字面量而不是命令——两者都会把数组变成一条错误命令，所以直接在入口拒绝。
  if (Array.isArray(commandArray) && commandArray.length > 0 && shellKind(effectiveShell) !== 'posix') {
    throw new Error(t('err.commandArrayPosixOnly', { shell: effectiveShell }))
  }
  const commandText = Array.isArray(commandArray) && commandArray.length > 0
    ? quoteArgv(commandArray)
    : String(command ?? '')
  // cd 必须发生在提权边界**之内**：如果先 cd 再 sudo，root-only 目录会先因为权限不足失败。
  // 所以把前缀并进 commandText，再由下面三种 sudo 形态整体包起来。
  const locatedText = withWorkdir(commandText, effectiveShell, workdir)
  const body = locatedText.endsWith('\n') ? locatedText : `${locatedText}\n`

  let inputScript = body
  let appliedSudo = 'none'
  if (sudoMode === 'wrap') {
    // 脚本经 stdin 交给固定的 eval runner；这里只标记「外层加 sudo -n」，命令文本照样不进 argv。
    appliedSudo = 'wrap'
  } else if (sudoMode === 'script') {
    inputScript = `${buildSudoScriptRunner({
      command: locatedText,
      password: sudoPassword,
      token: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    })}\n`
    appliedSudo = 'script'
  } else if (sudoMode === 'prime' && typeof sudoPassword === 'string' && sudoPassword.length > 0) {
    inputScript = `${sudoPrelude(sudoPassword)}${body}`
    appliedSudo = 'prime'
  }

  const invocation = resolveShellInvocation(effectiveShell, inputScript, {
    login: loginShell === true,
    sudoWrap: appliedSudo === 'wrap',
  })
  const args = buildSshArgs({
    record: effectiveRecord,
    knownHostsPath,
    connectTimeoutSec,
    sshConfigFile,
    bindAddress,
    remoteCommand: inputScript,
    shellInvocation: invocation,
  })
  const result = await runProcess(sshExecutable, args, {
    input: invocation.input,
    env: childEnv,
    timeoutMs,
    signal,
    maxOutputBytes,
    outputBase,
    onSpawn,
    onData,
  })
  const notes = [
    ...(Array.isArray(extraNotes) ? extraNotes : []),
    ...diagnose(result, { port: record.port, timeoutMs, bindAddress, authType: record.auth?.type }),
  ]
  // sudo 失败时给出可执行的归因；成功时不必多说，免得每条命令都背一段说明。
  if (appliedSudo !== 'none' && result.exitCode !== 0 && result.timedOut !== true) {
    notes.push(...sudoFailureNotes(result, record))
  }
  return {
    ...result,
    stderr: decodeOctalEscapes(result.stderr ?? ''),
    notes,
    category: diagnoseCategory(result, { port: record.port, timeoutMs, bindAddress, authType: record.auth?.type }),
    remoteShell: invocation.remoteShell,
    shellMode: invocation.mode,
    sudoMode: appliedSudo,
  }
}

/**
 * 把本机文件的权限位归一化成远端可用的三位八进制。
 *
 * 去掉 group/other 的写位：Windows 上 stat 出来的常见值是 666 或 777，原样搬到
 * Linux 会得到「谁都能改」的配置文件——一处复制换来一个可提权面，不值得。
 *
 * @param file - 本机路径。
 * @returns 形如 `644` 的权限串。
 */
async function localFileMode(file) {
  try {
    const info = await stat(file)
    return ((info.mode & 0o777) & ~0o022).toString(8).padStart(3, '0')
  } catch {
    return '644'
  }
}

/**
 * 粗判一段内容是不是二进制（前 8 KiB 内有 NUL 字节）。
 * @param buffer - 文件内容。
 * @returns 二进制时为 true。
 */
function looksBinary(buffer) {
  const limit = Math.min(buffer.length, 8192)
  for (let index = 0; index < limit; index += 1) if (buffer[index] === 0) return true
  return false
}

/** 校验并归一化显式给定的八进制权限。 */
function normalizeMode(mode) {
  if (typeof mode !== 'string') return undefined
  const trimmed = mode.trim().replace(/^0+/, '')
  return /^[0-7]{3,4}$/.test(trimmed) ? trimmed : undefined
}

// No file contents are read. The loop also has a hard stop in case a remote
// process survives the loss of the SSH channel.
function remoteSizeCommand(kind, file) {
  if (kind === 'posix') return `set -eu
f=${shellQuote(file)}
case "$f" in -*) f="./$f";; esac
i=0
while [ "$i" -lt 3600 ]; do
  size=0
  if [ -e "$f" ]; then
    test -f "$f"
    size=$(stat -Lc %s "$f" 2>/dev/null || stat -Lf %z "$f")
  fi
  printf 'DSH-SIZE %s\\n' "$size"
  i=$((i+1))
  if [ "$i" -lt 12 ]; then sleep 0.25 2>/dev/null || sleep 1; else sleep 1; fi
done`
  const win = `$ErrorActionPreference='Stop'
$p=${powerShellQuote(file)}
for ($i=0; $i -lt 3600; $i++) {
  $f=[IO.FileInfo]::new($p)
  if ([IO.Directory]::Exists($p)) { break }
  $size=if ($f.Exists) { $f.Length } else { 0 }
  [Console]::WriteLine('DSH-SIZE '+$size)
  if ($i -lt 11) { [Threading.Thread]::Sleep(250) } else { [Threading.Thread]::Sleep(1000) }
}`
  return kind === 'cmd' ? powershellArgv('powershell.exe', win).join(' ') : win
}

const posixHash = `if command -v sha256sum >/dev/null 2>&1; then
  hash_file() { sha256sum; }
elif command -v shasum >/dev/null 2>&1; then
  hash_file() { shasum -a 256; }
else
  echo 'Remote SHA-256 requires sha256sum or shasum.' >&2
  exit 127
fi`

function verificationHint(kind) {
  return kind === 'posix'
    ? 'Check shell access, file permissions and sha256sum or shasum. Resume also needs wc and downloads need head -c.'
    : 'Check PowerShell availability, file permissions and .NET SHA-256 support.'
}

// prefix === undefined hashes the final file. During resume an upload checks
// the entire existing remote prefix, a download checks only localLength bytes.
export function remoteFileCommand(kind, file, prefix) {
  const check = prefix !== undefined
  if (check && prefix !== null && (!Number.isSafeInteger(prefix) || prefix < 0)) throw new Error('Invalid prefix size.')
  if (kind === 'posix') {
    if (!check) return `${posixHash}
hash_file < ${shellQuote(file)}`
    return `set -eu
${posixHash}
${prefix === null ? '' : 'command -v head >/dev/null || exit 127'}
f=${shellQuote(file)}
if [ ! -e "$f" ]; then echo 'DSH-FILE -1 missing'; exit 0; fi
test -f "$f"
size=$(wc -c < "$f")
size=$((size + 0))
digest=$(${prefix === null ? 'hash_file < "$f"' : 'head -c ' + prefix + ' < "$f" | hash_file'})
printf 'DSH-FILE %s %s\\n' "$size" "\${digest%% *}"`
  }
  const win = `$ErrorActionPreference='Stop'
$p=${powerShellQuote(file)}
${check ? "if (![IO.File]::Exists($p)) { 'DSH-FILE -1 missing'; return }" : ''}
$f=[IO.File]::OpenRead($p)
$h=[Security.Cryptography.SHA256]::Create()
try {
  $left=${prefix ?? '$f.Length'}
  $buffer=[byte[]]::new(65536)
  while ($left -gt 0) {
    $n=$f.Read($buffer,0,[int][Math]::Min([long]65536,[long]$left))
    if (!$n) { break }
    [void]$h.TransformBlock($buffer,0,$n,$buffer,0)
    $left-=$n
  }
  [void]$h.TransformFinalBlock($buffer,0,0)
  ${check ? "'DSH-FILE '+$f.Length+' '+" : ''}[BitConverter]::ToString($h.Hash).Replace('-','')
} finally { $h.Dispose(); $f.Dispose() }`
  // cmd only receives an ASCII command with a UTF-16LE encoded argument.
  return kind === 'cmd' ? powershellArgv('powershell.exe', win).join(' ') : win
}

async function checkResume(exec, kind, local, remote, direction, signal) {
  const upload = direction === 'upload'
  const info = await stat(local).catch((e) => {
    if (e.code !== 'ENOENT' || upload) throw e
  })
  if (info && !info.isFile()) throw new Error('Resume requires a regular file.')
  const size = info?.size ?? 0
  const result = await exec(remoteFileCommand(kind, remote, upload ? null : size))
  const meta = /^DSH-FILE\s+(-?\d+) (missing|[a-f0-9]{64})\s*$/im.exec(result.stdout)
  if (result.exitCode !== 0 || !meta || !Number.isSafeInteger(Number(meta[1]))) {
    throw new Error(`Cannot verify the remote prefix. ${verificationHint(kind)} No data copied.`)
  }
  const length = Number(meta[1])
  if (length === -1 && upload) return { offset: 0 }
  if (length < 0 || meta[2] === 'missing') throw new Error('Missing source file or invalid prefix metadata.')
  const [offset, total] = upload ? [length, size] : [size, length]
  if (offset > total) throw new Error('Resume destination is larger than the source. No data copied.')
  if (offset && await fileHash(local, signal, offset) !== meta[2].toLowerCase()) {
    throw new Error('SHA-256 mismatch in the existing prefix. Destination left unchanged.')
  }
  return { offset, total, complete: !!info && offset === total }
}

/**
 * 在主机与本地之间传输文件。
 *
 * 普通路径就是一次 `scp`。加了 `sudo` 之后走「远端临时文件中转」，因为 scp 没有
 * 任何办法以 root 身份打开文件：先把受保护内容以 root 复制到 /tmp 并交给当前用户，
 * 再 scp，最后清理。上传方向反过来——先落到 /tmp，再用 `install` 以 root 搬到
 * 目标路径，顺带应用 mode/owner。
 *
 * @param options - 调用参数，含 sudo / normalizeEol / mode / owner / preserveMode。
 * @returns 归一化后的传输结果。
 */
export async function transferFile({
  record,
  secret,
  direction,
  local,
  remote,
  recursive,
  askpassPath,
  knownHostsPath,
  connectTimeoutSec,
  timeoutMs,
  maxOutputBytes,
  signal,
  bindAddress,
  sshConfigFile,
  sudo = false,
  sudoPassword,
  normalizeEol = false,
  resume = false, verify = resume, uploadProgress = false, expectedBytes, retries, limitKbps, sftpExecutable = 'sftp',
  mode,
  owner,
  preserveMode = false,
  // 目录传输默认复制「目录内容」：目标已存在就合并，不存在就建成该目录。
  // 这与 scp 的 `target/<basename>` 嵌套语义不同，正是为了避免
  // 上传后还要 `cp -f src/* . && rm -rf src` 收拾一层。传 flatten: false 可回到 scp 语义。
  flatten = true,
  shell: shellOption,
  scpExecutable = 'scp',
  sshExecutable = 'ssh',
  env = process.env,
  onSpawn,
  onData,
}) {
  const notes = []
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const stageRemote = `/tmp/.dsh-xfer-${token}`
  const q = shellQuote
  const kind = shellKind(pickShell(record.shell, shellOption))
  if ((verify || resume) && recursive) throw new Error('Verification and resume require single files.')
  if (resume && sudo) throw new Error('Cannot resume a sudo-staged copy.')
  if (resume && !verify) notes.push('Unverified resume. Existing bytes and final SHA-256 were not checked.')

  /** 在远端跑一段脚本；sudo 形态由调用点决定。 */
  const exec = (command, sudoMode = 'none', observer) => runRemote({
    record,
    secret,
    command,
    shell: shellOption,
    askpassPath,
    knownHostsPath,
    connectTimeoutSec,
    timeoutMs,
    maxOutputBytes,
    signal,
    bindAddress,
    sshConfigFile,
    sudoMode,
    sudoPassword,
    sshExecutable,
    env,
    ...observer,
  })

  /** 传输失败时统一收口：保留已产生的输出并把归因挂在 notes 上。 */
  const failWith = (result, extra) => ({
    ...result,
    stderr: decodeOctalEscapes(result.stderr ?? ''),
    // 本地校验失败时子进程可能没有 stderr，卡片仍要能说明失败原因。
    failureDetail: extra,
    notes: [...notes, ...(Array.isArray(result.notes) ? result.notes : []), ...(extra === undefined ? [] : [extra])],
    category: diagnoseCategory(result, { port: record.port, timeoutMs, bindAddress, authType: record.auth?.type }),
  })

  let effectiveLocal = local
  let tempLocal
  let effectiveRemote = remote
  let stageCreated = false
  let stagedForUpload = false
  let verifiedHash
  let partialSuccess = false
  let partialDetail

  try {
    // —— 上传前把 CRLF 规范成 LF ——
    // Windows 上写出来的 .sh 带 CRLF，远端 bash 会报 `$'\r': 未找到命令`，
    // 而报错行号指向的往往是空行，极难定位。
    if (normalizeEol === true && direction === 'upload' && recursive !== true) {
      try {
        const content = await readFile(local)
        if (looksBinary(content) === true) {
          notes.push(t('xfer.eolSkippedBinary', { remote }))
        } else {
          const text = content.toString('utf8')
          const converted = text.includes('\r\n') ? text.replace(/\r\n/g, '\n') : text
          if (converted !== text) {
            tempLocal = path.join(tmpdir(), `dsh-xfer-${token}`)
            await writeFile(tempLocal, converted, 'utf8')
            effectiveLocal = tempLocal
            notes.push(t('xfer.eolNormalized', { remote }))
          }
        }
      } catch {
        // 本地文件读不出来时交给 scp 自己报错，不在这一层抢答。
      }
    }

    // —— sudo：远端临时文件中转 ——
    if (sudo === true) {
      if (recursive === true) {
        throw new Error(t('xfer.sudoFailed'))
      }
      if (direction === 'download') {
        // 这段脚本是以 root 跑的：`$(id -un)` 在这里求值出来就是 root，暂存文件会变成
        // root:root 600，随后**以登录账号身份**运行的 scp 根本打不开（remote open: Permission denied）。
        // 所以必须显式 chown 给连接账号，而不是当前（root）身份。
        const staged = await exec(
          `cat -- ${q(remote)} > ${q(stageRemote)} && chown ${q(record.username)}:$(id -gn ${q(record.username)}) ${q(stageRemote)} && chmod 600 ${q(stageRemote)}`,
          'script',
        )
        if (staged.exitCode !== 0) return failWith(staged, t('xfer.sudoFailed'))
        effectiveRemote = stageRemote
        stageCreated = true
        notes.push(t('xfer.sudoReadStaged', { remote }))
      } else {
        effectiveRemote = stageRemote
        stagedForUpload = true
        stageCreated = true
        notes.push(t('xfer.sudoWriteStaged', { remote }))
      }
    }

    // —— 权限与属主 ——
    const wantOwner = typeof owner === 'string' && owner.trim().length > 0 ? owner.trim() : undefined
    let wantMode = normalizeMode(mode)
    if (wantMode === undefined && preserveMode === true && direction === 'upload' && recursive !== true) {
      wantMode = await localFileMode(effectiveLocal)
    }

    // —— scp ——
    // 目录传输默认复制目录**内容**（见 flatten）；单文件传输不受影响。
    const contentsMode = recursive === true && flatten !== false
    const scpLocal = direction === 'upload' && contentsMode ? withContentsPath(effectiveLocal) : effectiveLocal
    const scpRemote = direction === 'download' && contentsMode ? withContentsPath(effectiveRemote) : effectiveRemote
    const args = buildScpArgs({
      record, direction, limitKbps, local: scpLocal, remote: scpRemote, recursive, knownHostsPath, connectTimeoutSec, sshConfigFile, bindAddress,
    })
    const childEnv = { ...env, ...sshEnvironment(record, askpassPath, secret) }
    let invocation = { executable: scpExecutable, args }
    if (resume) {
      const { buildSftpBatchLines, buildSftpInvocation } = await import('./ftp.js')
      const batchLines = buildSftpBatchLines({ operation: direction, localPath: effectiveLocal, remotePath: effectiveRemote, resume })
      invocation = { ...buildSftpInvocation({ site: record, batchLines, limitKbps, knownHostsPath, connectTimeoutSec, sshConfigFile, bindAddress }),
        executable: sftpExecutable }
    }
    const progress = { local: effectiveLocal, direction, retries, signal, onData, total: expectedBytes, resume }
    const result = await copyWithRetry(progress, async () => {
      let offset = resume ? undefined : 0
      if (resume && verify) {
        onData?.('Checking SHA-256 prefix…\n', 'stdout')
        let check
        try { check = await checkResume(exec, kind, effectiveLocal, effectiveRemote, direction, signal) }
        catch (error) {
          signal?.throwIfAborted()
          return { exitCode: 1, stderr: error.message, stdout: '', aborted: false, timedOut: false }
        }
        offset = check.offset
        if (direction === 'download') progress.total = check.total
        if (check.complete) {
          notes.push('Destination already matches. No data copied.')
          return { exitCode: 0, stdout: '', stderr: '' }
        }
      }
      const copy = () => runProcess(invocation.executable, invocation.args, {
        input: invocation.input, env: childEnv, timeoutMs, signal, maxOutputBytes, onSpawn, onData,
      })
      if (!uploadProgress || direction !== 'upload' || recursive) return copy()
      const monitor = (observerSignal, report) => exec(remoteSizeCommand(kind, effectiveRemote), 'none',
        { signal: observerSignal, onData: report, maxOutputBytes: 4096 })
      return watchUpload({ local: effectiveLocal, offset, signal, onData, monitor }, copy)
    })
    if (result.exitCode === 0 && verify) {
      onData?.('SHA-256…\n', 'stdout')
      const localHash = await fileHash(effectiveLocal, signal)
      const remoteHash = await exec(remoteFileCommand(kind, effectiveRemote))
      if (remoteHash.exitCode !== 0) return failWith(remoteHash, `Remote SHA-256 verification failed. ${verificationHint(kind)}`)
      const digest = /^([a-f0-9]{64})(?:\s+-)?\s*$/im.exec(remoteHash.stdout)?.[1]?.toLowerCase()
      if (!digest) return failWith({ ...result, exitCode: 1 }, `No remote SHA-256 returned. ${verificationHint(kind)}`)
      if (digest !== localHash) return failWith({ ...result, exitCode: 1 }, `SHA-256 mismatch: local ${localHash}, remote ${digest}`)
      if (!stagedForUpload) notes.push(`SHA-256 verified: ${localHash}`)
      else verifiedHash = localHash
    }
    const err = decodeOctalEscapes(result.stderr ?? '')
    notes.push(...diagnose(result, { port: record.port, timeoutMs, bindAddress, authType: record.auth?.type }))
    // 连接层面的错误优先。`No such file or directory` 在同一次失败里可能只是连接中断的连带
    // 结果，此时再提示"路径不存在"会把排查引向外层——先给出传输层结论就够了。
    const transportBroken = /Connection (reset|closed|refused|timed out)|kex_exchange_identification|No route to host/i.test(err)
    if (transportBroken !== true && /No such file or directory|没有那个文件或目录/i.test(err)) {
      notes.push(t('ssh.transferPathMissing'))
    }

    // —— 上传落位 / 权限属主收尾 ——
    if (result.exitCode === 0 && direction === 'upload') {
      if (stagedForUpload === true) {
        const install = ['install']
        if (wantMode !== undefined) install.push('-m', wantMode)
        if (wantOwner !== undefined) {
          const [user, group] = wantOwner.split(':')
          install.push('-o', q(user))
          if (typeof group === 'string' && group.length > 0) install.push('-g', q(group))
        }
        install.push('--', q(stageRemote), q(remote))
        const placed = await exec(`${install.join(' ')} && rm -f ${q(stageRemote)}`, 'script')
        if (placed.exitCode !== 0) return failWith(placed, t('xfer.sudoFailed'))
        stageCreated = false
        if (verifiedHash) {
          const final = await exec(remoteFileCommand('posix', remote), 'script')
          if (final.exitCode !== 0) return failWith(final, 'Could not verify the installed file.')
          if (final.stdout.trim().split(/\s+/)[0] !== verifiedHash) return failWith({ ...result, exitCode: 1 }, 'SHA-256 mismatch after install.')
          notes.push(`SHA-256 verified: ${verifiedHash}`)
        }
        if (wantMode !== undefined) notes.push(t('xfer.modeApplied', { mode: wantMode }))
        if (wantOwner !== undefined) notes.push(t('xfer.ownerApplied', { owner: wantOwner }))
      } else if (wantMode !== undefined || wantOwner !== undefined) {
        const post = []
        if (wantMode !== undefined) post.push(`chmod ${wantMode} ${q(remote)}`)
        if (wantOwner !== undefined) post.push(`chown ${q(wantOwner)} ${q(remote)}`)
        const adjusted = await exec(post.join(' && '), 'none')
        if (adjusted.exitCode === 0) {
          if (wantMode !== undefined) notes.push(t('xfer.modeApplied', { mode: wantMode }))
          if (wantOwner !== undefined) notes.push(t('xfer.ownerApplied', { owner: wantOwner }))
        } else {
          partialSuccess = true
          const requested = [
            wantMode !== undefined ? `mode ${wantMode}` : undefined,
            wantOwner !== undefined ? `owner ${wantOwner}` : undefined,
          ].filter(Boolean).join(', ')
          partialDetail = t('xfer.postConfigFailed', { remote, requested })
          notes.push(partialDetail)
        }
      }
    }

    if (result.uploadSummary) notes.push(result.uploadSummary)
    return {
      ...result,
      ...(partialSuccess ? { partialSuccess: true, partial: true, failureDetail: partialDetail } : {}),
      stderr: err,
      notes,
      category: diagnoseCategory(result, { port: record.port, timeoutMs, bindAddress, authType: record.auth?.type }),
    }
  } finally {
    // 中转文件无论成败都不留在远端 /tmp 里。
    if (stageCreated === true) await exec(`rm -f ${q(stageRemote)}`, 'none').catch(() => undefined)
    if (tempLocal !== undefined) await rm(tempLocal, { force: true }).catch(() => undefined)
  }
}

/**
 * 构造把口令交给 askpass 的环境变量。
 * @param askpassPath - askpass 包装器路径。
 * @param secret - 本次连接使用的口令。
 * @returns 需要并入子进程环境的环境变量。
 */
export function askpassEnvironment(askpassPath, secret) {
  if (typeof secret !== 'string' || secret.length === 0) return {}
  return {
    SSH_ASKPASS: askpassPath,
    SSH_ASKPASS_REQUIRE: 'force',
    DSH_SSH_NODE: process.execPath,
    DSH_SSH_ASKPASS_SECRET: secret,
  }
}

// 保持工具的字符串返回值，按主机标出给智能体的诊断。卡片无需按语言猜测 stderr 的边界。
export function withDiagnostics(text, advice) {
  if (!advice.length) return text
  // 每行缩进，避免终端打印单独的起始标记时匹配到后面的诊断结束位置。
  const details = advice.join('\n').replaceAll('\n', '\n  ')
  return `${text}\n[ssh-vault diagnostics]\n  ${details}\n[/ssh-vault diagnostics]`
}

/**
 * 从渲染好的结果文本里取出退出状态，供对话里的终端卡片显示状态标签。
 *
 * 取最后一条状态，保留各主机和命令本身输出的同形文本。兼容旧版行尾的附加说明。
 *
 * @param text - 工具的展示文本。
 * @returns 去掉状态标记的正文，以及退出码或终止信号。
 */
export function parseExitStatus(text) {
  // 浏览器端的 resultTextOf 使用同样的分段规则。
  text = text.replace(/\n\[ssh-vault diagnostics\](?:\n  [^\n]*)+\n\[\/ssh-vault diagnostics\](?=\n|$)/g, '')
  const matches = text.matchAll(/\n\[(?:killed by signal: ([^\]\n]+)|exit code: (-?\d+))\](?=\n|$)/g)
  let last
  for (const match of matches) last = match
  if (!last) return { body: text.replace(/\n+$/, ''), exitCode: 0 }
  const body = (text.slice(0, last.index) + text.slice(last.index + last[0].length)).replace(/\n+$/, '')
  return last[1] ? { body, signal: last[1] } : { body, exitCode: Number(last[2]) }
}

/**
 * 把工具输出包成终端样式的 Markdown 代码块。
 *
 * `presentCall` / `presentResult` 才是官方的「终端卡片」契约，但它们在本机安装里
 * 找不到消费方——只在各工具包中被定义、被 `defineTool` 包装，没有任何代码调用它们，
 * 因此不能作为插件可依赖的路径。内置 pwsh 工具在后台任务那条路上返回的正是这种
 * ```console 代码块，所以它一定会被渲染。
 *
 * @param text - 工具的展示文本。
 * @returns 带 console 语言标记的围栏代码块。
 */
export function renderTerminalBlock(text) {
  return `\`\`\`console\n${String(text).replace(/\n+$/, '')}\n\`\`\``
}

/**
 * 一句话开头是常见命令名时，即使带中文参数也仍按命令处理。
 *
 * 判据只能靠启发式：`echo 你好` 和「帮我看看磁盘」都含中文、都没有元字符。用白名单
 * 认命令的开头是唯一能拉开两者的办法。漏判的方向是安全的——漏掉一条命令只会多跑一次
 * shell 并报语法错；误判成自然语言则会让一条本该执行的命令被静默拦下。
 */
const COMMON_COMMAND_HEAD = /^(?:sudo|doas|su|apt|apt-get|apk|dnf|yum|pacman|zypper|snap|ls|ll|la|cat|tac|cd|pwd|cp|mv|rm|rmdir|mkdir|touch|chmod|chown|chgrp|ln|echo|printf|grep|egrep|find|locate|awk|sed|sort|uniq|head|tail|wc|cut|tr|xargs|tee|du|df|free|ps|pgrep|pkill|kill|killall|top|htop|systemctl|service|journalctl|dmesg|ip|ifconfig|ss|netstat|ping|traceroute|dig|nslookup|curl|wget|tar|zip|unzip|gzip|gunzip|python|python3|pip|pip3|node|npm|pnpm|yarn|git|docker|podman|kubectl|helm|mysql|psql|redis-cli|vim|vi|nano|emacs|date|hostname|whoami|id|groups|uname|uptime|hostnamectl|mount|umount|lsblk|blkid|fdisk|ufw|iptables|firewall-cmd|useradd|userdel|usermod|groupadd|passwd|ssh|scp|sftp|rsync|bash|sh|zsh|fish|env|export|source|which|whereis|type|file|stat|readlink|md5sum|sha1sum|sha256sum|openssl|crontab|at|watch|nohup|screen|tmux|reboot|shutdown|sleep|yes|seq|basename|dirname|realpath|test|expr)\b/i

/**
 * 判断一段文字看起来是自然语言，而不是 shell 命令。
 *
 * 先看是不是明确的命令形态：shell 元字符、路径前缀、或常见命令名开头——三者任一命中
 * 就是命令，哪怕参数里带中文。都不命中且含中日韩文字时，才认为是在让模型做事。
 *
 * 用在 `/hosts 别名; …` 的后半段上：命令的产出不会回流给模型，所以识别出自然语言时
 * 只能停下并交还给用户，不能硬当成命令执行。
 *
 * @param text - 分号之后的内容。
 * @returns 看起来是自然语言时为 true。
 */
export function looksLikeNaturalLanguage(text) {
  const trimmed = String(text ?? '').trim()
  if (trimmed.length === 0) return false
  // shell 元字符，或者以路径开头：就是命令，哪怕参数里带中文。
  if (/[|&<>$()`]/.test(trimmed)) return false
  if (/^(?:\.{0,2}\/|~\/)/.test(trimmed)) return false
  // 以常见命令名开头：也是命令，例如 `echo 你好`。
  if (COMMON_COMMAND_HEAD.test(trimmed)) return false
  return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(trimmed)
}

/** 一次 SSH 调用的超时上限，防止误配置导致永久挂起。 */
export const MAX_TIMEOUT_MS = 30 * 60 * 1000
