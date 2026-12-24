/**
 * 集成回归：`ftp_sites` 工具在真实保险库上的增删改查与脱敏。
 *
 * 为什么单独一个文件：协议层的参数构造由 `test/ftp-unit.mjs` 覆盖，curl 与服务器
 * 的真实交互由 `test/ftp-e2e.mjs` 覆盖，但「工具的 execute 走完保险库、把口令加密
 * 落盘、再按 reveal 决定要不要脱敏」这一段只有经过 `apply()` 才能真正验证。
 *
 * 传输动作本身要 spawn 子进程，在受限沙箱下会被拒（EPERM），因此这里只覆盖
 * 不需要子进程的管理动作；`ftp` 工具的动作分发与参数校验另有断言。
 *
 * 运行：node test/ftp-host.mjs
 */
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { resetLocaleForTests } from '../lib/i18n.js'
import { Vault } from '../lib/vault.js'

let passed = 0
const failures = []
function check(name, condition, detail) {
  if (condition) {
    passed += 1
    return
  }
  failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

/** 造一个只够注册工具的最小 Host 上下文。 */
function harness() {
  const state = { tools: [] }
  const makeCtx = (extra = {}) => ({
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    effect(factory) {
      factory()
      return () => {}
    },
    inject(_names, _callback) {
      // 这个用例不关心 webServer / commands。
    },
    on() {
      return () => {}
    },
    get() {
      return undefined
    },
    tools: {
      register: (definition) => {
        state.tools.push(definition)
        return () => {}
      },
    },
    ...extra,
  })
  return { state, ctx: makeCtx() }
}

const vaultDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-ftp-host-'))

try {
  if (process.platform !== 'win32') {
    console.log('SKIP: 插件仅支持 Windows，本用例在其它平台不适用')
  } else {
    resetLocaleForTests()
    const { state, ctx } = harness()
    apply(ctx, { vaultDir, keyProtection: 'file' })

    const sitesTool = state.tools.find((tool) => tool.name === 'ftp_sites')
    const ftpTool = state.tools.find((tool) => tool.name === 'ftp')
    check('注册 ftp_sites 工具', sitesTool !== undefined)
    check('注册 ftp 工具', ftpTool !== undefined)
    check('ftp 工具带终端渲染', ftpTool?.output?.schema?.type === 'string')

    /** 调一次工具。 */
    const call = (tool, args) => tool.execute(args, { agent: { session: { header: { cwd: vaultDir } } }, signal: undefined })

    // —— 空保险库 ——
    const empty = await call(sitesTool, { action: 'list' })
    check('空保险库给出提示', /还没有 FTP 站点|No FTP sites/.test(empty), empty)

    // —— 新增：明文 ftp 应附带告警 ——
    const added = await call(sitesTool, {
      action: 'add',
      alias: 'web',
      host: 'ftp.example.com',
      username: 'deploy',
      password: 'secret-pass',
      protocol: 'ftp',
    })
    check('新增成功', /已把 web 加入|Added web/.test(added), added)
    check('新增给出明文协议告警', /明文/.test(added), added)
    check('新增不回显口令', !added.includes('secret-pass'), added)
    check('新增脱敏地址', !added.includes('ftp.example.com'), added)

    // —— 落盘验证：口令必须真的在密文里，不能以明文出现在 vault.json ——
    const raw = await import('node:fs/promises').then((fs) => fs.readFile(path.join(vaultDir, 'vault.json'), 'utf8'))
    check('vault.json 不含明文口令', !raw.includes('secret-pass'), raw.slice(0, 200))
    check('vault.json 不含明文地址', !raw.includes('ftp.example.com'))
    const reread = new Vault({ dir: vaultDir, keyProtection: 'file' })
    const stored = await reread.getSite('web')
    check('口令已加密保存且可解出', stored?.auth?.password === 'secret-pass')
    check('站点与主机分表存放', (await reread.list()).length === 0)

    // —— 列举与查看 ——
    const listed = await call(sitesTool, { action: 'list' })
    check('列举包含站点', listed.includes('web'), listed)
    check('列举默认脱敏', !listed.includes('ftp.example.com'), listed)
    const revealed = await call(sitesTool, { action: 'list', reveal: true })
    check('reveal 后显示地址', revealed.includes('ftp.example.com'), revealed)
    check('reveal 也不返回口令', !revealed.includes('secret-pass'))
    const shown = await call(sitesTool, { action: 'show', alias: 'web', reveal: true })
    check('show 报告口令已设置', /password: set \(stored encrypted\)/.test(shown), shown)

    // —— 协议与端口 ——
    const ftps = await call(sitesTool, {
      action: 'add',
      alias: 'secure',
      host: '192.0.2.55',
      username: 'u',
      password: 'p',
      protocol: 'ftps',
      ftps_mode: 'implicit',
    })
    check('新增隐式 FTPS', /secure/.test(ftps), ftps)
    const shownFtps = await call(sitesTool, { action: 'show', alias: 'secure', reveal: true })
    check('隐式 FTPS 显示模式', /ftps \(implicit\)/.test(shownFtps), shownFtps)
    const secureRecord = await reread.getSite('secure')
    check('隐式 FTPS 不写死端口', secureRecord?.port === undefined, String(secureRecord?.port))

    // —— 协议切换会让端口跟着协议走 ——
    const switched = await call(sitesTool, { action: 'update', alias: 'web', protocol: 'ftps', ftps_mode: 'implicit' })
    check('切换协议成功', /已更新保险库里的 web|Updated web/.test(switched), switched)
    const switchedRecord = await reread.getSite('web')
    check('切换协议后清掉了旧端口', switchedRecord?.port === undefined)
    check('切换协议后保留了口令', switchedRecord?.auth?.password === 'secret-pass')

    // —— 改回 ftp 会清掉 FTPS 专属字段 ——
    await call(sitesTool, { action: 'update', alias: 'web', protocol: 'ftp' })
    const backToFtp = await reread.getSite('web')
    check('非 FTPS 站点不带 ftpsMode', backToFtp?.ftpsMode === undefined, String(backToFtp?.ftpsMode))

    // —— 别名冲突与不存在 ——
    let conflict
    try {
      await call(sitesTool, { action: 'add', alias: 'web', host: 'x', username: 'y' })
    } catch (error) {
      conflict = error
    }
    check('重复别名被拒', conflict instanceof Error && /已存在|already exists/.test(conflict.message), String(conflict?.message))
    let missing
    try {
      await call(sitesTool, { action: 'update', alias: 'nope', host: 'x', username: 'y' })
    } catch (error) {
      missing = error
    }
    check('更新不存在的站点被拒', missing instanceof Error && /不存在|does not exist/.test(missing.message), String(missing?.message))

    // —— 删除 ——
    const removed = await call(sitesTool, { action: 'remove', alias: 'secure' })
    check('删除成功', /已从保险库删除|Removed/.test(removed), removed)
    check('删除后确实没了', (await reread.getSite('secure')) === undefined)

    // —— ftp 工具的参数校验（不触达子进程） ——
    let noSite
    try {
      await call(ftpTool, { action: 'list', site: 'ghost' })
    } catch (error) {
      noSite = error
    }
    check('未知站点被拒', noSite instanceof Error && /No FTP site named ghost/.test(noSite.message), String(noSite?.message))

    let noPath
    try {
      await call(ftpTool, { action: 'list', site: 'web' })
    } catch (error) {
      noPath = error
    }
    check('list 缺 path 被拒', noPath instanceof Error && /path/.test(noPath.message), String(noPath?.message))

    let recursiveRejected
    try {
      await call(ftpTool, { action: 'upload', site: 'web', local: 'a.txt', path: '/a.txt', recursive: true })
    } catch (error) {
      recursiveRejected = error
    }
    check('FTP 递归传输被提前拒绝', recursiveRejected instanceof Error && /recursive/.test(recursiveRejected.message),
      String(recursiveRejected?.message))

    let tooMany
    try {
      const files = Array.from({ length: 65 }, (_v, i) => ({ local: `f${i}.txt`, remote: `/f${i}.txt` }))
      await call(ftpTool, { action: 'upload', site: 'web', files })
    } catch (error) {
      tooMany = error
    }
    check('批量超过上限被拒', tooMany instanceof Error && /64|最多|At most/.test(tooMany.message), String(tooMany?.message))

    let chmodNoMode
    try {
      await call(ftpTool, { action: 'chmod', site: 'web', path: '/a.txt' })
    } catch (error) {
      chmodNoMode = error
    }
    check('chmod 缺 mode 被拒', chmodNoMode instanceof Error && /mode/.test(chmodNoMode.message), String(chmodNoMode?.message))

    let renameNoTarget
    try {
      await call(ftpTool, { action: 'rename', site: 'web', path: '/a.txt' })
    } catch (error) {
      renameNoTarget = error
    }
    check('rename 缺 to 被拒', renameNoTarget instanceof Error && /to/.test(renameNoTarget.message), String(renameNoTarget?.message))
  }
} finally {
  await rm(vaultDir, { recursive: true, force: true }).catch(() => undefined)
}

if (failures.length > 0) {
  console.error(`\n✖ ${failures.length} 项失败 / ${passed + failures.length} 项`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`✔ ftp-host: ${passed} 项全部通过`)
