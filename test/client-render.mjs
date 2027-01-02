/**
 * 渲染回归：设置页的 FTP 站点分区**真的能被渲染出来**。
 *
 * `client-smoke.mjs` 只验证注册项与字典，不渲染组件树——所以「站点分区写错一个
 * 样式键」或「表单里引用了未定义的文案」那种问题它抓不到。这个用例用一个极小的
 * React 替身把 `SshVaultSettings` 真的调用一遍，再对返回的元素树做结构断言。
 *
 * 断言的是**结构**而不是视觉：卡片数量、按钮文案、徽章内容、表单字段是否存在。
 * 视觉由人工在设置页里看。
 *
 * 运行：node test/client-render.mjs
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { t as hostT } from '../lib/i18n.js'
import { parseExitStatus, renderTerminalBlock, withDiagnostics } from '../lib/ssh.js'
import { osIcons } from '../lib/remote-os.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SOURCE = readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')

let passed = 0
const failures = []
function check(name, condition, detail) {
  if (condition) {
    passed += 1
    return
  }
  failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

/**
 * 假 React：只够把组件**调用**一次并保留元素树。
 *
 * 关键的取舍：`useState` 返回真实值（不推进），`useEffect` 不执行——
 * 副作用依赖真实宿主，这里只关心「给定状态时渲染出什么」。
 *
 * `useContext` 必须返回真正的取词函数：组件内部走的是 `useT()`（`useContext` 加
 * 回落到 `fallbackT`），而不是 `props.t`。若这里返回 null，`useT()` 会落到
 * `fallbackT`——它在 Node 里读不到 `<html lang>`，于是**一律按英文**输出，
 * 断言中文文案的用例会全部失配（而且失配原因极难一眼看出）。
 *
 * 这里返回一层转发函数，真正的实现在 `translate` 里；apply 注册完字典之后再接上，
 * 顺序问题就不需要调用方操心。
 *
 * @param translate - 取词函数（读 `() => translate(key, vars)`）。
 */
let stateQueue = []
function fakeReact(translate) {
  const createElement = (type, props, ...children) => ({
    type,
    props: {
      ...(props ?? {}),
      ...(children.length === 0 ? {} : { children: children.length === 1 ? children[0] : children }),
    },
  })
  const createContext = (defaultValue) => ({
    defaultValue,
    Provider: { displayName: 'LocaleContext.Provider' },
  })
  return {
    createElement,
    createContext,
    useContext: () => (key, vars) => (translate === undefined ? key : translate(key, vars)),
    useState: (initial) => {
      const next = stateQueue.length ? stateQueue.shift() : undefined
      return [next === undefined ? (typeof initial === 'function' ? initial() : initial) : next, () => {}]
    },
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (initial) => ({ current: initial }),
  }
}

/** 递归收集元素树里所有文本。 */
function textsOf(node) {
  const out = []
  const walk = (current) => {
    if (current === null || current === undefined || current === false) return
    if (typeof current === 'string' || typeof current === 'number') {
      out.push(String(current))
      return
    }
    if (Array.isArray(current)) {
      for (const item of current) walk(item)
      return
    }
    if (typeof current === 'object' && current.props !== undefined) walk(current.props.children)
  }
  walk(node)
  return out
}

/** 按条件递归找元素。 */
function findAll(node, predicate, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, predicate, out)
    return out
  }
  if (typeof node !== 'object' || node.props === undefined) return out
  if (predicate(node)) out.push(node)
  findAll(node.props.children, predicate, out)
  return out
}

/** 找一个按钮（按文案）。 */
const findButton = (tree, label) => findAll(tree, (node) => node.type === 'button'
  && textsOf(node).join('') === label)[0]

