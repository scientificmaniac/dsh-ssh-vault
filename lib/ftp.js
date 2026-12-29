/**
 * FTP / FTPS / SFTP 传输引擎 —— 把「站点记录 + 一次操作」翻译成一条子进程调用。
 *
 * 三种协议的共同点是「用户、口令、路径、动作」，差别全在传输层：
 *
 * - **FTP** 与 **FTPS** 交给本机的 curl。curl 的配置文件模式（`-K -`）让我们能把
 *   口令从 stdin 喂进去，命令行参数与进程表里都看不到它；FTPS 又分两种形态——
 *   显式（先明文连接再用 AUTH TLS 升级，端口通常仍是 21）与隐式（一上来就 TLS，
 *   端口通常 990），前者用 `ftp://` 加 `--ssl-reqd`，后者用 `ftps://`。
 * - **SFTP** 是 SSH 之上的子系统，因此直接复用 OpenSSH 的 `sftp.exe`、保险库里的
 *   `known_hosts` 与 `lib/ssh.js` 的 askpass 方案：口令只进子进程环境变量，
 *   批处理脚本里不存在任何凭据。
 *
 * 为什么不用 `ftp.exe`：Windows 自带的那个客户端是交互式老古董，没有批处理模式、
 * 不支持 TLS、也无法避开交互式提问；curl 是系统组件（Windows 10 起内置），
 * 且行为在 Linux/macOS 上一致。
 *
 * 零依赖：只用 node:child_process 与 node:fs。
 *
 * @module dsh-ssh-vault/ftp
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { authOptions, connectionOptions, runProcess } from './ssh.js'

/** 支持的协议标识。 */
export const SITE_PROTOCOLS = ['ftp', 'ftps', 'sftp']

/** FTPS 的两种 TLS 形态。 */
export const FTPS_MODES = ['explicit', 'implicit']

/** 各协议在未指定端口时的默认端口。 */
export const DEFAULT_PORTS = Object.freeze({
  ftp: 21,
  'ftps:explicit': 21,
  'ftps:implicit': 990,
  sftp: 22,
})

/** 单个站点一次操作可处理的最大文件数，防止模型一次塞进上千条。 */
export const MAX_BATCH_FILES = 64

/**
 * 把任意输入归一化成受支持的协议名。
 * @param value - 调用方给的值。
 * @returns `ftp` / `ftps` / `sftp`。
 * @throws 协议名不受支持时。
 */
export function normalizeProtocol(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  // `ftpes` 是显式 FTPS 的另一种常见写法；`sftp` 常被写成 `ssh`。
  const alias = text === 'ftpes' ? 'ftps' : (text === 'ssh' ? 'sftp' : text)
  if (!SITE_PROTOCOLS.includes(alias)) {
    throw new Error(`Unsupported protocol "${String(value)}". Use one of: ${SITE_PROTOCOLS.join(', ')}.`)
  }
  return alias
}

/**
 * 归一化 FTPS 的 TLS 形态。
 * @param value - `explicit` / `implicit` / 空。
 * @param protocol - 已归一化的协议名。
 * @returns `explicit` / `implicit`；非 FTPS 时为 `undefined`。
 */
export function normalizeFtpsMode(value, protocol) {
  if (protocol !== 'ftps') return undefined
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (text.length === 0) return 'explicit'
  if (!FTPS_MODES.includes(text)) {
    throw new Error(`Unsupported ftps mode "${value}". Use one of: ${FTPS_MODES.join(', ')}.`)
  }
  return text
}

/**
 * 取站点实际使用的端口。
 * @param site - 站点记录。
 * @returns 端口号。
 */
export function sitePort(site) {
  if (Number.isInteger(site.port) && site.port > 0 && site.port < 65536) return site.port
  if (site.protocol === 'ftps') return DEFAULT_PORTS[`ftps:${site.ftpsMode ?? 'explicit'}`]
  return DEFAULT_PORTS[site.protocol] ?? 21
}

/**
 * 把远端路径统一成以 `/` 开头、无多余分隔的形态。
 *
 * FTP 的路径参数既可能来自模型的 `pub/upload/` 也可能来自用户口述的 `./a.txt`，
 * 统一归一化后才能稳定拼进 URL（URL 里多一个 `//` 会被服务器当成空目录段）。
 *
 * @param input - 原始路径。
 * @param basePath - 站点根路径（可省略）。
 * @returns 归一化后的绝对远端路径。
 */
