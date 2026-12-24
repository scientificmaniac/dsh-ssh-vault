/**
 * 真实环境回归：设置接口（`/ssh-vault/saveSite|revealSite|testSite|removeSite`）
 * 打在一个**真保险库**上，并让 `testSite` 真连一台真 FTP 服务器。
 *
 * 覆盖范围与 `test/vault-api.mjs` 的差别：
 *   - 那边用内存替身，验证的是校验逻辑与响应形状；
 *   - 这边用 `Vault` 真落盘（AES-256-GCM + DPAPI），验证的是
 *     「设置页填的东西真的进了密文、再读出来还是它」，以及 `testSite`
 *     在真实服务器上的行为（包括失败归因）。
 *
 * 需要一台可达的 FTP 服务器。默认复用 CentOS 靶场（`DSH_CENTOS_ALIAS`，
 * 默认 centos_desktop），脚本会自己起一个临时 vsftpd 实例并在结束时清理。
 *
 * 运行：node test/live-settings-site.mjs
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ensureAskpass, runRemote } from '../lib/ssh.js'
import { createVaultApi, API_PREFIX } from '../lib/vault-api.js'
import { Vault, defaultVaultDir, maskHost } from '../lib/vault.js'

const TARGET_ALIAS = process.env.DSH_CENTOS_ALIAS ?? 'centos_desktop'
const USER = 'dshsite'
const PASS = 'Dsh-Site-2026'
const PORT = 2131
const BASE = `/home/${USER}/files`

let passed = 0
const failures = []
function check(name, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  PASS  ${name}`)
    return
  }
  failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
  console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

/** 最小的 req/res 替身，驱动真实的 HTTP 处理器。 */
function fakeRequest(url, body) {
  const payload = Buffer.from(JSON.stringify(body ?? {}), 'utf8')
  return {
    method: 'POST',
    url,
    headers: {},
    async *[Symbol.asyncIterator]() {
      yield payload
    },
    destroy() {},
  }
}

function fakeResponse() {
  return {
    statusCode: 0,
    body: '',
    writeHead(status) { this.statusCode = status },
    end(chunk) { this.body = chunk ?? '' },
  }
}

async function invoke(handler, action, body) {
  const res = fakeResponse()
  await handler(fakeRequest(`${API_PREFIX}/${action}`, body), res)
  try {
    return JSON.parse(res.body)
  } catch {
    return { ok: false, error: `unparseable: ${res.body}` }
  }
}

console.log(`\n=== live-settings-site ===\n目标别名: ${TARGET_ALIAS}`)

const realVault = new Vault({ dir: defaultVaultDir(), keyProtection: 'dpapi' })
const record = await realVault.get(TARGET_ALIAS)
if (record === undefined) {
  console.error(`保险库里没有 ${TARGET_ALIAS}`)
  process.exit(2)
}
console.log(`目标主机: ${maskHost(record.host)}:${record.port}\n`)

const askpass = await ensureAskpass(realVault.dir)
const remote = (command, timeoutMs = 120000) => runRemote({
  record,
  secret: record.auth.password,
  command,
  askpassPath: askpass,
  knownHostsPath: realVault.knownHostsPath,
  connectTimeoutSec: 10,
  timeoutMs,
  maxOutputBytes: 30000,
})

const vaultDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-settings-site-'))
let started = false
let selinuxWasEnforcing = false