/** 加载 client.js 并取出 factory。 */
function loadClient(tFn) {
  let captured = null
  const windowRef = { __ModuleLoader__: { load: (definition) => { captured = definition } } }
  const requireRef = (id) => {
    if (id !== 'react') throw new Error(`client.js 只该 require('react')，实际是 ${id}`)
    return fakeReact(tFn)
  }
  const run = new Function('window', 'require', SOURCE)
  run(windowRef, requireRef)
  return captured.factory(requireRef)
}

/** 假 locale：真实字典，按当前语言取词。 */
function createFakeLocale() {
  const state = { lang: 'zh', namespace: null }
  const locale = {
    register(_ns, dicts) {
      state.namespace = dicts
      return () => { state.namespace = null }
    },
    bind() {
      return (key, vars) => {
        const template = state.namespace?.[state.lang]?.[key] ?? state.namespace?.zh?.[key] ?? key
        if (vars === undefined) return template
        return template.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match))
      }
    },
  }
  return { locale, state }
}

/**
 * 当前生效的取词函数。字典由 `apply()` 注册，注册之前它是空实现，
 * 注册之后自动接上真实字典——组件要等到渲染时才调用，所以顺序无碍。
 */
let translate = (key) => key

const plugin = loadClient((key, vars) => translate(key, vars))
const { locale, state: localeState } = createFakeLocale()
// locale.bind() 返回的正是宿主给组件用的那个 t；把 translate 指向它。
translate = (key, vars) => locale.bind()(key, vars)

const registrations = []
const ctx = {
  get: (name) => (name === 'locale' ? locale : undefined),
  inject: () => {},
  effect: (callback) => {
    const dispose = callback()
    return () => { if (typeof dispose === 'function') dispose() }
  },
  slots: {
    inject: (_name, callback) => {
      const result = callback()
      if (result !== null && typeof result === 'object' && typeof result[Symbol.iterator] === 'function') {
        [...result]
        return () => {}
      }
      return () => {}
    },
    register: (options, component) => {
      registrations.push({ options, component })
      return () => {}
    },
  },
}

try {
  plugin.apply(ctx)
} catch (error) {
  console.error(`apply 抛错: ${error?.stack ?? error}`)
  process.exit(1)
}

const settingsEntry = registrations.find((item) => item.options.name === 'settings.section')
check('找到 settings.section 注册', settingsEntry !== undefined)

// 组件的真实签名是 ({ t }) => ... ——withLocale 已经包了一层，这里直接取内层。
const provider = settingsEntry?.component?.({ t: () => '' })
const Settings = provider?.props?.children?.type
check('取到设置页组件', typeof Settings === 'function', typeof Settings)

// 渲染：给一份「有两个站点、一个主机」的状态是不行的（状态由 useState 内建为 loading），
// 所以这里断言的是**加载态之外**的部分：标题、道具按钮、分区骨架。
let tree
try {
  tree = Settings({ t: locale.bind() })
} catch (error) {
  check('设置页能渲染', false, String(error?.stack ?? error).slice(0, 400))
}

if (tree !== undefined) {
  const texts = textsOf(tree)
  const joined = texts.join('\n')

  check('渲染出分区标题', texts.includes('FTP 站点'), texts.slice(0, 12).join(' | '))
  check('渲染出添加按钮', findButton(tree, '添加站点') !== undefined)
  check('加载中显示「加载中…」', texts.includes('加载中…'), joined.slice(0, 200))

  const management = findAll(tree, (node) => node.props.className === 'sv-panels')[0]
  check('管理面板只保留系统信息和保险库管理', findAll(management, (node) => node.props.className?.includes('sv-tab'))
    .map((node) => textsOf(node).join('')).join('|') === '系统信息|保险库管理' && !findButton(management, '添加站点'))
}

// Exercise actual host card and nested form render functions with the same view shape as /list.
const host = { alias: 'db', host: 'db.***', username: 'a**', authType: 'agent', tags: ['lab'], port: 22,
  shell: 'bash', jump: 'gateway', hostKeyPolicy: 'strict', compression: true }