export function resolveRemotePath(input, basePath) {
  const base = typeof basePath === 'string' ? basePath.trim().replace(/\/+$/, '') : ''
  const raw = typeof input === 'string' ? input.trim() : ''
  const joined = raw.startsWith('/') || base.length === 0 ? raw : `${base}/${raw}`
  // 折叠 `//` 与 `.` 段；`..` 保留原样交给服务器判定，避免本地算出越界路径。
  const parts = joined.split('/').filter((part) => part.length > 0 && part !== '.')
  return `/${parts.join('/')}`
}

/**
 * 对远端路径做 URL 编码，保留 `/` 分隔符。
 *
 * 含中文、空格、`#`、`?` 的文件名在 FTP 里很常见；不编码会被 curl 当成 URL 片段
 * （`#` 之后直接变成锚点），于是传输目标悄悄变成另一个文件。
 *
 * @param remotePath - 归一化后的远端路径。
 * @returns 已编码的路径，始终以 `/` 开头。
 */
export function encodeRemotePath(remotePath) {
  return `/${String(remotePath)
    .split('/')
    .filter((part) => part.length > 0)
    .map((part) => encodeURIComponent(part))
    .join('/')}`
}

/**
 * 组装 FTP/FTPS 的传输 URL。
 * @param options - 站点与远端路径。
 * @returns 完整 URL。
 */
export function buildSiteUrl({ site, remotePath, asDirectory = false }) {
  const scheme = site.protocol === 'ftps' && (site.ftpsMode ?? 'explicit') === 'implicit' ? 'ftps' : 'ftp'
  const encoded = encodeRemotePath(remotePath)
  // 目录型操作（LIST）在 curl 里靠结尾的 `/` 表示「这是一个目录」：
  // 少了它 curl 会先尝试把它当成文件（SIZE/RETR），得到的错误与真实原因无关。
  const suffix = asDirectory && !encoded.endsWith('/') ? '/' : ''
  return `${scheme}://${hostForUrl(site.host)}:${sitePort(site)}${encoded}${suffix}`
}

/**
 * 把主机写成 URL 里合法的形态。
 *
 * IPv6 字面量在 URL 里必须带方括号，否则冒号会被当成端口分隔符而解析失败。
 *
 * @param host - 站点记录里的主机地址。
 * @returns URL 中的主机部分。
 */
export function hostForUrl(host) {
  const text = String(host ?? '')
  // 已经带方括号或是域名/IPv4 时原样返回。
  if (text.startsWith('[') || !text.includes(':')) return text
  return `[${text}]`
}

/**
 * 转义 curl 配置文件里的一个值。
 *
 * 配置文件的字符串语法与 shell 类似：反斜杠与双引号必须转义，换行无法表示，
 * 因此口令里的换行会直接报错而不是被静默截断。
 *
 * @param value - 原始值。
 * @returns 可直接写进 `key = "..."` 的内容。
 * @throws 值中含换行时。
 */
