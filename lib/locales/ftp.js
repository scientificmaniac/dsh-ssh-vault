/**
 * FTP / FTPS / SFTP 的双语文案。
 *
 * 键名统一为 `ftp.*`，由 `lib/i18n.js` 合并进主字典。这些句子有两个读者：
 * 看到结果的人（所以是自然语言），以及决定下一步怎么做的模型（所以带可执行建议）。
 *
 * @module dsh-ssh-vault/locales/ftp
 */

/** FTP 文案；`{name}` 为插值占位符。 */
export const FTP_MESSAGES = {
  'ftp.sites.empty': {
    zh: '保险库里还没有 FTP 站点（{dir}）。用 ftp_sites 的 action=add 添加一个。',
    en: 'No FTP sites are saved yet ({dir}). Add one with ftp_sites action=add.',
  },
  'ftp.sites.header': {
    zh: '已保存的 FTP 站点（{count}）— 凭据保持加密；密钥保护方式：{mode}',
    en: 'Saved FTP sites ({count}) — credentials stay encrypted; key protection: {mode}',
  },
  'ftp.sites.added': {
    zh: '已把 {alias} 加入加密保险库（密钥保护方式：{mode}）。',
    en: 'Added {alias} to the encrypted vault (key protection: {mode}).',
  },
  'ftp.sites.updated': {
    zh: '已更新保险库里的 {alias}（密钥保护方式：{mode}）。',
    en: 'Updated {alias} in the encrypted vault (key protection: {mode}).',
  },
  'ftp.sites.removed': {
    zh: '已从保险库删除 {alias}。',
    en: 'Removed {alias} from the vault.',
  },
  'ftp.sites.removeMissing': {
    zh: '保险库里没有名为 {alias} 的站点。',
    en: 'No site named {alias} exists in the vault.',
  },
  'ftp.sites.exists': {
    zh: '站点 {alias} 已存在。要改它请用 action=update，或换一个别名。',
    en: 'Site {alias} already exists. Use action=update to change it, or pick another alias.',
  },
  'ftp.sites.missing': {
    zh: '站点 {alias} 不存在。要新建请用 action=add。',
    en: 'Site {alias} does not exist. Use action=add to create it.',
  },
  'ftp.sites.aliasRequired': {
    zh: 'show / add / update / remove 都需要 alias。',
    en: 'alias is required for show, add, update, and remove.',
  },
  'ftp.sites.hostRequired': {
    zh: '新建站点时必须给 host。',
    en: 'host is required when creating a site.',
  },
  'ftp.sites.usernameRequired': {
    zh: '新建站点时必须给 username。',
    en: 'username is required when creating a site.',
  },
  'ftp.sites.noCredential': {
    zh: '注意：既没有口令也没有 credentialRef，连接会回退成匿名登录。',
    en: 'Warning: neither a password nor a credentialRef is stored, so the connection falls back to anonymous login.',
  },
  'ftp.sites.insecureNote': {
    zh: '注意：该站点设置了 insecure=true，FTPS 不再验证服务器证书——只应在自签证书的实验环境里用。',
    en: 'Note: this site sets insecure=true, so FTPS no longer verifies the server certificate — only for lab setups with self-signed certificates.',
  },
  'ftp.sites.cleartextWarning': {
    zh: '注意：ftp:// 是明文协议，口令与文件内容都会以明文经过网络。同一台主机支持的话，改用 ftps 或 sftp。',
    en: 'Note: ftp:// is cleartext — both the password and the file contents cross the network unencrypted. '
      + 'Prefer ftps or sftp when the server supports them.',
  },

  'ftp.action.uploaded': {
    zh: '已上传到 {site}：{local} -> {remote}{size}',
    en: 'Uploaded to {site}: {local} -> {remote}{size}',
  },
  'ftp.action.downloaded': {
    zh: '已从 {site} 下载：{remote} -> {local}{size}',
    en: 'Downloaded from {site}: {remote} -> {local}{size}',
  },
  'ftp.action.listed': {
    zh: '{site}:{path} 的目录内容',
    en: 'Contents of {site}:{path}',
  },
  'ftp.action.listedEmpty': {
    zh: '{site}:{path} 是空目录。',
    en: '{site}:{path} is empty.',
  },
  'ftp.action.deleted': {
    zh: '已删除 {site}:{path}。',
    en: 'Deleted {site}:{path}.',
  },
  'ftp.action.mkdir': {
    zh: '已创建目录 {site}:{path}。',
    en: 'Created directory {site}:{path}.',
  },
  'ftp.action.rmdir': {
    zh: '已删除目录 {site}:{path}。',
    en: 'Removed directory {site}:{path}.',
  },
  'ftp.action.renamed': {
    zh: '已把 {site}:{from} 改名为 {to}。',
    en: 'Renamed {site}:{from} to {to}.',
  },
  'ftp.action.chmod': {
    zh: '已把 {site}:{path} 的权限设为 {mode}。',
    en: 'Set permissions of {site}:{path} to {mode}.',
  },
  'ftp.action.stat': {
    zh: '{site}:{path} 的详情',
    en: 'Details of {site}:{path}',
  },
  'ftp.action.failedWith': {
    zh: '{site} 上的 {operation} 失败：{detail}',
    en: '{operation} on {site} failed: {detail}',
  },
  'ftp.action.batchHeader': {
    zh: '{site} 上的批量 {operation}（{count} 个对象）',
    en: 'Batch {operation} on {site} ({count} items)',
  },
  'ftp.action.batchSummary': {
    zh: '成功 {ok}，失败 {failed}。',
    en: '{ok} succeeded, {failed} failed.',
  },
  'ftp.action.notFound': {
    zh: '远端没有这个路径（服务器回 550 No such file or directory）。先用 action=list 确认目录内容与大小写——'
      + 'FTP 服务器普遍区分大小写，而且登录后落在哪个目录取决于服务器配置。',
    en: 'The remote path does not exist (the server replied 550 No such file or directory). '
      + 'Check the directory contents and letter case with action=list first — FTP servers are usually case-sensitive, '
      + 'and the directory you land in after login depends on the server configuration.',
  },
  'ftp.action.exists': {
    zh: '远端已有同名对象（服务器回 550 File exists）。改一个目标名，或先用 action=delete 清理。',
    en: 'An object with that name already exists on the remote side (the server replied 550 File exists). '
      + 'Use a different target name, or remove it with action=delete first.',
  },
  'ftp.action.passiveFailed': {
    zh: '被动模式的数据连接建不起来（425 / 426）。服务器或中间防火墙多半把被动端口段封住了：'
      + '在服务器上固定并放行 pasv_min_port/pasv_max_port（vsftpd）或 PassivePorts（ProFTPD），再重试。',
    en: 'The passive-mode data connection could not be established (425 / 426). The server or an intermediate firewall '
      + 'is most likely blocking the passive port range: pin and allow pasv_min_port/pasv_max_port (vsftpd) or '
      + 'PassivePorts (ProFTPD) on the server, then retry.',
  },
  'ftp.action.ftpNoLogin': {
    zh: '服务器拒绝登录（530 / Login denied）。确认账号口令，并注意不少服务器把用户限制在自己的 home 目录里，'
      + '绝对路径要走它们的 chroot 根。',
    en: 'The server refused the login (530 / Login denied). Check the account and password, and note that many servers '
      + 'chroot users into their home directory, so absolute paths must be relative to that chroot root.',
  },
  'ftp.action.tlsReuse': {
    zh: '服务器要求复用 TLS 会话。可将插件配置 curlExecutable 指向可信的 OpenSSL 版 curl.exe，再测试 FTPS 数据连接。请保留证书校验。',
    en: 'The server requires TLS session reuse. Set curlExecutable to a trusted OpenSSL build of curl.exe and retest FTPS with certificate verification enabled.',
  },
  'ftp.action.tlsFailed': {
    zh: 'TLS 握手失败。检查协议的 FTPS 形态与端口是否匹配：显式 FTPS 用 21 端口 + AUTH TLS，'
      + '隐式 FTPS 用 990 端口一上来就是 TLS。证书是自签的话，要么在站点上配置 caCert，要么显式设 insecure=true。',
    en: 'The TLS handshake failed. Check that the FTPS mode matches the port: explicit FTPS uses port 21 and upgrades '
      + 'with AUTH TLS, implicit FTPS uses port 990 and speaks TLS from the first byte. For self-signed certificates, '
      + 'either configure caCert on the site or set insecure=true explicitly.',
  },
  'ftp.action.needPaths': {
    zh: '{operation} 需要 {fields}。',
    en: '{operation} requires {fields}.',
  },
  'ftp.action.unknown': {
    zh: '未知动作 {action}。',
    en: 'Unknown action {action}.',
  },
  'ftp.action.tooMany': {
    zh: '一次最多 {max} 个对象；本次请求了 {count} 个。分批执行。',
    en: 'At most {max} items per call; this request has {count}. Split it into batches.',
  },
  'ftp.action.curlMissing': {
    zh: '本机找不到 curl。FTP 与 FTPS 依赖它（Windows 10 起为系统组件）；'
      + '请检查 curlExecutable 路径或 PATH，确认 `curl --version` 可运行。',
    en: 'curl was not found on this machine. FTP and FTPS depend on it (a system component since Windows 10); '
      + 'check curlExecutable or confirm that `curl --version` works on PATH.',
  },
  'ftp.action.binaryHostNote': {
    zh: '二进制模式传输（FTP 下不做换行转换）。',
    en: 'Transferred in binary mode (no line-ending translation under FTP).',
  },
}