const ready = { status: 'ready', hosts: [host], sites: [], error: '', keyMode: 'passphrase', terminal: true,
  version: '2.9.0', vaultDir: 'D:/demo/ssh-vault', vmControl: { state: 'ready', version: '1.4.0' } }
stateQueue = [ready, null, 'lab', 'db']
const loaded = Settings({})
const nested = (tree, name) => {
  const node = findAll(tree, (item) => item.type?.name === name)[0]
  if (!node) throw new Error(`Missing component ${name}`)
  return node.type(node.props)
}
const projectLinks = (tree) => findAll(tree, (node) => node.type === 'a')
const links = projectLinks(loaded)
check('项目按钮分别指向 GitHub 仓库与 npm 包', links.length === 2
  && links.some((a) => textsOf(a).join('') === 'GitHub' && a.props.href === 'https://github.com/scientificmaniac/dsh-ssh-vault')
  && links.some((a) => textsOf(a).join('') === 'npm' && a.props.href === 'https://www.npmjs.com/package/dsh-ssh-vault'))
check('外链独立打开且不携带来源', links.every((a) => a.props.target === '_blank' && a.props.rel === 'noopener noreferrer'))
check('页脚集中展示项目链接', projectLinks(findAll(loaded, (node) => node.props.className?.includes('sv-footer'))[0]).length === 2)
const info = findAll(loaded, (node) => node.props.className === 'sv-info')[0]
check('系统信息默认收起，含版本、保护方式和联动状态', info?.props.hidden && textsOf(info).includes('主口令')
  && textsOf(info).some((text) => text.includes('导入可用')) && textsOf(info).includes('dsh-ssh-vault v2.9.0'))
check('主列表仅展示连接统计与常用操作', ['共 1 台', '0 台可连接'].every((text) => textsOf(loaded).includes(text))
  && ['筛选', '多选', '添加连接'].every((label) => !!findButton(loaded, label)))
check('系统信息保留目录与重新检查操作', textsOf(info).includes(ready.vaultDir) && !!findButton(info, '用资源管理器打开') && !!findButton(info, '重新检查'))
const collapsed = nested(loaded, 'ConnectionRow')
check('主机保留测试，默认隐藏操作和详情', !!findButton(collapsed, '测试') && !textsOf(collapsed).includes('gateway')
  && !findButton(nested(collapsed, 'ConnectionMenu'), '删除'))
stateQueue = [true]
const menu = nested(collapsed, 'ConnectionMenu')
check('更多菜单提供编辑和删除，指纹与密钥已移入编辑页', !!findButton(menu, '编辑') && !!findButton(menu, '删除') && !findButton(menu, '指纹与密钥'))
const logo = findAll(collapsed, (node) => node.type?.name === 'ConnectionIcon')[0]
const misleading = { ...host, alias: 'windows', tags: ['centos'], description: 'ubuntu', username: 'kali' }
const detectedOs = { icon: 'ubuntu', prettyName: 'Ubuntu 24.04 LTS' }
const ubuntu = logo.type({ host: { ...misleading, detectedOs }, health: { status: 'fail' } })
check('离线时仍展示缓存的 Ubuntu 图标和版本', ubuntu.props.title === detectedOs.prettyName
  && findAll(ubuntu, (node) => node.type === 'circle' && node.props.fill === '#e85420').length === 1)
check('不从别名、标签、备注或账号猜测系统', logo.type({ host: misleading }).props.title === '未知系统')
const override = logo.type({ host: { ...host, detectedOs, osIcon: 'windows' } })
check('手动图标优先且悬停仍可见实际系统', override.props.title.includes('Windows') && override.props.title.includes(detectedOs.prettyName)
  && findAll(override, (node) => node.type === 'path' && node.props.fill === '#1684df').length === 1)
