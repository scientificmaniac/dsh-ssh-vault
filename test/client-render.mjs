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
    useState: (initial) => [stateQueue.length ? stateQueue.shift() : typeof initial === 'function' ? initial() : initial, () => {}],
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

  // 分区与主机区是两个独立的块：它们的外层 style 都该带 section 分隔线的 key。
  const sections = findAll(tree, (node) => node.props?.style?.borderTop !== undefined)
  check('渲染出分区分隔', sections.length >= 1, String(sections.length))
}

// Exercise actual host card and nested form render functions with the same view shape as /list.
const host = { alias: 'db', host: 'db.***', username: 'a**', authType: 'agent', tags: ['lab'], port: 22,
  shell: 'bash', jump: 'gateway', hostKeyPolicy: 'strict', compression: true }
const ready = { status: 'ready', hosts: [host], sites: [], error: '', keyMode: 'passphrase', terminal: true, vmControl: null }
stateQueue = [ready, { mode: 'edit', record: host }, 'lab', 'db']
const loaded = Settings({})
const nested = (tree, name) => {
  const node = findAll(tree, (item) => item.type?.name === name)[0]
  if (!node) throw new Error(`Missing component ${name}`)
  return node.type(node.props)
}
check('主机卡片显示跳板和搜索', textsOf(loaded).includes('gateway') && findAll(loaded, (item) => item.props.type === 'search').length === 1)
check('启用本地终端时显示按钮', !!findButton(loaded, '打开交互终端'))
check('启用本地终端时允许在控制台输入验证码', !!findButton(loaded, '手动验证（OTP）'))
const edit = nested(loaded, 'HostForm')
check('SSH Agent 单选框可回显', findAll(edit, (item) => item.props.type === 'radio' && item.props.checked).length === 1 && textsOf(edit).includes('SSH Agent'))
check('agent 表单不包含密码输入框', findAll(edit, (item) => item.props.type === 'password').length === 0)
check('严格检查和压缩正确回显', findAll(edit, (item) => item.props.type === 'checkbox' && item.props.checked).length === 2)
const panel = nested(loaded, 'IdentityPanel')
check('指纹与密钥面板', !!findButton(panel, '读取远端指纹') && !!findButton(panel, '生成密钥对'))
const controls = nested(loaded, 'VaultControls')
check('设置页提供 SSH 配置导出', !!findButton(controls, '导出 SSH 配置'))
check('设置页提供审计开关', textsOf(nested(loaded, 'AuditPanel')).includes('记录操作摘要'))
check('加密备份与锁定控件', !!findButton(controls, '下载加密备份') && !!findButton(controls, '锁定保险库'))
check('默认不勾选私钥导出', findAll(controls, (item) => item.props.type === 'checkbox' && item.props.checked === false).length === 1)
check('修改主口令要求现有口令和两次输入', !!findButton(controls, '修改主口令') && findAll(controls, (item) => item.props.type === 'password').length === 4)
stateQueue = [ready, null, 'unmatched']
check('不匹配的主机被过滤', !textsOf(Settings({})).includes('db'))
stateQueue = [{ ...ready, locked: true }]
const locked = Settings({})
check('锁定后隐藏主机并提供解锁', !textsOf(locked).includes('db') && !!findButton(nested(locked, 'VaultControls'), '解锁'))
const terminal = registrations.find((item) => item.options.key === 'ssh_run').component({}).props.children.type
stateQueue = [{ id: 'call-123', text: 'preview only' }]
const liveRow = terminal({ callId: 'call-123', block: { name: 'ssh_run', argsRaw: '{"host":"db"}' } })
check('运行卡片渲染该调用的实时输出', textsOf(liveRow).includes('preview only'))
stateQueue = [{ id: 'old', text: 'stale preview' }]
const final = terminal({ callId: 'call-123', block: { kind: 'tool', call: { name: 'ssh_run', argsRaw: '{}' }, content: [{ type: 'text', text: 'final output' }] } })
check('结束后切换到最终输出', textsOf(final).includes('final output') && !textsOf(final).includes('stale preview'))

// —— 静态结构检查：SiteForm 里的字段与文案键真的存在 ——
//
// 组件是闭包，外部拿不到 SiteForm 的引用；从源码里检查它引用的每个 t('…') 键
// 都在字典里，这比渲染一个需要大量状态注入的表单更直接。
const siteFormSource = SOURCE.slice(SOURCE.indexOf('function SiteForm'), SOURCE.indexOf('function DiagnosticsCard'))
check('找到 SiteForm 源码', siteFormSource.length > 2000, String(siteFormSource.length))
const usedKeys = [...siteFormSource.matchAll(/\bt\('([A-Za-z][\w]*)'\)/g)].map((match) => match[1])
const uniqueKeys = [...new Set(usedKeys)]
const missing = uniqueKeys.filter((key) => typeof localeState.namespace?.zh?.[key] !== 'string')
check('SiteForm 引用的文案键都在字典里', missing.length === 0, `缺: ${missing.join(', ')}`)
check('SiteForm 覆盖了协议与端口', uniqueKeys.includes('siteProtocol') && uniqueKeys.includes('sitePort'))
check('SiteForm 覆盖了证书选项', uniqueKeys.includes('siteInsecure') && uniqueKeys.includes('siteCaCert'))

// 站点分区同理：它引用的键也必须都有。
const sectionSource = SOURCE.slice(SOURCE.indexOf('const sitesSection'), SOURCE.indexOf('return h(\'div\', { className: SCOPE'))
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
