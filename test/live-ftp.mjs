/**
 * 真实靶场端到端：`ftp_sites` / `ftp` 两个工具在真实 CentOS 上的完整链路。
 *
 * 与 `test/ftp-e2e.mjs` 的分工：
 *   - `ftp-e2e.mjs` 用内置的最小 FTP 服务端验证「生成的 curl 配置对不对」，零依赖可离线跑；
 *   - 本文件用**真实靶场**验证整条链路：保险库取口令 → 工具参数校验 → 协议分发 →
 *     远端真服务器真收/真发 → 失败归因。它跑的是 `apply()` 注册出来的工具本身，
 *     而不是 lib 层的单个函数。
 *
 * 靶场组成（脚本自动准备，结束时全部还原）：
 *   - SFTP：复用 sshd 自带的 sftp-server 与一个临时账号；
 *   - FTP：vsftpd 明文实例，监听 2121；
 *   - FTPS：vsftpd 显式 TLS 实例，自签证书，监听 2122。
 *
 * 需要的条件：目标机可 SSH 登录、有 root 权限、能装 vsftpd（EPEL/base 仓库即可）。
 *
 * 运行：
 *   $env:DSH_CENTOS_ALIAS='centos_desktop'   # 可选，默认 centos_desktop
 *   node test/live-ftp.mjs
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { ensureAskpass, runRemote } from '../lib/ssh.js'
import { Vault, defaultVaultDir, maskHost, maskUser } from '../lib/vault.js'

const TARGET_ALIAS = process.env.DSH_CENTOS_ALIAS ?? 'centos_desktop'
// 放在测试账号的 home 下：SFTP 与 FTP 都按真实绝对路径访问，/pub 之类的写法才有同一个含义。
const BASE = '/home/dshftp/files'
const USER = 'dshftp'
const PASS = 'Dsh-Ftp-2026'

const FTPL_PORT = 2121
const FTPS_PORT = 2122
const PASV_MIN = 30200
const PASV_MAX = 30300

let passed = 0
const failures = []
const skipped = []

function check(name, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  PASS  ${name}`)
    return true
  }
  failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
  console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  return false
}

function skip(name, reason) {
  skipped.push(`${name}: ${reason}`)
  console.log(`  SKIP  ${name} — ${reason}`)
}

console.log(`\n=== live-ftp 端到端（真实靶场）===\n`)
console.log(`目标别名: ${TARGET_ALIAS}`)

const vault = new Vault({ dir: defaultVaultDir(), keyProtection: 'dpapi' })
const record = await vault.get(TARGET_ALIAS)
if (record === undefined) {
  console.error(`保险库里没有 ${TARGET_ALIAS}。先用 ssh_hosts 录入，或设 DSH_CENTOS_ALIAS 指向别的别名。`)
  process.exit(2)
}
console.log(`目标主机: ${maskHost(record.host)}:${record.port}  账号: ${maskUser(record.username)}\n`)

const askpass = await ensureAskpass(vault.dir)
const workDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-live-ftp-'))
const siteVaultDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-live-ftp-vault-'))

/** 远端执行一条命令。 */
async function remote(command, timeoutMs = 120000) {
  return runRemote({
    record,
    secret: record.auth.password,
    command,
    askpassPath: askpass,
    knownHostsPath: vault.knownHostsPath,
    connectTimeoutSec: 10,
    timeoutMs,
    maxOutputBytes: 40000,
  })
}

/** 远端执行并断言成功，返回 stdout。 */
async function must(command, label) {
  const result = await remote(command)
  if (result.exitCode !== 0) {
    throw new Error(`${label} 失败 (exit ${result.exitCode}): ${result.stderr || result.stdout}`)
  }
  return result.stdout
}

let selinuxWasEnforcing = false
let vsftpdStarted = false