check('未知系统使用侧栏终端图标', findAll(nested(collapsed, 'ConnectionIcon'), (node) => node.type?.name === 'SshSettingsIcon').length === 1)
stateQueue = [true]
const row = nested(loaded, 'ConnectionRow')
check('主机卡片显示跳板和搜索', textsOf(row).includes('gateway') && findAll(loaded, (item) => item.props.type === 'search').length === 1)
check('启用本地终端时显示按钮', !!findButton(menu, '打开交互终端'))
check('启用本地终端时允许在控制台输入验证码', !!findButton(menu, '手动验证（OTP）'))
const browse = (tree) => findAll(tree, (item) => item.props.className === 'sv-browse')[0]
const named = (tree, name) => findAll(tree, (item) => item.props.name === name)[0]
const editorFor = (record, ...response) => {
  // 列表里同别名的那条记录才是编辑器回显的来源，所以要让 hosts 带上被测记录。
  stateQueue = [record ? { ...ready, hosts: [record] } : ready, { record }]
  const tree = Settings({})
  if (!browse(tree).props.hidden) throw new Error('Editor must hide the list')
  stateQueue = response
  return nested(tree, 'ConnectionEditor')
}
const address = { host: 'demo.example', port: 2222, username: 'demo' }
check('等待真实地址时不能提交脱敏数据', !findAll(editorFor(host), (item) => item.type?.name === 'ConnectionForm').length)
const failed = editorFor(host, 0, null, 'offline')
check('读取失败可重试或取消', textsOf(failed).includes('offline') && !!findButton(failed, '重试') && !!findButton(failed, '取消'))
const edit = nested(editorFor(host, 0, address), 'ConnectionForm')
const choices = findAll(named(edit, 'osIcon'), (item) => item.type === 'option').map((option) => option.props.value)
check('图标默认自动识别，手动选项与服务端白名单一致', named(edit, 'osIcon').props.value === 'auto'
  && choices.length === osIcons.size + 1 && [...osIcons].every((id) => choices.includes(id)))
check('每个系统都渲染独立 SVG', new Set([...osIcons].filter((id) => id !== 'terminal').map((id) => {
  const tree = logo.type({ host: { ...host, detectedOs: { icon: id } } })
  return JSON.stringify(findAll(tree, (item) => item.type === 'path').map((item) => item.props.d))
}).filter((paths) => paths !== '[]')).size === osIcons.size - 1)
const manual = nested(editorFor({ ...host, detectedOs, osIcon: 'terminal' }, 0, address), 'ConnectionForm')
check('手动通用图标回显，可切回已探测的系统', named(manual, 'osIcon').props.value === 'terminal'
  && textsOf(named(manual, 'osIcon')).some((text) => text.includes(detectedOs.prettyName))
  && nested(manual, 'ConnectionIcon').props.children.type.name === 'SshSettingsIcon')
check('编辑使用真实地址和端口', named(edit, 'host').props.value === address.host && named(edit, 'port').props.value === '2222'
  && named(edit, 'username').props.value === address.username)
check('认证下拉框包含六种方式并回显 SSH Agent', named(edit, 'authType').props.value === 'agent'
  && findAll(named(edit, 'authType'), (item) => item.type === 'option').length === 6)
check('agent 表单不包含密码输入框', findAll(edit, (item) => item.props.type === 'password').length === 0)
check('严格检查和压缩正确回显', findAll(edit, (item) => item.props.type === 'checkbox' && item.props.checked).length === 2)
const folds = findAll(edit, (item) => item.type === 'details')
check('指纹与密钥、高级设置和备注默认收起，高级与备注显示摘要', folds.length === 3 && folds.every((item) => !item.props.open)
  && textsOf(folds[0]).includes('指纹与密钥') && textsOf(folds[1]).includes('gateway · bash') && textsOf(folds[2]).includes('lab'))
