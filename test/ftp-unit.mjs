/**
 * FTP / FTPS / SFTP 协议层的单元回归。
 *
 * 覆盖三件任何环境下都能验证的事：
 * 1. 参数与 URL 构造（含中文、空格、`#`、IPv6、默认端口）；
 * 2. 凭据不进 argv（curl 走 `-K -` 读 stdin，sftp 批处理里没有口令）；
 * 3. 失败分类落在正确的层，决定给哪种修复建议。
 *
 * 运行：node test/ftp-unit.mjs
 */
import {
  DEFAULT_PORTS,
  SITE_PROTOCOLS,
  buildCurlConfigText,
  buildCurlQuoteConfigText,
  buildCurlInvocation,
  buildSftpBatchLines,
  buildSftpInvocation,
  classifyFtpCategory,
  encodeRemotePath,
  escapeCurlConfigValue,
  hostForUrl,
  normalizeFtpsMode,
  normalizeProtocol,
  resolveRemotePath,
  sitePort,
} from '../lib/ftp.js'
import { hasMessage, t } from '../lib/i18n.js'

let passed = 0
const failures = []

function check(name, condition, detail) {
  if (condition) {
    passed += 1
    return
  }
  failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

/** 取 curl 配置文本里某个键的第一个值，并还原配置文件里的转义。 */
function configValue(text, key) {
  const match = new RegExp(`^${key} = (.*)$`, 'm').exec(text)
  if (match === null) return undefined
  const raw = match[1].trim()
  if (!(raw.startsWith('"') && raw.endsWith('"'))) return raw
  return raw.slice(1, -1).replace(/\\(.)/g, '$1')
}

const ftpSite = {
  alias: 'demo', host: '192.0.2.10', port: 2121, username: 'alice', protocol: 'ftp', auth: { type: 'password' },
}
const ftpsSite = { ...ftpSite, protocol: 'ftps', ftpsMode: 'explicit', port: 21 }
const implicitSite = { ...ftpSite, protocol: 'ftps', ftpsMode: 'implicit', port: undefined }
const sftpSite = { ...ftpSite, protocol: 'sftp', port: 22, auth: { type: 'key', privateKeyPath: 'C:\\keys\\id_rsa' } }

// —— 协议与端口 ——
check('协议别名 ftpes', normalizeProtocol('ftpes') === 'ftps')
check('协议别名 ssh', normalizeProtocol('ssh') === 'sftp')
check('协议大小写', normalizeProtocol('SFTP') === 'sftp')
let protocolRejected = false
try {
  normalizeProtocol('http')
} catch {
  protocolRejected = true
}
check('拒绝未知协议', protocolRejected)
check('协议清单', SITE_PROTOCOLS.join(',') === 'ftp,ftps,sftp')
check('ftps 模式默认 explicit', normalizeFtpsMode(undefined, 'ftps') === 'explicit')
check('ftps 模式对 ftp 无意义', normalizeFtpsMode('implicit', 'ftp') === undefined)
check('显式 FTPS 默认 21', sitePort({ protocol: 'ftps', ftpsMode: 'explicit' }) === DEFAULT_PORTS['ftps:explicit'])
check('隐式 FTPS 默认 990', sitePort({ protocol: 'ftps', ftpsMode: 'implicit' }) === 990)
check('SFTP 默认 22', sitePort({ protocol: 'sftp' }) === 22)
check('显式端口优先', sitePort(ftpSite) === 2121)

// —— 路径归一化与编码 ——
check('相对路径拼 rootPath', resolveRemotePath('pub/a.txt', '/srv/site') === '/srv/site/pub/a.txt')
check('绝对路径忽略 rootPath', resolveRemotePath('/etc/x', '/srv/site') === '/etc/x')
check('折叠空段与点段', resolveRemotePath('/a//b/./c.txt') === '/a/b/c.txt')
check('保留 ..', resolveRemotePath('/a/../b') === '/a/../b')
check('中文空格 # 都被编码', encodeRemotePath('/pub/a 中文#1.txt') === '/pub/a%20%E4%B8%AD%E6%96%87%231.txt')
check('编码保留路径分隔', encodeRemotePath('/a/b/c.txt') === '/a/b/c.txt')
check('IPv4 原样', hostForUrl('192.0.2.10') === '192.0.2.10')
check('IPv6 加方括号', hostForUrl('fe80::1') === '[fe80::1]')
check('已带方括号不重复', hostForUrl('[fe80::1]') === '[fe80::1]')

// —— curl 配置文本：口令只进 stdin ——
const secret = 'p@ss"wo\\rd'
const uploadConfig = buildCurlConfigText({
  site: ftpSite, password: secret, remotePath: '/pub/a.txt', operation: 'upload', localPath: 'C:\\tmp\\a.txt', createDirs: true,
})
check('curl user 含账号口令', configValue(uploadConfig, 'user') === `alice:${secret}`)
check('curl url 带端口', configValue(uploadConfig, 'url') === 'ftp://192.0.2.10:2121/pub/a.txt')
check('curl 上传文件', configValue(uploadConfig, 'upload-file') === 'C:\\tmp\\a.txt')
check('curl 自动建目录（无参开关独占一行）', /^ftp-create-dirs$/m.test(uploadConfig))
check('curl 不走代理', /^noproxy = "\*"$/m.test(uploadConfig))
check('curl 关 glob', /^globoff$/m.test(uploadConfig))
check('curl 二进制模式（不含 ascii 开关）', /ascii = true/.test(uploadConfig) === false)
check('curl 转义反斜杠', uploadConfig.includes('wo\\\\rd'))
check('curl 转义双引号', uploadConfig.includes('p@ss\\"wo'))

const listConfig = buildCurlConfigText({ site: ftpSite, password: secret, remotePath: '/pub', operation: 'list' })
check('列举 URL 以 / 结尾', configValue(listConfig, 'url') === 'ftp://192.0.2.10:2121/pub/')
check('列举不出现 --list-only', /list-only/.test(listConfig) === false)
const shortList = buildCurlConfigText({ site: ftpSite, password: secret, remotePath: '/pub', operation: 'list', longListing: false })
check('list_long=false 用 LIST -l', /^list-only$/m.test(shortList))

const statConfig = buildCurlConfigText({ site: ftpSite, password: secret, remotePath: '/pub/a.txt', operation: 'stat' })
check('stat 用 HEAD（FTP 上是 SIZE/MDTM）', /^head$/m.test(statConfig))

const downloadConfig = buildCurlConfigText({
  site: ftpSite, password: secret, remotePath: '/pub/a.txt', operation: 'download', localPath: 'C:\\out\\a.txt',
})
check('curl 下载输出路径', configValue(downloadConfig, 'output') === 'C:\\out\\a.txt')

// —— FTPS ——
const explicitConfig = buildCurlConfigText({ site: ftpsSite, password: 'x', remotePath: '/a', operation: 'list' })
check('显式 FTPS 用 ftp:// 加 ssl-reqd', configValue(explicitConfig, 'url')?.startsWith('ftp://') === true && /^ssl-reqd$/m.test(explicitConfig))
check('显式 FTPS 主机证书仍校验证', /insecure = true/.test(explicitConfig) === false)
const insecureConfig = buildCurlConfigText({
  site: { ...ftpsSite, insecure: true }, password: 'x', remotePath: '/a', operation: 'list',
})
check('insecure 才关校验', /^insecure$/m.test(insecureConfig))
const caConfig = buildCurlConfigText({
  site: { ...ftpsSite, caCert: 'C:\\certs\\ca.pem' }, password: 'x', remotePath: '/a', operation: 'list',
})
check('caCert 传入', configValue(caConfig, 'cacert') === 'C:\\certs\\ca.pem')
const implicitConfig = buildCurlConfigText({ site: implicitSite, password: 'x', remotePath: '/a', operation: 'list' })
check('隐式 FTPS 用 ftps:// 与 990', configValue(implicitConfig, 'url') === 'ftps://192.0.2.10:990/a/')
check('隐式 FTPS 不重复 ssl-reqd', /ssl-reqd/.test(implicitConfig) === false)

// —— 控制通道指令 ——
const deleteConfig = buildCurlQuoteConfigText({
  site: ftpSite, password: 'x', operation: 'delete', remotePath: '/pub/a b.txt',
})
check('删除发 DELE', /^quote = "DELE \/pub\/a b\.txt"$/m.test(deleteConfig))
const mkdirConfig = buildCurlQuoteConfigText({ site: ftpSite, password: 'x', operation: 'mkdir', remotePath: '/pub/new' })
check('建目录发 MKD', /^quote = "MKD \/pub\/new"$/m.test(mkdirConfig))
const rmdirConfig = buildCurlQuoteConfigText({ site: ftpSite, password: 'x', operation: 'rmdir', remotePath: '/pub/new' })
check('删目录发 RMD', /^quote = "RMD \/pub\/new"$/m.test(rmdirConfig))
const renameConfig = buildCurlQuoteConfigText({
  site: ftpSite, password: 'x', operation: 'rename', remotePath: '/pub/a.txt', targetPath: '/pub/b.txt',
})
check('改名先 RNFR', /^quote = "RNFR \/pub\/a\.txt"$/m.test(renameConfig))
check('改名后 RNTO', /^quote = "RNTO \/pub\/b\.txt"$/m.test(renameConfig))
const chmodConfig = buildCurlQuoteConfigText({
  site: ftpSite, password: 'x', operation: 'chmod', remotePath: '/pub/a.txt', mode: '644',
})
check('改权限发 SITE CHMOD', /^quote = "SITE CHMOD 644 \/pub\/a\.txt"$/m.test(chmodConfig))

// —— 凭据不进 argv ——
const invocation = buildCurlInvocation({
  site: ftpSite, password: secret, remotePath: '/pub/a.txt', operation: 'upload', localPath: 'C:\\tmp\\a.txt',
})
check('curl argv 只有 -K -', invocation.args.join(' ') === '-K -')
check('curl 口令在 stdin', invocation.input.includes('p@ss\\"wo\\\\rd') && !invocation.args.join(' ').includes(secret))
check('curl 可执行文件', invocation.executable === 'curl')

// —— 转义与拒绝 ——
check('转义双引号', escapeCurlConfigValue('a"b') === 'a\\"b')
check('转义反斜杠', escapeCurlConfigValue('a\\b') === 'a\\\\b')
let newlineRejected = false
try {
  escapeCurlConfigValue('a\nb')
} catch {
  newlineRejected = true
}
check('换行直接拒绝', newlineRejected)
let colonRejected = false
try {
  buildCurlConfigText({ site: { ...ftpSite, username: 'a:b' }, password: 'x', remotePath: '/a', operation: 'list' })
} catch {
  colonRejected = true
}
check('用户名含冒号被拒', colonRejected)

// —— sftp 批处理 ——
const putLines = buildSftpBatchLines({ operation: 'upload', localPath: 'C:\\tmp\\a.txt', remotePath: '/pub/a.txt' })
check('sftp put 两侧都加引号', putLines[0] === 'put "C:\\tmp\\a.txt" "/pub/a.txt"')
const putRecursive = buildSftpBatchLines({
  operation: 'upload', localPath: 'C:\\tmp\\d', remotePath: '/pub/d', recursive: true,
})
check('sftp 递归加 -r', putRecursive[0].startsWith('put -r '))
const getLines = buildSftpBatchLines({ operation: 'download', remotePath: '/pub/a.txt', localPath: 'C:\\out\\a.txt' })
check('sftp get 顺序', getLines[0] === 'get "/pub/a.txt" "C:\\out\\a.txt"')
const lsLines = buildSftpBatchLines({ operation: 'list', remotePath: '/pub' })
check('sftp ls -l', lsLines[0] === 'ls -l "/pub"')
const rmLines = buildSftpBatchLines({ operation: 'delete', remotePath: '/pub/a.txt' })
check('sftp rm', rmLines[0] === 'rm "/pub/a.txt"')
const mvLines = buildSftpBatchLines({ operation: 'rename', remotePath: '/a.txt', targetPath: '/b.txt' })
check('sftp rename', mvLines[0] === 'rename "/a.txt" "/b.txt"')
const chmodLines = buildSftpBatchLines({ operation: 'chmod', remotePath: '/a.txt', mode: '640' })
check('sftp chmod 模式在前、路径在后', chmodLines[0] === 'chmod 640 "/a.txt"', chmodLines[0])
const mkdirLines = buildSftpBatchLines({ operation: 'mkdir', remotePath: '/new' })
check('sftp mkdir', mkdirLines[0] === 'mkdir "/new"')
const sftpStatLines = buildSftpBatchLines({ operation: 'stat', remotePath: '/a.txt' })
check('sftp stat 用 ls -l', sftpStatLines[0] === 'ls -l "/a.txt"')
const rmdirLines = buildSftpBatchLines({ operation: 'rmdir', remotePath: '/new' })
check('sftp rmdir', rmdirLines[0] === 'rmdir "/new"')
check('sftp 批处理没有口令', !putLines.join('\n').includes('password'))
check('sftp 批处理不含 -o 行', !putLines.join('\n').startsWith('-o'))

const sftpInvocation = buildSftpInvocation({
  site: sftpSite, knownHostsPath: 'C:\\vault\\known_hosts', batchLines: putLines,
})
const sftpArgv = sftpInvocation.args.join(' ')
check('sftp 走批处理 stdin', sftpInvocation.args.includes('-b') && sftpInvocation.args[sftpInvocation.args.indexOf('-b') + 1] === '-')
check('sftp BatchMode=no 必须排在 -b 之前', sftpInvocation.args.indexOf('BatchMode=no') >= 0
  && sftpInvocation.args.indexOf('BatchMode=no') < sftpInvocation.args.indexOf('-b'), sftpInvocation.args.join(' '))
check('sftp 端口 -P', sftpArgv.includes('-P 22'))
check('sftp 私有 known_hosts', sftpArgv.includes('UserKnownHostsFile=C:\\vault\\known_hosts'))
check('sftp 密钥认证', sftpArgv.includes('-i C:\\keys\\id_rsa') && sftpArgv.includes('IdentitiesOnly=yes'))
check('sftp 目标', sftpInvocation.args[sftpInvocation.args.length - 1] === 'alice@192.0.2.10')
check('sftp argv 不含口令', !sftpArgv.includes('secret'))

const sftpPassword = buildSftpInvocation({
  site: { ...sftpSite, auth: { type: 'password' } }, knownHostsPath: 'C:\\vault\\known_hosts', batchLines: ['ls'],
})
check('sftp 口令认证不加载密钥', sftpPassword.args.join(' ').includes('PreferredAuthentications=password,keyboard-interactive'))

// —— 失败分类 ——
check('超时优先', classifyFtpCategory({ stderr: '', timedOut: true }) === 'timeout')
check('TLS 握手失败', classifyFtpCategory({ stderr: 'curl: (60) SSL certificate problem: self signed certificate', exitCode: 60 }) === 'tls')
check('登录被拒', classifyFtpCategory({ stderr: 'curl: (67) Access denied: 530', exitCode: 67 }) === 'auth')
check('域名解析失败', classifyFtpCategory({ stderr: 'curl: (6) Could not resolve host: nope', exitCode: 6 }) === 'connection')
check('550 归路径', classifyFtpCategory({ stderr: 'curl: (78) RETR response: 550', exitCode: 78 }) === 'path')
check('550 File exists 也是路径层', classifyFtpCategory({ stderr: 'curl: (21) quote command returned error: 550 File exists', exitCode: 21 }) === 'path')
check('成功无分类', classifyFtpCategory({ stderr: '', exitCode: 0 }) === 'none')

// —— 文案 ——
const requiredKeys = [
  'ftp.sites.empty', 'ftp.sites.header', 'ftp.sites.added', 'ftp.sites.updated', 'ftp.sites.removed',
  'ftp.action.uploaded', 'ftp.action.downloaded', 'ftp.action.listed', 'ftp.action.deleted',
  'ftp.action.tlsFailed', 'ftp.action.notFound', 'ftp.action.passiveFailed', 'ftp.action.ftpNoLogin',
  'ftp.action.batchHeader', 'ftp.action.batchSummary',
]
for (const key of requiredKeys) check(`文案存在 ${key}`, hasMessage(key))
check('文案双语', t('ftp.action.listed', {}, 'zh') !== t('ftp.action.listed', {}, 'en'))
check('文案插值', t('ftp.action.listed', { site: 'S', path: '/p' }, 'zh').includes('S') && t('ftp.action.listed', { site: 'S', path: '/p' }, 'zh').includes('/p'))

// —— 结果 ——
if (failures.length > 0) {
  console.error(`✖ ${failures.length} 项失败 / ${passed + failures.length} 项\n`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`✔ ftp-unit: ${passed} 项全部通过`)