try {
  // ——————————————————————————————————————————————
  // 0. 基线
  // ——————————————————————————————————————————————
  console.log('-- 0. 靶场基线 --')
  const baseline = await remote('hostname; cat /etc/centos-release; whoami')
  check('SSH 可达', baseline.exitCode === 0, baseline.stderr)
  check('目标为 CentOS 7', /CentOS Linux release 7/.test(baseline.stdout), baseline.stdout.trim())

  // ——————————————————————————————————————————————
  // 1. 准备：账号、目录、vsftpd
  // ——————————————————————————————————————————————
  console.log('\n-- 1. 准备靶场 --')
  const sftpServer = await remote('ls /usr/libexec/openssh/sftp-server 2>/dev/null && grep -c "^Subsystem[[:space:]]*sftp" /etc/ssh/sshd_config')
  check('sftp-server 与 Subsystem 就绪', sftpServer.exitCode === 0 && /sftp-server/.test(sftpServer.stdout), sftpServer.stdout.trim())

  // 账号的 shell 必须是 /etc/shells 里的一个：vsftpd 的 PAM 配置带 `pam_shells.so`，
  // shell 为 /sbin/nologin 的账号在口令正确的情况下依然会被拒成 530。
  // 同理 -m 要给真实 home，否则 SFTP 客户端连上后会因为 chdir 失败给出噪声。
  await must([
    // 每次彻底重建：残留的旧账号与旧目录会让路径断言失真（上一轮就可能把
    // 文件写进了前一次留下的目录里，看起来"上传成功但内容不对"）。
    `userdel -r ${USER} >/dev/null 2>&1 || true`,
    `rm -rf /home/${USER} /pub`,
    `useradd -m -s /bin/bash ${USER}`,
    `echo '${USER}:${PASS}' | chpasswd`,
    `mkdir -p ${BASE}/pub && echo seed > ${BASE}/pub/seed.txt`,
    `chown -R ${USER}:${USER} /home/${USER}`,
    `chmod 755 ${BASE}`,
  ].join('\n'), '建测试账号与目录')

  // vsftpd：EPEL / base 仓库都有
  const installed = await remote('rpm -q vsftpd >/dev/null 2>&1 && echo yes || echo no')
  if (installed.stdout.trim() !== 'yes') {
    console.log('  安装 vsftpd…')
    const install = await remote('yum install -y vsftpd >/tmp/dsh-yum.log 2>&1; rpm -q vsftpd 2>&1 | tail -1', 300000)
    check('vsftpd 安装成功', /vsftpd-3/.test(install.stdout), install.stdout.trim().slice(0, 200))
    if (!/vsftpd-3/.test(install.stdout)) throw new Error('vsftpd 安装失败，跳过 FTP/FTPS')
  } else {
    check('vsftpd 已安装', true)
  }

  // SELinux 与 vsftpd 的自定义端口/写权限是两个常见坑：
  //   · ftpd_full_access 让 vsftpd 能写 home 目录（否则 553）；
  //   · 非标准端口需要 port labeling，semanage 不一定装了，所以临时切 permissive，
  //     结束时复原——这是靶场，不是生产机。
  const enforce = await remote('getenforce')
  selinuxWasEnforcing = enforce.stdout.trim() === 'Enforcing'
  if (selinuxWasEnforcing) {
    await remote('setsebool -P ftpd_full_access on 2>/dev/null; setenforce 0')
    console.log('  SELinux 临时切到 Permissive（结束时复原）')
  }

  // 自签证书（vsftpd 要求证书与私钥在同一个文件里）
  await must([
    'mkdir -p /etc/vsftpd',
    'openssl req -x509 -nodes -days 2 -newkey rsa:2048 '
    + '-keyout /etc/vsftpd/dsh.pem -out /etc/vsftpd/dsh.pem '
    + '-subj "/CN=dsh-ftp-live" 2>/dev/null',
    'chmod 600 /etc/vsftpd/dsh.pem',
    'ls -l /etc/vsftpd/dsh.pem',
  ].join('\n'), '生成自签证书')

  const commonConf = [
    'listen=YES',
    'listen_ipv6=NO',
    'background=YES',
    // 关键：不给这项时 vsftpd 默认去找 /etc/pam.d/ftp，而 CentOS 只提供
    // /etc/pam.d/vsftpd。PAM 服务缺失会让**所有**账号（含 root）一律 530，
    // 看起来像口令错误，实际是配置漏了一项。
    'pam_service_name=vsftpd',
    'local_enable=YES',
    'write_enable=YES',
    'local_umask=022',
    // 靶场不启用 chroot：要让 SFTP 与 FTP 看到同一棵绝对路径树。
    // 生产环境常开 chroot_local_user，那时 FTP 的 `/` 是账号 home，与 SFTP 的 `/` 不是一回事。
    'chroot_local_user=NO',
    'pasv_enable=YES',
    `pasv_min_port=${PASV_MIN}`,
    `pasv_max_port=${PASV_MAX}`,
    'connect_from_port_20=NO',
    'xferlog_enable=NO',
    'seccomp_sandbox=NO',
  ].join('\n')

  await must([
    `cat > /etc/vsftpd/dsh-plain.conf <<'EOF'\n${commonConf}\nlisten_port=${FTPL_PORT}\nEOF`,
    `cat > /etc/vsftpd/dsh-ftps.conf <<'EOF'\n${commonConf}\nlisten_port=${FTPS_PORT}\nssl_enable=YES\nforce_local_logins_ssl=YES\nforce_local_data_ssl=YES\nssl_tlsv1=YES\nssl_tlsv1_1=YES\nssl_tlsv1_2=YES\nssl_sslv2=NO\nssl_sslv3=NO\nrequire_ssl_reuse=NO\nrsa_cert_file=/etc/vsftpd/dsh.pem\nrsa_private_key_file=/etc/vsftpd/dsh.pem\nEOF`,
    'pkill -f "vsftpd /etc/vsftpd/dsh-" 2>/dev/null; sleep 1',
    'vsftpd /etc/vsftpd/dsh-plain.conf',
    'vsftpd /etc/vsftpd/dsh-ftps.conf',
    'sleep 2',
    `ss -lntp 2>/dev/null | grep -E ':${FTPL_PORT}|:${FTPS_PORT}'`,
  ].join('\n'), '启动 vsftpd 双实例')
  vsftpdStarted = true

  const listening = await remote(`ss -lnt 2>/dev/null | grep -cE ':${FTPL_PORT}|:${FTPS_PORT}'`)
  check('FTP(2121) 与 FTPS(2122) 均在监听', Number(listening.stdout.trim()) >= 2, listening.stdout.trim())

  // ——————————————————————————————————————————————
  // 2. 工具层：注册并录入站点
  // ——————————————————————————————————————————————
  console.log('\n-- 2. 工具层：注册与站点录入 --')
  const harnessState = { tools: [] }
  const makeCtx = (extra = {}) => ({
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    effect(factory) {
      factory()
      return () => {}
    },
    inject() {},
    on() {
      return () => {}
    },
    get() {
      return undefined
    },
    tools: {
      register: (definition) => {
        harnessState.tools.push(definition)
        return () => {}
      },
    },
    ...extra,
  })
  apply(makeCtx(), { vaultDir: siteVaultDir, keyProtection: 'file' })

  const sitesTool = harnessState.tools.find((tool) => tool.name === 'ftp_sites')
  const ftpTool = harnessState.tools.find((tool) => tool.name === 'ftp')
  check('注册 ftp_sites', sitesTool !== undefined)
  check('注册 ftp', ftpTool !== undefined)

  const execCtx = { agent: { session: { header: { cwd: workDir } } }, signal: undefined }
  const callSites = (args) => sitesTool.execute(args, execCtx)
  const callFtp = (args) => ftpTool.execute(args, execCtx)

  const addSftp = await callSites({
    action: 'add', alias: 'centos-sftp', host: record.host, port: record.port,
    username: USER, password: PASS, protocol: 'sftp',
    // rootPath 让 `pub/xxx` 这样的相对路径落在靶场目录下；绝对路径会忽略它。
    rootPath: BASE,
  })
  check('录入 SFTP 站点', /centos-sftp/.test(addSftp), addSftp)

  const addFtp = await callSites({
    action: 'add', alias: 'centos-ftp', host: record.host, port: FTPL_PORT,
    username: USER, password: PASS, protocol: 'ftp',
    rootPath: BASE,
  })
  check('录入 FTP 站点', /centos-ftp/.test(addFtp), addFtp)
  check('明文 FTP 给出告警', /明文/.test(addFtp), addFtp)

  const addFtps = await callSites({
    action: 'add', alias: 'centos-ftps', host: record.host, port: FTPS_PORT,
    username: USER, password: PASS, protocol: 'ftps', ftps_mode: 'explicit', insecure: true,
    rootPath: BASE,
  })
  check('录入显式 FTPS 站点', /centos-ftps/.test(addFtps), addFtps)
  check('insecure 给出告警', /insecure/.test(addFtps), addFtps)

  const listed = await callSites({ action: 'list' })
  check('列出三个站点', ['centos-sftp', 'centos-ftp', 'centos-ftps'].every((a) => listed.includes(a)), listed)
  check('列表默认脱敏地址', !listed.includes(record.host), listed)

  // ——————————————————————————————————————————————
  // 3. SFTP：列举、上传、下载、比对、改名、删除
  // ——————————————————————————————————————————————
  console.log('\n-- 3. SFTP 真实传输 --')
  const sftpList = await callFtp({ action: 'list', site: 'centos-sftp', path: 'pub' })
  check('SFTP 列举成功', /seed\.txt/.test(sftpList), sftpList.slice(0, 300))

  const upText = `sftp-upload-${Date.now()}`
  await writeFile(path.join(workDir, 'up.txt'), upText, 'utf8')
  const sftpUp = await callFtp({
    action: 'upload', site: 'centos-sftp', local: 'up.txt', path: 'pub/up.txt', create_dirs: true,
  })
  check('SFTP 上传成功', /✔/.test(sftpUp), sftpUp.slice(0, 300))
  const remoteUp = await remote(`cat ${BASE}/pub/up.txt`)
  check('SFTP 上传内容一致', remoteUp.stdout.trim() === upText, remoteUp.stdout.trim())

  const sftpDown = await callFtp({ action: 'download', site: 'centos-sftp', path: 'pub/up.txt', local: 'down.txt' })
  check('SFTP 下载成功', /✔/.test(sftpDown), sftpDown.slice(0, 300))
  const downText = await readFile(path.join(workDir, 'down.txt'), 'utf8').catch(() => '')
  check('SFTP 下载内容一致', downText === upText, downText)

  const sftpStat = await callFtp({ action: 'stat', site: 'centos-sftp', path: 'pub/up.txt' })
  check('SFTP stat 返回详情', /up\.txt/.test(sftpStat), sftpStat.slice(0, 300))

  const sftpRename = await callFtp({ action: 'rename', site: 'centos-sftp', path: 'pub/up.txt', to: 'pub/up2.txt' })
  check('SFTP 改名成功', /up2\.txt/.test(sftpRename), sftpRename.slice(0, 300))
  const renamed = await remote(`test -f ${BASE}/pub/up2.txt && echo exists`)
  check('SFTP 改名在远端生效', /exists/.test(renamed.stdout))

  const sftpMkdir = await callFtp({ action: 'mkdir', site: 'centos-sftp', path: 'pub/sub' })
  check('SFTP 建目录成功', /sub/.test(sftpMkdir), sftpMkdir.slice(0, 300))
  const madeDir = await remote(`test -d ${BASE}/pub/sub && echo exists`)
  check('SFTP 建目录在远端生效', /exists/.test(madeDir.stdout))

  const sftpChmod = await callFtp({ action: 'chmod', site: 'centos-sftp', path: 'pub/up2.txt', mode: '600' })
  check('SFTP chmod 成功', /600/.test(sftpChmod), sftpChmod.slice(0, 300))
  const modeNow = await remote(`stat -c '%a' ${BASE}/pub/up2.txt`)
  check('SFTP chmod 在远端生效', modeNow.stdout.trim() === '600', modeNow.stdout.trim())

  const sftpDel = await callFtp({ action: 'delete', site: 'centos-sftp', path: 'pub/up2.txt' })
  check('SFTP 删除成功', /up2\.txt/.test(sftpDel), sftpDel.slice(0, 300))
  const deleted = await remote(`test -f ${BASE}/pub/up2.txt && echo still || echo gone`)
  check('SFTP 删除在远端生效', /gone/.test(deleted.stdout))

  // 批量上传
  await writeFile(path.join(workDir, 'b1.txt'), 'batch-one', 'utf8')
  await writeFile(path.join(workDir, 'b2.txt'), 'batch-two', 'utf8')
  const batch = await callFtp({
    action: 'upload', site: 'centos-sftp', to: 'pub',
    files: [{ local: 'b1.txt', remote: 'pub/b1.txt' }, { local: 'b2.txt', remote: 'pub/b2.txt' }],
  })
  check('SFTP 批量上传两项都成功', (batch.match(/✔/g) ?? []).length === 2, batch.slice(0, 400))
  const batchCheck = await remote(`cat ${BASE}/pub/b1.txt ${BASE}/pub/b2.txt`)

  check('SFTP 批量上传内容一致', /batch-one[\s\S]*batch-two/.test(batchCheck.stdout), batchCheck.stdout)

  // ——————————————————————————————————————————————
  // 4. FTP（明文）真实传输
  // ——————————————————————————————————————————————
  console.log('\n-- 4. FTP 明文真实传输 --')
  const ftpList = await callFtp({ action: 'list', site: 'centos-ftp', path: 'pub' })
  check('FTP 列举成功', /seed\.txt/.test(ftpList), ftpList.slice(0, 300))

  const ftpUpText = `ftp-upload-${Date.now()}`
  await writeFile(path.join(workDir, 'ftp-up.txt'), ftpUpText, 'utf8')
  const ftpUp = await callFtp({
    action: 'upload', site: 'centos-ftp', local: 'ftp-up.txt', path: 'pub/ftp-up.txt', create_dirs: true,
  })
  check('FTP 上传成功', /✔/.test(ftpUp), ftpUp.slice(0, 300))
  const ftpRemote = await remote(`cat ${BASE}/pub/ftp-up.txt`)
  check('FTP 上传内容一致', ftpRemote.stdout.trim() === ftpUpText, ftpRemote.stdout.trim())

  const ftpDown = await callFtp({ action: 'download', site: 'centos-ftp', path: 'pub/ftp-up.txt', local: 'ftp-down.txt' })
  check('FTP 下载成功', /✔/.test(ftpDown), ftpDown.slice(0, 300))
  const ftpDownText = await readFile(path.join(workDir, 'ftp-down.txt'), 'utf8').catch(() => '')
  check('FTP 下载内容一致', ftpDownText === ftpUpText, ftpDownText)

  const ftpStat = await callFtp({ action: 'stat', site: 'centos-ftp', path: 'pub/ftp-up.txt' })
  check('FTP stat 成功', /ftp-up\.txt/.test(ftpStat) && !/失败|failed/.test(ftpStat), ftpStat.slice(0, 300))

  const ftpMkdir = await callFtp({ action: 'mkdir', site: 'centos-ftp', path: 'pub/ftpdir' })
  check('FTP 建目录成功', /ftpdir/.test(ftpMkdir), ftpMkdir.slice(0, 300))
  const ftpDirMade = await remote(`test -d ${BASE}/pub/ftpdir && echo exists`)
  check('FTP 建目录在远端生效', /exists/.test(ftpDirMade.stdout))

  const ftpRename = await callFtp({ action: 'rename', site: 'centos-ftp', path: 'pub/ftp-up.txt', to: 'pub/ftp-up2.txt' })
  check('FTP 改名成功', /ftp-up2\.txt/.test(ftpRename), ftpRename.slice(0, 300))

  const ftpDel = await callFtp({ action: 'delete', site: 'centos-ftp', path: 'pub/ftp-up2.txt' })
  check('FTP 删除成功', /ftp-up2\.txt/.test(ftpDel), ftpDel.slice(0, 300))

  const ftpRmdir = await callFtp({ action: 'rmdir', site: 'centos-ftp', path: 'pub/ftpdir' })
  check('FTP 删目录成功', /ftpdir/.test(ftpRmdir), ftpRmdir.slice(0, 300))

  // ——————————————————————————————————————————————
  // 5. FTPS（显式 TLS，自签证书 + insecure）
  // ——————————————————————————————————————————————
  console.log('\n-- 5. FTPS 显式 TLS --')
  const ftpsList = await callFtp({ action: 'list', site: 'centos-ftps', path: 'pub' })
  check('FTPS 列举成功', /seed\.txt/.test(ftpsList), ftpsList.slice(0, 400))

  const ftpsText = `ftps-upload-${Date.now()}`
  await writeFile(path.join(workDir, 'ftps-up.txt'), ftpsText, 'utf8')
  const ftpsUp = await callFtp({ action: 'upload', site: 'centos-ftps', local: 'ftps-up.txt', path: 'pub/ftps-up.txt' })
  check('FTPS 上传成功', /✔/.test(ftpsUp), ftpsUp.slice(0, 400))
  const ftpsRemote = await remote(`cat ${BASE}/pub/ftps-up.txt`)
  check('FTPS 上传内容一致', ftpsRemote.stdout.trim() === ftpsText, ftpsRemote.stdout.trim())

  const ftpsDown = await callFtp({ action: 'download', site: 'centos-ftps', path: 'pub/ftps-up.txt', local: 'ftps-down.txt' })
  check('FTPS 下载成功', /✔/.test(ftpsDown), ftpsDown.slice(0, 400))
  check('FTPS 下载内容一致', (await readFile(path.join(workDir, 'ftps-down.txt'), 'utf8').catch(() => '')) === ftpsText)

  // 不开 insecure 时自签证书必须被拒——这是「证书校验真的开着」的反证。
  await callSites({ action: 'update', alias: 'centos-ftps', insecure: false })
  const strictList = await callFtp({ action: 'list', site: 'centos-ftps', path: 'pub' })
  check('自签证书在严格校验下被拒', /✖|失败|failed|SSL|certificate/i.test(strictList) && !/seed\.txt/.test(strictList),
    strictList.slice(0, 400))
  check('拒绝原因归到 TLS 层', /证书|TLS|SSL|certificate/i.test(strictList), strictList.slice(0, 400))
  await callSites({ action: 'update', alias: 'centos-ftps', insecure: true })

  // ——————————————————————————————————————————————
  // 6. 错误路径的真实归因
  // ——————————————————————————————————————————————
  console.log('\n-- 6. 错误路径 --')
  await callSites({ action: 'update', alias: 'centos-ftp', password: 'wrong-password-xyz' })
  const badPass = await callFtp({ action: 'list', site: 'centos-ftp', path: 'pub' })
  check('错误口令被拒', /✖|失败|failed/.test(badPass) && !/seed\.txt/.test(badPass), badPass.slice(0, 400))
  check('错误口令归到认证层', /登录|530|Login denied|认证/i.test(badPass), badPass.slice(0, 400))
  await callSites({ action: 'update', alias: 'centos-ftp', password: PASS })

  const missing = await callFtp({ action: 'download', site: 'centos-ftp', path: 'pub/no-such-file.txt', local: 'nope.txt' })
  check('不存在的路径被拒', /✖|失败|failed/.test(missing), missing.slice(0, 400))
  check('不存在归到路径层（提示先 list）', /550|不存在|No such file|list/.test(missing), missing.slice(0, 400))

  const recursiveFtp = await callFtp({
    action: 'upload', site: 'centos-ftp', local: 'up.txt', path: 'pub/x.txt', recursive: true,
  }).catch((error) => error)
  check('FTP 递归传输被提前拒绝', recursiveFtp instanceof Error && /recursive/.test(recursiveFtp.message),
    String(recursiveFtp?.message ?? recursiveFtp))
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`\n✖ 异常终止: ${message}`)
  failures.push(`异常终止: ${message}`)
} finally {
  // ——————————————————————————————————————————————
  // 7. 还原靶场
  // ——————————————————————————————————————————————
  console.log('\n-- 7. 还原靶场 --')
  try {
    if (vsftpdStarted) {
      await remote('pkill -f "vsftpd /etc/vsftpd/dsh-" 2>/dev/null; rm -f /etc/vsftpd/dsh-plain.conf /etc/vsftpd/dsh-ftps.conf /etc/vsftpd/dsh.pem; echo cleaned')
      console.log('  vsftpd 实例与配置已清理')
    }
    await remote(`rm -rf ${BASE}; userdel -r ${USER} 2>/dev/null; echo cleaned`)
    console.log('  测试账号与目录已清理')
    if (selinuxWasEnforcing) {
      await remote('setenforce 1; getenforce')
      console.log('  SELinux 已复原为 Enforcing')
    }
  } catch (error) {
    console.log(`  清理时出错（不影响结论）: ${error instanceof Error ? error.message : String(error)}`)
  }
  await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  await rm(siteVaultDir, { recursive: true, force: true }).catch(() => undefined)
}

if (skipped.length > 0) for (const item of skipped) console.log(`SKIP: ${item}`)
if (failures.length > 0) {
  console.error(`\n✖ ${failures.length} 项失败 / ${passed + failures.length} 项`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`\n✔ live-ftp: ${passed} 项全部通过`)