const passwordEdit = nested(editorFor({ ...host, authType: 'password', hasPassword: true }, 0, address), 'ConnectionForm')
check('已保存密码需主动更换', !named(passwordEdit, 'password') && !!findButton(passwordEdit, '更换密码'))
const add = nested(editorFor(null), 'ConnectionForm')
check('新增默认口令认证，端口 22', named(add, 'password')?.props.type === 'password' && named(add, 'port').props.value === '22')
const keyEdit = nested(editorFor({ ...host, authType: 'key', privateKeyPath: '/id_ed25519' }, 0, address), 'ConnectionForm')
check('编辑已有私钥时仅展示路径模式', named(keyEdit, 'keyPath').props.value === '/id_ed25519' && !named(keyEdit, 'keyFile'))
const otp = nested(editorFor({ ...host, authType: 'keyboard-interactive', hostKeyPolicy: 'accept-new' }, 0, address), 'ConnectionForm')
check('OTP 强制严格指纹校验', findAll(otp, (item) => item.props.type === 'checkbox' && item.props.checked && item.props.disabled).length === 1)
const site = { alias: 'files', host: 'files.***', username: 'd***', authType: 'password', hasPassword: true,
  protocol: 'ftps', ftpsMode: 'implicit', port: 990, insecure: true, caCert: 'C:\\certs\\ca.pem', tags: [] }
stateQueue = [ready, { record: site, site: true }]
const siteTree = Settings({})
if (!browse(siteTree).props.hidden) throw new Error('Site editor must hide the list')
stateQueue = [0, { host: 'files.example.com', port: 990, username: 'deploy' }]
const siteEdit = nested(nested(siteTree, 'ConnectionEditor'), 'ConnectionForm')
check('FTP 站点不显示系统图标选择', !named(siteEdit, 'osIcon'))
check('站点编辑使用独立表单并回显协议、端口和证书选项', named(siteEdit, 'protocol').props.value === 'ftps-implicit'
  && named(siteEdit, 'port').props.value === '990' && named(siteEdit, 'host').props.value === 'files.example.com'
  && findAll(named(siteEdit, 'protocol'), (item) => item.type === 'option').length === 4
  && findAll(siteEdit, (item) => item.props.type === 'checkbox' && item.props.checked).length === 1
  && textsOf(siteEdit).includes('不校验证书'))
check('站点编辑不渲染 SSH 专属的指纹与密钥区', !findAll(siteEdit, (item) => item.type === 'details' && textsOf(item).includes('指纹与密钥')).length)
const init = {
  alias: 'db', host: 'demo.example', port: '2222', username: 'demo', authType: 'agent',
  password: '', passphrase: '', keyPath: '', certificatePath: '', keySource: 'upload', keyFile: null,
  uploadPassphrase: '', uploadCertificatePath: '', jump: 'gateway', shell: 'bash', strict: true,
  compression: true, bindAddress: '', description: '', tags: 'lab',
}
const identityTree = editorFor(host, 0, address)
stateQueue = [init, init, false, {}, false, false, false, false, true]
const identityForm = nested(identityTree, 'ConnectionForm')
const panel = nested(identityForm, 'IdentityPanel')
check('指纹与密钥面板', !!findButton(panel, '读取远端指纹') && !!findButton(panel, '生成密钥对'))
const controls = nested(loaded, 'VaultControls')
const config = findAll(controls, (node) => node.props.className === 'sv-config')[0]
check('SSH 配置导入导出共用一行，简短按钮保留完整名称', findButton(config, '导入')?.props['aria-label'] === '导入 SSH 配置'
  && findButton(config, '导出')?.props['aria-label'] === '导出 SSH 配置')
stateQueue = [{ status: 'ready', enabled: true, entries: ['log entry'], error: '', path: 'demo.log', bytes: 9 }]
const logs = nested(loaded, 'DiagnosticsCard')
const summaries = findAll([controls, nested(loaded, 'AuditPanel'), logs], (node) => node.type === 'details')
check('改密、备份、审计和日志默认收起，共用同一折叠组', summaries.length === 4
  && summaries.every((node) => !node.props.open && node.props.name === 'ssh-vault-tools'))
