/**
 * 集成回归：`apply()` 在假 Host 上下文中能否完成注册，并跟随 DSH 的界面语言。
 *
 * 覆盖三件在真实界面里最容易失效、但单测模块单独跑不到的事：
 * 1. 插件激活时把 8 个工具、1 个命令、设置接口都注册上；
 * 2. `/hosts` 的 description / input.hint 在**注册那一刻**取自 DSH 的 locale 偏好；
 * 3. 用户在设置里切语言后，命令被换一份定义，结果正文也跟着换语言。
 *
 * 运行：node test/host-apply.mjs
 */
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { applyPreference, resetLocaleForTests, t } from '../lib/i18n.js'
import { API_PREFIX } from '../lib/vault-api.js'

let passed = 0
const failures = []
function check(name, condition, detail) {
  if (condition) {
    passed += 1
    return
  }
  failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

const vaultDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-ssh-vault-apply-'))

/**
 * 调一次设置接口，返回解析后的 envelope。
 * @param handler - 路由处理器。
 * @param action - 路由末段。
 * @param payload - JSON 请求体。
 * @returns 解析后的 envelope；解析失败时为 `undefined`。
 */
async function callApi(handler, action, payload) {
  const res = {
    statusCode: 0,
    body: '',
    writeHead(status) { this.statusCode = status },
    end(chunk) { this.body = chunk ?? '' },
  }
  const body = Buffer.from(JSON.stringify(payload ?? {}), 'utf8')
  await handler({
    method: 'POST',
    url: `${API_PREFIX}/${action}`,
    headers: {},
    async *[Symbol.asyncIterator]() {
      yield body
    },
    destroy() {},
  }, res)
  try {
    return JSON.parse(res.body)
  } catch {
    return undefined
  }
}

/**
 * 造一个够用的假 Host 上下文：记录注册项，并允许测试主动触发设置文档更新。
 * @param initialPreference - `locale.preference` 的初始值。
 */
function harness(initialPreference) {
  const state = {
    preference: initialPreference,
    tools: [],
    commands: [],
    settingsListeners: [],
    labels: [],
    routes: [],
    connection: {
      requestRejection: (req) => (req?.headers?.['x-test-reject'] === '403' ? 403 : undefined),
    },
  }
  const cleanups = []
  const emitSettingsUpdate = (namespace) => {
    for (const listener of [...state.settingsListeners]) listener(namespace)
  }
  const makeCtx = (extra = {}) => ({
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    effect(factory, label) {
      state.labels.push(label ?? '')
      const dispose = factory()
      if (typeof dispose === 'function') cleanups.push(dispose)
      return () => {}
    },
    inject(names, callback) {
      const services = {}
      for (const name of names) {
        if (name === 'settings') {
          services.settings = {
            describe: () => [{ ns: 'locale', value: { preference: state.preference } }],
          }
        } else if (name === 'webServer') {
          services.webServer = {
            register: (route) => {
              state.routes.push(route)
              return () => {}
            },
          }
        } else if (name === 'commands') {
          services.commands = {
            register: (definition) => {
              state.commands.push(definition)
              return () => {
                const index = state.commands.indexOf(definition)
                if (index >= 0) state.commands.splice(index, 1)
              }
            },
          }
        }
      }
      callback(makeCtx({ ...services, on: this.on, get: this.get }))
    },
    on(event, listener) {
      if (event !== 'settings/document-updated') return () => {}
      state.settingsListeners.push(listener)
      return () => {
        const index = state.settingsListeners.indexOf(listener)
        if (index >= 0) state.settingsListeners.splice(index, 1)
      }
    },
    get(name) {
      if (name === 'connection') return state.connection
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
  return {
    state,
    ctx: makeCtx(),
    emitSettingsUpdate,
    dispose() {
      while (cleanups.length > 0) {
        try {
          cleanups.pop()()
        } catch {
          // 清理失败不影响结论。
        }
      }
    },
  }
}

try {
  if (process.platform !== 'win32') {
    // 这个插件声明为 Windows-only：非 Windows 上 apply 必须在任何注册之前抛错，
    // 而不是带着明文密钥/缺失的 askpass 继续启动。
    const refused = harness('zh')
    let error
    try {
      apply(refused.ctx, { vaultDir, keyProtection: 'file' })
    } catch (caught) {
      error = caught
    }
    check('非 Windows 平台拒绝加载', error instanceof Error && /Windows|Windows only|仅支持 Windows/.test(error.message),
      error === undefined ? 'apply 没有抛错' : String(error.message))
    check('拒绝加载时不注册工具', refused.state.tools.length === 0, String(refused.state.tools.length))
    check('拒绝加载时不注册命令', refused.state.commands.length === 0, String(refused.state.commands.length))
    check('拒绝加载时不订阅设置文档', refused.state.settingsListeners.length === 0, String(refused.state.settingsListeners.length))
  } else {

  // —— 中文界面：注册项与结果正文都是中文 ——
  resetLocaleForTests()
  const zh = harness('zh')
  apply(zh.ctx, { vaultDir, keyProtection: 'file' })

  check('注册 8 个工具', zh.state.tools.length === 8 && zh.state.tools.some(tool => tool.name === 'ssh_workspace'), String(zh.state.tools.length))
  const zhToolNames = zh.state.tools.map((tool) => tool.name)
  check('注册了 ssh_tunnel', zhToolNames.includes('ssh_tunnel'), zhToolNames.join(','))
  check('注册了 ftp_sites 与 ftp', zhToolNames.includes('ftp_sites') && zhToolNames.includes('ftp'), zhToolNames.join(','))
  check('注册 /hosts 命令', zh.state.commands.length === 1, String(zh.state.commands.length))

  // 设置接口必须把请求交给宿主 Connection 的信任栅栏（与 /api 同一套判定）。
  const apiRoute = zh.state.routes.find((route) => route.path === API_PREFIX)
  check('注册设置接口路由', apiRoute !== undefined)
  if (apiRoute !== undefined) {
    const rejectedRes = {
      statusCode: 0,
      headers: undefined,
      body: '',
      writeHead(status, headers) {
        this.statusCode = status
        this.headers = headers
      },
      end(chunk) {
        this.body = chunk ?? ''
      },
    }
    await apiRoute.handler({
      method: 'POST',
      url: `${API_PREFIX}/list`,
      headers: { 'x-test-reject': '403' },
    }, rejectedRes)
    check('设置接口先过宿主信任栅栏', rejectedRes.statusCode === 403 && rejectedRes.body === 'forbidden',
      `${rejectedRes.statusCode}/${rejectedRes.body}`)

    // —— 诊断日志：设置页的开关必须真的控制插件自己的日志 ——
    const off = await callApi(apiRoute.handler, 'diagnostics', {})
    check('诊断日志默认关闭', off?.value?.enabled === false, JSON.stringify(off))
    const on = await callApi(apiRoute.handler, 'setDiagnostics', { enabled: true })
    check('设置接口可开启诊断日志', on?.value?.enabled === true, JSON.stringify(on))

    const sshRun = zh.state.tools.find((tool) => tool.name === 'ssh_run')
    let toolError
    try {
      // 只给一个不存在的别名：不触发真实 SSH，但会走一遍工具的错误路径。
      await sshRun.execute({ host: 'ghost', command: 'true' }, { signal: undefined })
    } catch (caught) {
      toolError = caught
    }
    check('未知主机的工具调用抛错', toolError instanceof Error, String(toolError))
    const status = await callApi(apiRoute.handler, 'diagnostics', {})
    const logged = (status?.value?.entries ?? []).join('\n')
    check('工具失败进入诊断日志', logged.includes('tool:ssh_run'), logged.slice(0, 200))
    check('日志带上主机别名', logged.includes('host=ghost'), logged.slice(0, 200))
  }

  const zhCommand = zh.state.commands[0]
  check('中文界面下命令描述为中文', zhCommand?.description === t('hosts.description', {}, 'zh'), zhCommand?.description)
  check('中文界面下输入提示为中文', zhCommand?.input?.hint === t('hosts.hint', {}, 'zh'), zhCommand?.input?.hint)

  const zhNatural = await zhCommand.handler({ rawInput: 'kali; 帮我看看磁盘空间' })
  check('中文界面下自然语言提示为中文', zhNatural.text.includes('看起来是自然语言'), zhNatural.text.slice(0, 80))

  const zhEmpty = await zhCommand.handler({ rawInput: '' })
  check('中文界面下空保险库提示为中文', zhEmpty.text.includes('SSH 保险库为空'), zhEmpty.text)

  // —— 切到英文：命令定义被换掉，结果正文也换 ——
  zh.state.preference = 'en'
  zh.emitSettingsUpdate('locale')

  check('切换语言后命令仍只有一个', zh.state.commands.length === 1, String(zh.state.commands.length))
  const enCommand = zh.state.commands[0]
  check('切换语言后命令是新的定义对象', enCommand !== zhCommand)
  check('英文界面下命令描述为英文', enCommand?.description === t('hosts.description', {}, 'en'), enCommand?.description)
  check('英文界面下输入提示为英文', enCommand?.input?.hint === t('hosts.hint', {}, 'en'), enCommand?.input?.hint)

  const enNatural = await enCommand.handler({ rawInput: 'kali; 帮我看看磁盘空间' })
  check('英文界面下自然语言提示为英文', enNatural.text.includes('looks like natural language'), enNatural.text.slice(0, 80))
  // 用户原句会被原样引用，所以先摘掉它再检查模板本身没有残留中文。
  check('英文结果模板里没有残留中文', !/[\u4e00-\u9fff]/.test(enNatural.text.replace('帮我看看磁盘空间', '')), enNatural.text)

  const enEmpty = await enCommand.handler({ rawInput: '' })
  check('英文界面下空保险库提示为英文', enEmpty.text.includes('SSH vault is empty'), enEmpty.text)

  // 只指定不存在的别名：不触发真实 SSH，用来验证分节标题与「未找到」也换语言。
  const enUnknown = await enCommand.handler({ rawInput: 'ghost' })
  check('英文界面下分节标题为英文', enUnknown.text.includes('─── Connection:fail ───'), enUnknown.text)
  check('英文界面下未找到提示为英文', enUnknown.text.includes('Not found: ghost'), enUnknown.text)

  // —— 没有显式偏好时保持中文默认 ——
  // Stop the previous host's delayed preference retries before resetting
  // the process-wide locale. Otherwise a slow child may switch to English.
  zh.dispose()
  resetLocaleForTests()
  const fallback = harness(undefined)
  // Node 不接受 OpenSSH 的 -T / -o 参数，用它产生真实的子进程 stderr，测试不发起连接。
  apply(fallback.ctx, { vaultDir, keyProtection: 'file', sshExecutable: process.execPath })
  check('无显式偏好时默认中文', fallback.state.commands[0]?.description === t('hosts.description', {}, 'zh'), fallback.state.commands[0]?.description)

  const tools = new Map(fallback.state.tools.map((tool) => [tool.name, tool]))
  await tools.get('ssh_hosts').execute({ action: 'add', alias: 'fixture', host: 'example.invalid', username: 'test' }, {})
  for (const name of ['ssh_run', 'ssh_probe']) {
    const tool = tools.get(name)
    const args = { host: 'fixture', ...(name === 'ssh_run' && { command: 'true' }) }
    const result = { content: tool.output.render(args, await tool.execute(args, {})) }
    const modelText = result.content[0].text
    const view = tool.presentResult(args, result)
    check(`${name} 智能体保留原生错误、分类和 shell 说明`, modelText.includes('[stderr]')
      && modelText.includes(t('err.catRemote')) && modelText.includes('本次远端实际使用的 shell 是'), modelText)
    check(`${name} 卡片只展示状态标记之前的输出`, view.exitCode !== 0 && view.output.includes('[stderr]')
      && view.output === modelText.slice('```console\n'.length, modelText.indexOf('\n[exit code:')), view.output)
    check(`${name} 渲染卡片不修改智能体结果`, result.content[0].text === modelText)
  }

  fallback.dispose()
  // 显式偏好保持到进程结束也无妨；这里恢复默认，便于未来追加用例。
  resetLocaleForTests()
  applyPreference('zh')
  }
} finally {
  await rm(vaultDir, { recursive: true, force: true })
}

console.log(`${passed} 项通过，${failures.length} 项失败`)
for (const failure of failures) console.error(`FAIL: ${failure}`)
if (failures.length > 0) process.exit(1)
console.log('全部通过')