try {
  // —— 准备：账号 + vsftpd 临时实例 ——
  console.log('-- 准备靶场 --')
  const prep = await remote([
    `pkill -f "vsftpd /etc/vsftpd/dsh-site" 2>/dev/null; sleep 1`,
    `userdel -r ${USER} >/dev/null 2>&1 || true`,
    `rm -rf /home/${USER}`,
    `useradd -m -s /bin/bash ${USER}`,
    `echo '${USER}:${PASS}' | chpasswd`,
    `mkdir -p ${BASE}/pub && echo seeded > ${BASE}/pub/seed.txt`,
    `chown -R ${USER}:${USER} /home/${USER}`,
    'chmod 755 /home/' + USER,
    `cat > /etc/vsftpd/dsh-site.conf <<'EOF'`,
    'listen=YES', 'listen_ipv6=NO', 'background=YES', 'pam_service_name=vsftpd',
    'local_enable=YES', 'write_enable=YES', 'chroot_local_user=NO',
    'pasv_enable=YES', 'pasv_min_port=30600', 'pasv_max_port=30700',
    'connect_from_port_20=NO', 'xferlog_enable=NO', 'seccomp_sandbox=NO',
    `listen_port=${PORT}`, 'EOF',
  ].join('\n'))
  check('账号与配置就绪', prep.exitCode === 0, prep.stderr)

  const enforce = await remote('getenforce')
  selinuxWasEnforcing = enforce.stdout.trim() === 'Enforcing'
  if (selinuxWasEnforcing) await remote('setsebool -P ftpd_full_access on 2>/dev/null; setenforce 0')
  await remote(`vsftpd /etc/vsftpd/dsh-site.conf; sleep 2; ss -lnt | grep -c ":${PORT}"`)
  started = true
  console.log(`  vsftpd 监听 ${PORT}`)

  // —— 真实保险库 + 真实设置接口 ——
  const vault = new Vault({ dir: vaultDir, keyProtection: 'file' })
  // probeSite 由插件提供；这里注入一个等价的实现，直接走 lib/ftp 的 runCurl。
  const { runCurl } = await import('../lib/ftp.js')
  const probeSite = async (alias) => {
    const site = await vault.getSite(alias)
    if (site === undefined) return { ok: false, detail: 'missing', notes: [] }
    const result = await runCurl({
      site,
      password: site.auth?.password ?? '',
      remotePath: site.rootPath || '/',
      operation: 'list',
      connectTimeoutSec: 8,
      timeoutSec: 15,
    })
    const out = String(result.stdout ?? '').trim()
    return result.exitCode === 0
      ? { ok: true, detail: `entries: ${out.split('\n').filter((line) => line.trim()).length}`, notes: [] }
      : { ok: false, detail: String(result.stderr ?? '').trim(), notes: [], category: result.category }
  }
  const handler = createVaultApi({
    vault,
    vaultDir,
    probe: async () => ({ ok: true, detail: '', notes: [] }),
    probeSite,
  })

  // —— 新增：经设置接口落库 ——
  console.log('\n-- 经设置接口新增站点 --')
  const created = await invoke(handler, 'saveSite', {
    alias: 'centos-site',
    host: record.host,
    port: PORT,
    username: USER,
    password: PASS,
    protocol: 'ftp',
    rootPath: BASE,
    description: '设置页验收',
    tags: ['live', 'settings'],
  })
  check('saveSite 成功', created?.ok === true && created.value?.created === true, JSON.stringify(created))

  const stored = await vault.getSite('centos-site')
  check('记录真的落进保险库', stored !== undefined && stored.alias === 'centos-site')
  check('协议与根目录保留', stored?.protocol === 'ftp' && stored?.rootPath === BASE,
    `${stored?.protocol} / ${stored?.rootPath}`)
  check('标签保留', Array.isArray(stored?.tags) && stored.tags.join(',') === 'live,settings', JSON.stringify(stored?.tags))

  // 密文校验：vault.json 里不能出现口令或真实地址
  const raw = await readFile(path.join(vaultDir, 'vault.json'), 'utf8')
  check('vault.json 是密文', raw.includes('"data"') && raw.includes('"iv"'))
  check('密文里没有口令', !raw.includes(PASS), raw.slice(0, 120))
  check('密文里没有真实地址', !raw.includes(record.host))

  // —— 列举与脱敏 ——
  console.log('\n-- 列举与脱敏 --')
  const listed = await invoke(handler, 'list', {})
  const view = listed?.value?.sites?.[0]
  check('list 带回站点', Array.isArray(listed?.value?.sites) && listed.value.sites.length === 1)
  check('地址脱敏', view?.host === maskHost(record.host), view?.host)
  check('账号脱敏', view?.username === 'd****', view?.username)
  check('不返回口令', !JSON.stringify(listed).includes(PASS))

  // —— 真实连通性测试（这是设置页「测试连接」按钮走的路径）——
  console.log('\n-- testSite 真连服务器 --')
  const tested = await invoke(handler, 'testSite', { alias: 'centos-site' })
  check('testSite 成功', tested?.value?.ok === true, JSON.stringify(tested?.value ?? tested))
  check('testSite 报告可读条目', /entries/.test(String(tested?.value?.detail)), String(tested?.value?.detail))

  // —— 口令改错后 testSite 必须报失败，且归因到认证层 ——
  const wrong = await invoke(handler, 'saveSite', {
    alias: 'centos-site', host: record.host, port: PORT, username: USER, protocol: 'ftp', password: 'definitely-wrong',
  })
  check('改错口令也能保存（校验留给连接时）', wrong?.ok === true, JSON.stringify(wrong))
  const failed = await invoke(handler, 'testSite', { alias: 'centos-site' })
  check('testSite 对错误口令报失败', failed?.value?.ok === false, JSON.stringify(failed?.value ?? failed))
  check('错误口令归到认证层', failed?.value?.category === 'auth', String(failed?.value?.category))

  // —— revealSite：编辑表单要用真实地址 ——
  console.log('\n-- revealSite --')
  const revealed = await invoke(handler, 'revealSite', { alias: 'centos-site' })
  check('revealSite 给出真实地址', revealed?.value?.host === record.host, JSON.stringify(revealed?.value))
  check('revealSite 给出根目录', revealed?.value?.rootPath === BASE, String(revealed?.value?.rootPath))
  check('revealSite 不给口令', !JSON.stringify(revealed).includes(PASS))

  // —— 协议切换：ftp → ftps 后端口回落与字段清理 ——
  console.log('\n-- 协议切换 --')
  const switched = await invoke(handler, 'saveSite', {
    alias: 'centos-site', host: record.host, username: USER, protocol: 'ftps', ftpsMode: 'implicit', password: '',
  })
  check('切到隐式 FTPS', switched?.ok === true, JSON.stringify(switched))
  const asFtps = await vault.getSite('centos-site')
  check('端口按协议回落 990', asFtps?.port === 990, String(asFtps?.port))
  check('ftpsMode 已记录', asFtps?.ftpsMode === 'implicit', String(asFtps?.ftpsMode))
  check('口令沿用', asFtps?.auth?.password === 'definitely-wrong', String(asFtps?.auth?.password))

  const backToFtp = await invoke(handler, 'saveSite', {
    alias: 'centos-site', host: record.host, port: PORT, username: USER, protocol: 'ftp', password: PASS,
  })
  check('切回 ftp', backToFtp?.ok === true, JSON.stringify(backToFtp))
  const asFtp = await vault.getSite('centos-site')
  check('切回后清掉 ftpsMode', asFtp?.ftpsMode === undefined, String(asFtp?.ftpsMode))

  // —— 编辑时保留 rootPath（编辑表单带回来的值）——
  check('切回后 rootPath 仍在', asFtp?.rootPath === BASE, String(asFtp?.rootPath))

  // —— 改名 ——
  console.log('\n-- 改名与删除 --')
  const renamed = await invoke(handler, 'saveSite', {
    alias: 'centos-site2', renameFrom: 'centos-site',
    host: record.host, port: PORT, username: USER, protocol: 'ftp', password: '', rootPath: BASE,
  })
  check('改名成功', renamed?.ok === true, JSON.stringify(renamed))
  check('旧别名消失', (await vault.getSite('centos-site')) === undefined)
  check('新别名存在', (await vault.getSite('centos-site2')) !== undefined)

  // 改名后仍然能连（口令随记录搬迁）
  const afterRename = await invoke(handler, 'testSite', { alias: 'centos-site2' })
  check('改名后仍可连接', afterRename?.value?.ok === true, JSON.stringify(afterRename?.value ?? afterRename))

  const removed = await invoke(handler, 'removeSite', { alias: 'centos-site2' })
  check('删除成功', removed?.ok === true, JSON.stringify(removed))
  check('确实删掉了', (await vault.getSite('centos-site2')) === undefined)
} catch (error) {
  const message = error instanceof Error ? error.stack ?? error.message : String(error)
  console.error(`\n✖ 异常终止: ${message}`)
  failures.push(`异常终止: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  console.log('\n-- 清理 --')
  try {
    if (started) {
      await remote(`pkill -f "vsftpd /etc/vsftpd/dsh-site" 2>/dev/null; rm -f /etc/vsftpd/dsh-site.conf; echo ok`)
    }
    await remote(`userdel -r ${USER} >/dev/null 2>&1 || true; rm -rf /home/${USER}; echo ok`)
    if (selinuxWasEnforcing) await remote('setenforce 1')
    console.log('  靶场已还原')
  } catch (error) {
    console.log(`  清理出错（不影响结论）: ${error instanceof Error ? error.message : String(error)}`)
  }
  await rm(vaultDir, { recursive: true, force: true }).catch(() => undefined)
}

if (failures.length > 0) {
  console.error(`\n✖ ${failures.length} 项失败 / ${passed + failures.length} 项`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`\n✔ live-settings-site: ${passed} 项全部通过`)