const logHeading = textsOf(findAll(logs, (node) => node.type === 'summary')[0])
check('收起日志仍能看到开关状态，内容留在展开区', logHeading.includes('已开启') && !logHeading.includes('log entry')
  && textsOf(logs).includes('log entry') && !!findButton(logs, '关闭日志'))
check('设置页提供审计开关', textsOf(nested(loaded, 'AuditPanel')).includes('记录操作摘要'))
check('加密备份与锁定控件', findButton(controls, '下载备份')?.props['aria-label'] === '下载加密备份'
  && findButton(controls, '导入备份')?.props['aria-label'] === '导入加密备份' && !!findButton(controls, '锁定保险库'))
check('默认不勾选私钥导出', findAll(controls, (item) => item.props.type === 'checkbox' && item.props.checked === false).length === 1)
check('修改主口令要求现有口令和两次输入', !!findButton(controls, '修改主口令') && findAll(controls, (item) => item.props.type === 'password').length === 4)
const rows = (tree) => findAll(tree, (item) => item.type?.name === 'ConnectionRow')
const mixed = { ...ready, sites: [{ ...host, alias: 'files', protocol: 'sftp' }] }
stateQueue = [mixed]
const blocks = browse(Settings({})).props.children.filter(Boolean)
const ftp = blocks.findIndex((item) => item.type === 'section' && item.props['aria-label'] === 'FTP 站点')
check('FTP 站点紧跟最后一台主机，位于项目链接之前', ftp > 0 && !blocks[ftp].props.hidden
  && rows(blocks[ftp - 1]).at(-1)?.props.host?.alias === 'db' && rows(blocks[ftp])[0]?.props.site?.alias === 'files'
  && projectLinks(blocks[ftp + 1]).length === 2)
stateQueue = [mixed, null, 'unmatched']
const filtered = Settings({})
check('筛选主机不隐藏 FTP 站点和添加按钮', rows(filtered).length === 1
  && rows(filtered)[0].props.site?.alias === 'files' && !!findButton(filtered, '添加站点'))
check('空站点列表保留添加入口', textsOf(loaded).includes('还没有配置任何 FTP 站点。') && !!findButton(loaded, '添加站点'))
stateQueue = [ready, null, 'unmatched']
check('不匹配的主机被过滤', rows(Settings({})).length === 0)
stateQueue = [{ ...ready, hosts: [], sites: [{ ...host, protocol: 'ftp', insecure: true }], vmControl: null }]
const sites = Settings({})
const siteRow = nested(sites, 'ConnectionRow')
check('旧宿主未提供联动状态时隐藏重新检查', !findButton(sites, '重新检查'))
check('FTP 折叠状态保留明文和证书警告', [translate('siteCleartextBadge'), translate('siteInsecureBadge')]
  .every((text) => textsOf(siteRow).includes(text)))
localeState.lang = 'en'
stateQueue = [{ ...ready, keyMode: 'dpapi', vmControl: { state: 'incompatible' } }]
const english = Settings({})
check('英文系统信息显示 DPAPI 和不兼容警告', ['System information', 'DPAPI', translate('vmCompatIncompatible')].every((s) => textsOf(english).includes(s)))
localeState.lang = 'zh'
stateQueue = [{ ...ready, locked: true }]
const locked = Settings({})
check('锁定后隐藏主机、站点和目录，保留项目链接和解锁', !rows(locked).length && !findButton(locked, '添加站点') && !textsOf(locked).includes(ready.vaultDir)
  && projectLinks(locked).length === 2 && !!findButton(nested(locked, 'VaultControls'), '解锁'))