export function escapeCurlConfigValue(value) {
  const text = String(value ?? '')
  if (/[\r\n]/.test(text)) {
    throw new Error('A value passed to curl contains a line break, which curl config files cannot represent.')
  }
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/**
 * 组装 curl 的配置文本（经 stdin 传入，口令因此不进 argv）。
 *
 * @param options - 站点、口令、操作与超时。
 * @returns curl 的配置文件正文。
 */
export function buildCurlConfigText({
  site,
  password,
  remotePath,
  operation,
  localPath,
  connectTimeoutSec = 10,
  timeoutSec = 120,
  longListing = true,
  createDirs = false, resume = false, limitKbps,
}) {
  const lines = []
  const user = typeof site.username === 'string' && site.username.length > 0 ? site.username : 'anonymous'
  // `--user` 里的冒号是分隔符：用户名含冒号时 curl 无法区分，必须先拒绝。
  if (user.includes(':')) {
    throw new Error(`FTP usernames cannot contain a colon (got "${user}").`)
  }
  lines.push(`user = "${escapeCurlConfigValue(`${user}:${typeof password === 'string' ? password : ''}`)}"`)
  // **绝对路径的基准点**：curl 把 `ftp://host/a/b` 里的 `/a/b` 当成
  // **相对于登录目录**的路径（它先 PWD，再逐段 CWD），而我们与用户说的「/pub」
  // 是从服务器根算起的。于是 `ftp://host/srv/ftp/files/pub/` 实际会去
  // CWD `srv`（相对于登录目录），必然 550。
  // 先发一条 `CWD /` 把基准点挪到根，URL 里的绝对路径才符合直觉。
  // 实测（vsftpd 3.0.2）：不加这一行 → `curl: (9) Server denied you to change
  // to the given directory`；加上 → 正常列举。
  lines.push('quote = "CWD /"')
  lines.push(`url = "${escapeCurlConfigValue(buildSiteUrl({ site, remotePath, asDirectory: operation === 'list' }))}"`)
  lines.push(`connect-timeout = ${Math.max(1, Math.floor(connectTimeoutSec))}`)
  lines.push(`max-time = ${Math.max(1, Math.floor(timeoutSec))}`)
  // 静默：只保留错误。进度条会在工具输出里刷成几十行回车。
  // 注意 curl 配置文件里**无参开关必须独占一行**：写成 `silent = true` 会得到
  // "had unsupported trailing garbage"，整个配置直接解析失败。
  lines.push('silent')
  lines.push('show-error')
  lines.push('no-progress-meter')
  lines.push('globoff')
  // 站点配置里不存在代理设置时不要吃环境变量里的 HTTP(S)_PROXY：
  // 那会让 FTP 走 HTTP 代理，得到一条与真实原因毫无关系的报错。
  lines.push('noproxy = "*"')
  if (site.protocol === 'ftps' && (site.ftpsMode ?? 'explicit') === 'explicit') lines.push('ssl-reqd')
  if (site.insecure === true && site.protocol === 'ftps') lines.push('insecure')
  if (typeof site.caCert === 'string' && site.caCert.length > 0) {
    lines.push(`cacert = "${escapeCurlConfigValue(site.caCert)}"`)
  }
  if (typeof site.bindAddress === 'string' && site.bindAddress.length > 0) {
    lines.push(`interface = "${escapeCurlConfigValue(site.bindAddress)}"`)
  }
  if (['upload', 'download'].includes(operation)) {
    if (resume) lines.push('continue-at = "-"')
    if (limitKbps) lines.push(`limit-rate = ${limitKbps * 125}`)
  }
  if (operation === 'upload') {
    lines.push(`upload-file = "${escapeCurlConfigValue(localPath)}"`)
    if (createDirs === true) lines.push('ftp-create-dirs')
  } else if (operation === 'download') {
    lines.push(`output = "${escapeCurlConfigValue(localPath)}"`)
  } else if (operation === 'stat') {
    // FTP 没有 HEAD 命令，但 curl 的 `--head` 在 FTP 上会发 SIZE（失败再试 MDTM），
    // 正好是「这个对象多大、改于何时」，而且不下载任何内容。
    lines.push('head')
  } else if (operation === 'list') {
    if (longListing !== true) lines.push('list-only')
  }
  return `${lines.join('\n')}\n`
}

/**
 * 组装一次 curl 调用。
 *
 * 所有会变的东西（含口令与 URL）都在 stdin 里，argv 只有 `-K -`——这正是 FTP 与
 * HTTP 的关键区别：`--user` 的值一旦出现在命令行上，同机的任何用户都能在进程表里
 * 看到它。
 *
 * @param options - 传输参数。
 * @returns 可执行文件名、参数数组，以及需要写进 stdin 的配置文本。
 */
export function buildCurlInvocation(options) {
  const isQuote = ['delete', 'mkdir', 'rmdir', 'rename', 'chmod'].includes(options.operation)
  const input = isQuote
    ? buildCurlQuoteConfigText(options)
    : buildCurlConfigText(options)
  const executable = options.curlExecutable ?? 'curl'
  if (executable !== 'curl' && (typeof executable !== 'string' || !/^[a-z]:[\\/].+\.exe$/i.test(executable)
    || /[\0\r\n"]/.test(executable))) throw new Error('curlExecutable must be an absolute path to a trusted local .exe.')
  return { executable, args: ['-K', '-'], input }
}

/**
 * 组装一次「用控制通道指令完成的动作」（删除、建目录、改名）。
 *
 * 这类动作没有数据传输，curl 的 `--quote` 是唯一正确的入口：它把原样字符串发到
 * 控制通道，不经过 URL 解析，因此路径里的空格与中文不会被重新编码。
 *
 * @param options - 站点、动作与路径。
 * @returns curl 的配置文件正文。
 */
export function buildCurlQuoteConfigText({
  site, password, operation, remotePath, targetPath, mode, bindAddress, connectTimeoutSec = 10, timeoutSec = 60,
}) {
  const lines = []
  const user = typeof site.username === 'string' && site.username.length > 0 ? site.username : 'anonymous'
  const quote = (text) => `"${escapeCurlConfigValue(text)}"`
  lines.push(`user = "${escapeCurlConfigValue(`${user}:${typeof password === 'string' ? password : ''}`)}"`)
  // 引号指令需要一条登录目标：用根路径，随后由 quote 指令完成全部动作。
  lines.push(`url = "${escapeCurlConfigValue(`${site.protocol === 'ftps' && (site.ftpsMode ?? 'explicit') === 'implicit' ? 'ftps' : 'ftp'}://${hostForUrl(site.host)}:${sitePort(site)}/`)}"`)
  lines.push(`connect-timeout = ${Math.max(1, Math.floor(connectTimeoutSec))}`)
  lines.push(`max-time = ${Math.max(1, Math.floor(timeoutSec))}`)
  lines.push('silent')
  lines.push('show-error')
  lines.push('no-progress-meter')
  lines.push('noproxy = "*"')
  // 与数据传输路径一致：先把基准点挪到服务器根，`DELE /pub/a` 这类指令里的
  // 绝对路径才真的从根算起。少了它，vsftpd 会按「相对登录目录」解析，得到 550。
  lines.push('quote = "CWD /"')
  if (site.protocol === 'ftps' && (site.ftpsMode ?? 'explicit') === 'explicit') lines.push('ssl-reqd')
  if (site.insecure === true && site.protocol === 'ftps') lines.push('insecure')
  if (site.caCert) lines.push('cacert = "' + escapeCurlConfigValue(site.caCert) + '"')
  const binding = typeof bindAddress === 'string' && bindAddress.length > 0 ? bindAddress : site.bindAddress
  if (typeof binding === 'string' && binding.length > 0) lines.push(`interface = "${escapeCurlConfigValue(binding)}"`)
  if (operation === 'delete') lines.push(`quote = ${quote(`DELE ${remotePath}`)}`)
  else if (operation === 'mkdir') lines.push(`quote = ${quote(`MKD ${remotePath}`)}`)
  else if (operation === 'rmdir') lines.push(`quote = ${quote(`RMD ${remotePath}`)}`)
  else if (operation === 'rename') {
    lines.push(`quote = ${quote(`RNFR ${remotePath}`)}`)
    lines.push(`quote = ${quote(`RNTO ${targetPath}`)}`)
  } else if (operation === 'chmod') {
    lines.push(`quote = ${quote(`SITE CHMOD ${mode} ${remotePath}`)}`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * 组装 SFTP 的批处理脚本。
 *
 * 用 `-b` 而不是把命令写进 argv：批处理模式在遇到第一条失败指令时就会中止并返回
 * 非零退出码，而 argv 模式（`sftp host cmd...`）会忽略错误继续执行。批处理文件里
 * 只出现路径，不出现任何凭据。
 *
 * 注意 OpenSSH 的批处理文件里**不能**写 `-o` 这类选项行：那些只接受命令行参数，
 * 混进来会被当成未知指令直接失败。
 *
 * @param options - 操作、路径与选项。
 * @returns 批处理脚本的行数组。
 */
export function buildSftpBatchLines({ operation, remotePath, localPath, targetPath, mode, recursive = false, resume = false, createDirs = false }) {
  for (const value of [localPath, remotePath, targetPath, mode]) {
    if (value != null && /["\r\n\0]/.test(value)) throw new Error('Invalid SFTP batch argument.')
  }
  if (resume && recursive) throw new Error('resume requires a single file.')
  const lines = []
  if (createDirs && operation === 'upload') {
    const parts = remotePath.split('/').slice(0, -1)
    let dir = ''
    for (const part of parts) {
      if (!part) continue
      dir += '/' + part
      lines.push(`-mkdir "${dir}"`)
    }
  }
  const flag = recursive === true ? '-r ' : ''
  if (operation === 'upload') lines.push(`${resume ? 'reput' : 'put'} ${flag}"${localPath}" "${remotePath}"`)
  else if (operation === 'download') lines.push(`${resume ? 'reget' : 'get'} ${flag}"${remotePath}" "${localPath}"`)
  else if (operation === 'list' || operation === 'stat') lines.push(`ls -l "${remotePath}"`)
  else if (operation === 'delete') lines.push(`rm "${remotePath}"`)
  else if (operation === 'mkdir') lines.push(`mkdir "${remotePath}"`)
  else if (operation === 'rmdir') lines.push(`rmdir "${remotePath}"`)
  else if (operation === 'rename') lines.push(`rename "${remotePath}" "${targetPath}"`)
  // chmod 的模式串在前、路径在后：写成 `chmod <mode> "<path>"`。
  else if (operation === 'chmod') lines.push(`chmod ${mode} "${remotePath}"`)
  return lines
}

/**
 * 组装一次 sftp.exe 调用。
 *
 * **`-o BatchMode=no` 必须出现在 `-b` 之前**，这是本文件里最反直觉的一条：
 * 只要给了 `-b`，sftp 就会给底层 ssh 补一个 `BatchMode=yes`；`BatchMode=yes` 会
 * 关掉一切交互式提示，而 askpass 恰恰是通过「假装自己是交互式提示」来交口令的，
 * 于是**口令认证的 SFTP 站点在 `-b` 模式下必然 Permission denied**。
 * ssh 的选项解析是「先设置的生效」，所以把 `BatchMode=no` 放在前面才能压住 sftp
 * 后补的那一个。实测（CentOS 7.9 / OpenSSH 7.4p1）：
 *   - `-b file  -o BatchMode=no` → Permission denied
 *   - `-o BatchMode=no  -b file` → 正常，退出码 0/1 符合预期
 *
 * @param options - 站点、连接设置与超时。
 * @returns 可执行文件名、参数数组，以及需要写入 stdin 的批处理内容。
 */
export function buildSftpInvocation({
  site, knownHostsPath, connectTimeoutSec = 10, batchLines, limitKbps, sshConfigFile, bindAddress,
}) {
  const args = [
    // 必须排在 -b 之前，见上面的说明。
    '-o', ['agent', 'fido', 'gssapi'].includes(site.auth?.type) ? 'BatchMode=yes' : 'BatchMode=no',
    '-b', '-',
    ...(Number.isInteger(site.port) && site.port > 0 ? ['-P', String(site.port)] : []),
    ...connectionOptions({ record: site, knownHostsPath, connectTimeoutSec, sshConfigFile }),
    ...authOptions(site.auth),
    ...(limitKbps ? ['-l', String(limitKbps)] : []),
    ...((bindAddress || site.bindAddress) ? ['-o', `BindAddress=${bindAddress || site.bindAddress}`] : []),
    '--',
    `${site.username}@${site.host}`,
  ]
  return { executable: 'sftp', args, input: `${batchLines.join('\n')}\n` }
}

/**
 * 把一次的传输结果归一化成工具层需要的形状。
 *
 * 与 `runRemote` 保持同一套字段命名，终端卡片与 `parseExitStatus` 因此不需要分叉。
 *
 * @param raw - `runProcess` 的返回值。
 * @param target - 诊断用的目标描述。
 * @returns 归一化结果。
 */
export function normalizeTransferResult(raw, target) {
  return {
    ...raw,
    category: classifyFtpCategory(raw, target),
  }
}

/**
 * 判断失败属于哪一层，决定「该改什么」。
 *
 * FTP 的失败其实比 SSH 更好分：控制通道的连接/认证错误有稳定文案，而传输阶段
 * 的错误码（550 / 553 / 425 …）直接说明是权限、路径还是被动模式的问题。
 *
 * @param result - 子进程结果。
 * @param target - 目标描述。
 * @returns `timeout` / `connection` / `auth` / `tls` / `path` / `permission` / `remote` / `none`。
 */
export function classifyFtpCategory(result, target = {}) {
  const err = String(result?.stderr ?? '')
  if (result?.timedOut === true) return 'timeout'
  if (/\b522\b.*(?:SSL|TLS|reuse)|session reuse required/i.test(err)) return 'tls-reuse'
  // curl 的 TLS 失败几乎都以数值错误码出现：35（握手）/ 51（证书链）/ 58（本地证书）/
  // 59（密码套件）/ 60（证书校验失败）/ 83（签发者）。先认码再看文案，因为 Schannel
  // 的英文消息随系统语言变化，只靠文字会漏判。
  if (/curl: \((?:35|51|58|59|60|64|66|77|80|83|90|91)\)/.test(err)) return 'tls'
  if (/certificate|SSL|TLS|unknown CA|self[ -]signed|certificate verify|handshake/i.test(err)
    && /error|failed|not trusted|problem/i.test(err)) return 'tls'
  // 认证层：67 = 登录被拒（CURLE_LOGIN_DENIED），以及服务器原始的 530。
  if (/curl: \(67\)|Login denied|530|Not logged in|Authentication failed|Permission denied \(publickey/i.test(err)) return 'auth'
  // 路径层：78 = 远端文件不存在；9 = 被拒绝进入目录（常见于少了中间目录或 chroot 之外）；
  // 21 = --quote 指令被拒（DELE/MKD 等的 550）。这些都不是「权限」而是「路径不对」，
  // 两者给出的修复建议完全不同，不能合并。
  if (/curl: \((?:78|9|21)\)|550|553|No such file|File exists|not a directory/i.test(err)) return 'path'
  if (/Could not resolve host|Failed to connect|Connection refused|Connection timed out|No route to host|Network is unreachable/i.test(err)) {
    return 'connection'
  }
  // SFTP 侧的失败不走 curl 的数值码：`sftp` 的批处理中止表现为 stderr 里的
  // "Can't <cmd>: ..." / "not found" / "Permission denied"，退出码 1。
  // 这些必须在通用 permission 分支**之前**认出来，否则「路径不存在」会被
  // 建议成「检查权限」，排查方向直接跑偏。
  if (/Can't (?:ls|stat|get|put|rm|mkdir|rmdir|rename|chmod)[^:]*:?.*?(?:not found|No such file|does not exist)/i.test(err)
    || /(?:not found|No such file|does not exist)\b/i.test(err) && /Can't /i.test(err)) {
    return 'path'
  }
  if (/curl: \(25\)|Permission denied|Access denied|operation not permitted/i.test(err)) return 'permission'
  if (typeof result?.exitCode === 'number' && result.exitCode !== 0) return 'remote'
  return 'none'
}

/**
 * 执行一次 curl 调用，并在结束后清理本地临时文件。
 *
 * @param options - 传输参数，外加 timeout / signal / maxOutput。
 * @returns 归一化后的结果。
 */
export async function runCurl({
  site, password, remotePath, operation, localPath, targetPath, mode,
  connectTimeoutSec, timeoutSec = 120, longListing = true, createDirs = false, resume, limitKbps,
  signal, maxOutputBytes, bindAddress, onSpawn, env = process.env, curlExecutable,
}) {
  const { executable, args, input } = buildCurlInvocation({
    site, password, remotePath, operation, localPath, targetPath, mode, bindAddress, connectTimeoutSec,
    timeoutSec, longListing, createDirs, resume, limitKbps, curlExecutable,
  })
  const raw = await runProcess(executable, args, {
    input,
    env,
    timeoutMs: Math.max(1, Math.floor(timeoutSec)) * 1000 + 5000,
    signal,
    maxOutputBytes,
    onSpawn,
  })
  return normalizeTransferResult(raw, { host: site.host, port: sitePort(site), operation })
}

/**
 * 执行一次 sftp 调用。
 *
 * 批处理脚本经 stdin（`-b -`）传入，因此不需要在磁盘上落任何临时文件——
 * 临时目录只在需要递归并需要真实文件时才用，这里保持零落地。
 *
 * @param options - 传输参数。
 * @returns 归一化后的结果。
 */
export async function runSftp({
  site, batchLines, knownHostsPath, connectTimeoutSec, timeoutSec, secret, askpassEnv, limitKbps, bindAddress,
  signal, maxOutputBytes, onSpawn, env = process.env,
}) {
  const invocation = buildSftpInvocation({ site, knownHostsPath, connectTimeoutSec, batchLines, limitKbps, bindAddress })
  const raw = await runProcess(invocation.executable, invocation.args, {
    input: invocation.input,
    env: { ...env, ...(askpassEnv ?? {}), ...(typeof secret === 'string' && secret.length > 0 ? { DSH_SSH_ASKPASS_SECRET: secret } : {}) },
    timeoutMs: Math.max(1, Math.floor(timeoutSec)) * 1000 + 5000,
    signal,
    maxOutputBytes,
    onSpawn,
  })
  return normalizeTransferResult(raw, { host: site.host, port: sitePort(site) })
}

/**
 * 为「需要本地临时目录」的场景准备一个唯一目录。
 * @returns 目录绝对路径与清理函数。
 */
export async function makeScratchDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-ftp-'))
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }).catch(() => undefined) }
}

/**
 * 把一段文本写进临时文件（供需要真实批处理文件的调用方使用）。
 * @param dir - 临时目录。
 * @param text - 文件内容。
 * @returns 文件绝对路径。
 */
export async function writeScratchFile(dir, text) {
  const target = path.join(dir, `batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.txt`)
  await writeFile(target, text, 'utf8')
  return target
}