const terminal = registrations.find((item) => item.options.key === 'ssh_run').component({}).props.children.type
stateQueue = [{ id: 'call-123', text: 'preview only' }]
const liveRow = terminal({ callId: 'call-123', block: { name: 'ssh_run', argsRaw: '{"host":"db"}' } })
check('运行卡片渲染该调用的实时输出', textsOf(liveRow).includes('preview only'))
for (const [args, title] of [[{ script: 'echo script' }, 'echo script'], [{ detach_status: 'build' }, 'detach_status build']]) {
  const row = terminal({ block: { name: 'ssh_run', argsRaw: JSON.stringify(args) } })
  check('终端显示脚本和查询标题 ' + title, textsOf(row).join(' ').includes(title))
}
stateQueue = [{ id: 'old', text: 'stale preview' }]
const final = terminal({ callId: 'call-123', block: { kind: 'tool', call: { name: 'ssh_run', argsRaw: '{}' }, content: [{ type: 'text', text: 'final output' }] } })
check('结束后切换到最终输出', textsOf(final).includes('final output') && !textsOf(final).includes('stale preview'))

function terminalCard(text, name = 'ssh_run') {
  const content = [{ type: 'text', text: renderTerminalBlock(text) }]
  const row = terminal({ block: { kind: 'tool', call: { name, argsRaw: '{}' }, content } })
  return { body: textsOf(findAll(row, (node) => node.type === 'pre')[0]).join(''), labels: textsOf(row) }
}
const nativeError = '[stderr]\nssh: connect to host 192.0.2.1 port 22: Connection timed out'
const agentNotes = [hostT('err.catConnection', {}, 'zh'), hostT('err.remoteShell', { shell: 'bash --norc -c' }, 'zh'),
  hostT('ssh.networkUnreachable', { bound: '' }, 'zh')].join('\n')
const failure = nativeError + '\n[exit code: 255]'
const tagged = withDiagnostics(failure, [agentNotes])
const card = terminalCard(tagged)
check('连接超时只显示原始 stderr 和退出码', card.body === nativeError && card.labels.includes('exit 255'), card.body)
check('旧版对话中的中文诊断也隐藏', terminalCard(failure + '\n' + agentNotes).body === nativeError)
const rawProbe = 'partial output\n[stderr]\nPermission denied\nConnection layer: native message'
const failedProbe = terminalCard([rawProbe, '[killed by signal: SIGTERM]', hostT('err.catAuth', {}, 'en'),
  hostT('err.remoteShell', { shell: 'bash' }, 'en')].join('\n'), 'ssh_probe')
check('英文探测结果保留信号和多行原生错误', failedProbe.body === rawProbe && failedProbe.labels.includes('SIGTERM'))
const partial = '⚠ 输出不完整\n[stderr]\npartial error\n[本地客户端已按时限中断]'
check('超时无退出码时保留中断状态和部分输出', terminalCard(withDiagnostics(partial, ['retry'])).body === partial)
const batchText = '1/2 succeeded\n── db [failed] ──\n' + tagged + '\n── web [ok] ──\nsecond host\n[exit code: 1]'
const batch = terminalCard(batchText)
check('批量失败保留主机退出码、后续输出及汇总状态', batch.body.includes(failure) && batch.body.endsWith('second host')
  && batch.labels.includes('exit 1') && !batch.body.includes('连接层') && batch.body === parseExitStatus(batchText).body)
check('成功命令自行输出的诊断文字不被过滤', terminalCard(agentNotes).body === agentNotes)
const multiline = '[stderr]\n[ssh-vault diagnostics]\n' + agentNotes + '\n[exit code: 42]\nlast line'
const original = withDiagnostics(multiline + '\n[exit code: -1]', [agentNotes])
check('多行原生错误即使长得像诊断和退出码也保留', terminalCard(original).body === multiline && parseExitStatus(original).body === multiline)
for (const name of ['ssh_transfer', 'ftp', 'ssh_tunnel']) {
  check(`${name} 只隐藏插件追加的建议`, terminalCard(withDiagnostics(nativeError, ['retry']), name).body === nativeError)
}

// The connection dialog and both workspace entry points share FileManager.
stateQueue = [false, false, true]
const filesDialog = nested(nested(loaded, 'ConnectionRow'), 'FilesDialog')
const manager = findAll(filesDialog, item => item.type?.name === 'FileManager')[0].type
const picker = (path, pending) => {
  const target = { alias: 'db', source: 'host' }
  const listing = { path: '/root', entries: [] }
  stateQueue = [[target], target, listing, path, false, '', [], '', undefined,
    undefined, [], '', [], pending, 'new folder']
  return manager({ picker: true, attach() {}, close() {} })
}
const browsing = picker('/root', null)
check('远端工作区选择器提供带文字的新建文件夹按钮', findButton(browsing, '新建文件夹')?.props.disabled === false)
check('选择目录时不提供重命名或删除', !findAll(browsing, item =>
  ['重命名', '删除'].includes(item.props['aria-label'])).length)
check('地址栏路径尚未打开时禁止在旧目录创建文件夹', findButton(picker('/other', null), '新建文件夹')?.props.disabled)
const creating = picker('/root', 'mkdir')
check('输入文件夹名称时只能创建并进入，不能误选父目录', findButton(creating, '创建并进入')?.props.disabled === false
  && findButton(creating, '选择此目录')?.props.disabled === true)

// —— 静态结构检查：ConnectionForm 里的字段与文案键真的存在 ——
//
// 组件是闭包，外部拿不到 ConnectionForm 的引用；从源码里检查它引用的每个 t('…') 键
// 都在字典里，这比渲染一个需要大量状态注入的表单更直接。
const formSource = SOURCE.slice(SOURCE.indexOf('function ConnectionForm'), SOURCE.indexOf('function DiagnosticsCard'))
check('找到 ConnectionForm 源码', formSource.length > 2000, String(formSource.length))
const usedKeys = [...formSource.matchAll(/\bt\('([A-Za-z][\w]*)'\)/g)].map((match) => match[1])
const uniqueKeys = [...new Set(usedKeys)]
const missing = uniqueKeys.filter((key) => typeof localeState.namespace?.zh?.[key] !== 'string')
check('ConnectionForm 引用的文案键都在字典里', missing.length === 0, `缺: ${missing.join(', ')}`)
check('ConnectionForm 覆盖了协议、端口与证书选项', ['siteProtocol', 'port', 'siteInsecure', 'siteCaCert']
  .every((key) => formSource.includes(`'${key}'`)))

// 站点分区同理：它引用的键也必须都有。
const sectionSource = SOURCE.slice(SOURCE.indexOf('const sitesSection'), SOURCE.indexOf('const openTerminal ='))
check('找到站点分区源码', sectionSource.length > 0)
const sectionKeys = [...new Set([...sectionSource.matchAll(/\bt\('([A-Za-z][\w]*)'\)/g)].map((match) => match[1]))]
const sectionMissing = sectionKeys.filter((key) => typeof localeState.namespace?.zh?.[key] !== 'string')
check('站点分区引用的文案键都在字典里', sectionMissing.length === 0, `缺: ${sectionMissing.join(', ')}`)

// 英文同样要齐：漏译会在切到英文时露出中文。
const enMissing = [...new Set([...uniqueKeys, ...sectionKeys])]
  .filter((key) => typeof localeState.namespace?.en?.[key] !== 'string')
check('站点相关文案有英文', enMissing.length === 0, `缺: ${enMissing.join(', ')}`)

// —— client 侧调用的 API 动作必须由服务端实现 ——
const apiSource = readFileSync(path.join(HERE, '..', 'lib', 'vault-api.js'), 'utf8')
for (const action of ['saveSite', 'removeSite', 'revealSite', 'testSite']) {
  check(`服务端实现 ${action}`, apiSource.includes(`action === '${action}'`), action)
}

if (failures.length > 0) {
  console.error(`\n✖ ${failures.length} 项失败 / ${passed + failures.length} 项`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`✔ client-render: ${passed} 项全部通过`)
