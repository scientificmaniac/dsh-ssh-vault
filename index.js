/**
 * SSH 保险库插件 —— 让智能体通过别名使用 SSH，同时把主机地址、端口、账号与口令
 * 全部保存在加密保险库中。
 *
 * SSH 主机工具：
 * - `ssh_hosts`    管理保险库里的主机（列出 / 查看 / 新增 / 修改 / 删除）
 * - `ssh_run`      在已保存主机上执行命令，可选后台运行
 * - `ssh_transfer` 在本地与主机之间传文件
 * - `ssh_probe`    连接自检并回读远端系统信息
 *
 * @module dsh-ssh-vault
 */

import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { changeAuth, externalAuth, hostOptions, jumpChain, manualProbe, selectHosts } from './lib/hosts.js'
import { cachedRemoteOs } from './lib/remote-os.js'
import { createIdentityManager, deployScript, generateKey, managedKeys, checkManagedKey, revokeScript } from './lib/identity.js'
import { batchDestinations, checkLargeTransfer, copyWithRetry, fileHash, transferOptions, validateTransfer } from './lib/transfer.js'
import { createSync, syncFields, validateSync } from './lib/rsync.js'
import { createSyncDispatcher } from './lib/sync-group.js'
import { openTerminal } from './lib/terminal.js'
import { allow, allowFiles } from './lib/access.js'
import { sessionPolicy } from './lib/session-policy.js'
import { interactiveTerminals } from './lib/interactive.js'
import { createRemoteFiles, sftpRunner } from './lib/remote-files.js'
import { createTransfers } from './lib/resumable.js'
import { remoteWorkspaces } from './lib/remote-workspace.js'
import { createWorkspaceFiles } from './lib/workspace-files.js'
import { Audit, LiveOutput, runBatch } from './lib/operations.js'
import { startBackgroundJob } from './lib/background.js'
import { TaskCenter } from './lib/task-center.js'
import { Diagnostics } from './lib/diagnostics.js'
import {
  DEFAULT_PORTS,
  MAX_BATCH_FILES,
  SITE_PROTOCOLS,
  buildSftpBatchLines,
  normalizeFtpsMode,
  normalizeProtocol,
  resolveRemotePath,
  runCurl,
  runSftp,
  sitePort,
} from './lib/ftp.js'
import { LOCALE_SETTINGS_NAMESPACE, applyPreference, onLocaleChange, readLocalePreference, t } from './lib/i18n.js'
import { assertSupportedPlatform } from './lib/platform.js'
import {
  MAX_TIMEOUT_MS,
  buildDetachScript,
  buildDetachStatus,
  buildScriptFileRunner,
  buildSudoProbeCommand,
  buildWaitScript,
  ensureAskpass,
  evaluateProbe,
  jumpRoute,
  promptHelper,
  looksLikeNaturalLanguage,
  parseExitStatus,
  parseSudoProbe,
  probeCommand,
  renderTerminalBlock,
  runRemote,
  pickShell,
  shellKind,
  transferFile,
  withDiagnostics,
} from './lib/ssh.js'
import {
  TunnelManager,
  buildSshdProbeCommand,
  checkForwards,
  diagnoseForwarding,
  parseSshdForwarding,
} from './lib/tunnel.js'
import { API_PREFIX, SETTINGS_PROBE_TIMEOUT_MS, createVaultApi, hardenFilePermissions } from './lib/vault-api.js'
import { Vault, defaultVaultDir, maskHost, maskUser } from './lib/vault.js'
import { enqueueLocked } from './lib/vault-lock.js'
import { createVmControlCompat } from './lib/vm-control-compat.js'
import { observation } from './lib/observation.js'
import { createVmLinks, vmRevision } from './lib/vm-links.js'

/** 插件名（同时是 Loader 行的 id）。 */
export const name = 'ssh-vault'
/** 依赖的 Host 服务：没有工具注册表就无法工作。 */
export const inject = ['tools']

/** 默认单次命令超时。 */
const DEFAULT_TIMEOUT_MS = 120000
/** 默认保留的输出上限（字符）。 */
const DEFAULT_MAX_OUTPUT = 200000

/**
 * 把一个字符串结果包装成最小可用的工具定义。
 * @param options - 工具名、描述、参数与执行函数。
 * @returns 可直接注册的工具定义。
 */
function textTool({ name: toolName, description, parameters, execute, terminal, presentCall, presentResult }) {
  return {
    name: toolName,
    host: 'explicit',
    description,
    parameters,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => {
        const text = typeof value === 'string' ? value : String(value)
        return [{ type: 'text', text: terminal === true ? renderTerminalBlock(text) : text }]
      },
    },
    execute,
    ...(presentCall !== undefined ? { presentCall } : {}),
    ...(presentResult !== undefined ? { presentResult } : {}),
  }
}

/**
 * 把一个工具的文本结果渲染成对话里的终端卡片。
 *
 * 用的是内置 shell 工具同一种卡片，所以在对话里呈现为「命令行 + 输出 + 退出码状态」。
 * 形状不符时返回 `undefined`，交回通用渲染。
 *
 * @param result - 工具结果，`content` 为展示块。
 * @returns 终端卡片视图，或 `undefined`。
 */
function terminalResult(result) {
  const block = Array.isArray(result?.content) && result.content.length === 1 ? result.content[0] : undefined
  if (block === undefined || block.type !== 'text') return undefined
  const text = block.text.replace(/^```console\n([\s\S]*)\n```$/, '$1')
  const { body, ...exit } = parseExitStatus(text)
  return { card: 'terminal', output: body, ...exit }
}

/**
 * 一次 SSH 调用的调用中卡片：标题是命令行本身，副标题标明走的是哪台主机。
 * @param args - 工具参数。
 * @param label - 用于副标题的动作前缀。
 * @returns 终端卡片视图。
 */
function terminalCall(title, host) {
  return { card: 'terminal', title, description: `ssh ${host ?? ''}` }
}

/**
 * 在录入前检查私钥文件，把公钥、PPK、路径不可读等问题挡在连接之前。
 * @param keyPath - 模型给出的私钥路径。
 * @returns 问题描述；可用时返回 `undefined`。
 */
async function inspectPrivateKey(keyPath) {
  const target = typeof keyPath === 'string' ? keyPath.trim() : ''
  if (target.length === 0) return t('err.keyEmpty')
  if (/\.pub$/i.test(target)) {
    return t('err.keyPublicSuffix', { path: target })
  }
  let content
  try {
    content = await readFile(target, 'utf8')
  } catch (error) {
    return t('err.keyReadFailed', { path: target, message: error instanceof Error ? error.message : String(error) })
  }
  const firstLine = (content.split(/\r?\n/, 1)[0] ?? '').trim()
  if (/^(ssh-rsa|ssh-ed25519|ssh-dss|ecdsa-sha2-|sk-ssh-|sk-ecdsa-)\b/.test(firstLine)) {
    return t('err.keyPublicContent', { path: target, prefix: firstLine.split(/\s+/)[0] })
  }
  if (/^PuTTY-User-Key-File/.test(firstLine)) {
    return t('err.keyPpkPath', { path: target })
  }
  if (!/PRIVATE KEY/.test(content.slice(0, 8192))) {
    return t('err.keyNotPemPath', { path: target })
  }
  return undefined
}

/**
 * 列出主机时的单行摘要。
 * @param record - 主机记录。
 * @param reveal - 是否显示完整地址与账号。
 * @returns 面向模型的摘要行。
 */
function describeHost(record, reveal) {
  const endpoint = reveal ? `${record.host}:${record.port}` : `${maskHost(record.host)}:${record.port}`
  const account = reveal ? record.username : maskUser(record.username)
  const auth = record.auth?.type ?? 'agent'
  const source = typeof record.bindAddress === 'string' && record.bindAddress.length > 0 ? ` via ${record.bindAddress}` : ''
  const tags = Array.isArray(record.tags) && record.tags.length > 0 ? `  [${record.tags.join(', ')}]` : ''
  const note = typeof record.description === 'string' && record.description.length > 0 ? `  — ${record.description}` : ''
  return `- ${record.alias}  (${endpoint}, ${account}, ${auth}${source}${record.jump ? ` jump=${record.jump}` : ''})${tags}${note}`
}

/** 失败类别 → 文案键；渲染时给失败结果加一行分类标签。 */
const CATEGORY_MESSAGE = {
  connection: 'err.catConnection',
  timeout: 'err.catTimeout',
  auth: 'err.catAuth',
  sudo: 'err.catSudo',
  remote: 'err.catRemote',
  truncated: 'err.catTruncated',
}

/**
 * 生成退出状态标记。
 *
 * 本地 ssh 客户端被信号终止时用 `[killed by signal: X]`（与内置 shell 工具的标记一致），
 * 否则用 `[exit code: N]`；Windows 上的负退出码已经在执行层还原成 -1 这种有符号值。
 * 超时与取消不显示信号/退出码：那两种情况下本地客户端是按我们的要求杀掉的，结果首行
 * 已经有 incomplete 提示与 timeout/cancelled 标记。
 *
 * @param result - 执行结果。
 * @returns 标记行数组。
 */
function exitStatusMarkers(result) {
  // 超时/取消时本地客户端是被我们主动杀掉的（Windows 上会看到 SIGTERM），
  // 这不是远端命令的退出状态；首行的 incomplete 提示与 timeout/cancelled 标记已经说明清楚。
  if (result.timedOut === true || result.aborted === true) return []
  if (typeof result.signal === 'string' && result.signal.length > 0) {
    return [`[killed by signal: ${result.signal}]`]
  }
  if (result.exitCode !== 0 && result.exitCode !== null) {
    return [`[exit code: ${result.exitCode}]`]
  }
  return []
}

/**
 * 把一次远程执行的结果整理成模型可见的文本，保持与内置 shell 工具一致的标记风格。
 *
 * 无论是正常结束、超时还是被取消，已收到的输出都会照常呈现——中断不等于失明。
 * 失败时额外给出「属于哪一层」的分类标签与本次实际使用的远端 shell：前者决定往哪个
 * 方向修，后者能解释「为什么同一条命令手工跑得好、插件里却报错」。
 *
 * @param result - 执行结果。
 * @returns 面向模型的文本。
 */
function renderRun(result) {
  const parts = []
  const out = result.stdout ?? ''
  const err = result.stderr ?? ''
  // 超时/取消时必须在**第一行**就说明输出不完整：半截输出（例如只列到一半的版本表）
  // 如果当成完整结果读，会得出完全错误的结论；末尾的状态标记又可能被长输出淹没。
  if (result.timedOut === true) parts.push(t('err.incompleteTimeout'))
  else if (result.aborted === true) parts.push(t('err.incompleteCancelled'))
  if (result.recovery) parts.push(result.recovery)
  if (out.length > 0) parts.push(out.replace(/\n+$/, ''))
  if (err.length > 0) parts.push(`[stderr]\n${err.replace(/\n+$/, '')}`)
  if (parts.length === 0) parts.push('(no output)')
  const advice = []
  const categoryKey = typeof result.category === 'string' ? CATEGORY_MESSAGE[result.category] : undefined
  if (categoryKey !== undefined) advice.push(t(categoryKey))
  // 输出溢出时给出完整日志路径：响应里只有摘要，证据不丢。
  const dumpedPath = result.stdoutPath ?? result.stderrPath
  if (typeof dumpedPath === 'string' && dumpedPath.length > 0) {
    const chars = (result.stdoutTotal ?? out.length) + (result.stderrTotal ?? err.length)
    parts.push(t('err.outputSaved', { path: dumpedPath, bytes: String(chars) }))
  }
  // 只在失败时回显 shell：成功时这行纯属噪音，失败时它常常就是答案本身。
  if ((result.exitCode !== 0 || result.signal !== undefined) && typeof result.remoteShell === 'string' && result.remoteShell.length > 0) {
    advice.push(t('err.remoteShell', { shell: result.remoteShell }))
  }
  if (Array.isArray(result.notes)) advice.push(...result.notes)
  return terminalText(result, parts, advice)
}

// 超时、取消、退出状态都属于卡片。正常完成时仍展示校验结果等附加信息。
function terminalText(result, parts, notes) {
  if (result.timedOut) parts.push(t('marker.timedOut'))
  if (result.aborted) parts.push(t('marker.cancelled'))
  parts.push(...exitStatusMarkers(result))
  if (result.exitCode === 0 && !result.timedOut && !result.aborted && !result.signal) {
    return [...parts, ...notes].join('\n')
  }
  return withDiagnostics(parts.join('\n'), notes)
}

/**
 * 组装一次「连通性 + 能力体检」的远端脚本。
 *
 * 一段脚本问清三件后续工具要用的事，比每件事各往返一次划算：
 * - 这台机器是什么（identity/kernel/os/cwd，沿用既有 probeCommand）；
 * - sudo 是免密、需口令还是没有（决定 ssh_run 的 sudo 形态）；
 * - sshd 是否允许转发、PermitOpen 限制了什么（决定 ssh_tunnel 能不能建、建之前要改什么）；
 * - 常用工具与磁盘内存（避免到现场才发现缺依赖）。
 *
 * @param shell - 主机记录里的 shell 字段。
 * @returns 远端脚本。
 */
function buildFullProbeScript(shell) {
  const base = probeCommand(shell)
  if (shellKind(shell) !== 'posix') return base
  return [
    base,
    buildSudoProbeCommand(),
    'echo "##tools##$(for c in python3 python node docker systemctl firewall-cmd; do command -v $c >/dev/null 2>&1 && printf \'%s \' $c; done)"',
    // 磁盘与内存采集同样按命令可用性保护：BusyBox 精简系统未必带 df/free/awk/tail。
    'if command -v df >/dev/null 2>&1 && command -v tail >/dev/null 2>&1; then echo "##disk##$(df -h / 2>/dev/null | tail -1 2>/dev/null)"; else echo "##disk##"; fi',
    'if command -v free >/dev/null 2>&1 && command -v awk >/dev/null 2>&1; then echo "##mem##$(free -m 2>/dev/null | awk \'NR==2{print $2" MB total, "$7" MB available"}\' 2>/dev/null)"; else echo "##mem##"; fi',
    // sshd 探测必须放在最后：它的脚本以 `exit 0` 收尾，放中间会把后面的命令全部截断。
    buildSshdProbeCommand(),
  ].join('\n')
}

/**
 * 插件入口。
 * @param ctx - 插件上下文。
 * @param config - Loader 行中的配置。
 */
export function apply(ctx, config = {}) {
  // Windows-only by design: DPAPI protects the data key and the askpass wrapper is a .cmd.
  // Refuse to load elsewhere instead of silently degrading the key to a plaintext file.
  // `package.json` `os: ["win32"]` blocks installation up front; this is the runtime backstop.
  assertSupportedPlatform()

  const vaultDir = typeof config.vaultDir === 'string' && config.vaultDir.length > 0
    ? config.vaultDir
    : defaultVaultDir()
  const keyProtection = config.keyProtection ?? 'dpapi'
  const connectTimeoutSec = Number.isFinite(config.connectTimeoutSec) ? config.connectTimeoutSec : 10
  const defaultTimeoutMs = Number.isFinite(config.defaultTimeoutMs) ? config.defaultTimeoutMs : DEFAULT_TIMEOUT_MS
  const maxOutputBytes = Number.isFinite(config.maxOutputBytes) ? config.maxOutputBytes : DEFAULT_MAX_OUTPUT
  const sshExecutable = config.sshExecutable ?? 'ssh'
  const scpExecutable = config.scpExecutable ?? 'scp'
  const sshConfigFile = typeof config.sshConfigFile === 'string' && config.sshConfigFile.length > 0
    ? config.sshConfigFile
    : undefined
  const live = new LiveOutput()
  const audit = new Audit(join(vaultDir, 'audit'), config.audit === true)
  const revealByDefault = config.maskHostAddress === false
  // 输出溢出的落地目录：默认放在保险库下的 outputs/，与密文、known_hosts 同处一地，
  // 不散落到用户的临时目录里。响应里只给摘要与路径，完整内容在这里。
  const outputDir = typeof config.outputDir === 'string' && config.outputDir.length > 0
    ? config.outputDir
    : join(vaultDir, 'outputs')
  /** 输出目录只需准备一次。 */
  let outputDirReady

  // —— 可开关的诊断日志 ——
  //
  // 默认关闭：只把开关的判断放在热点路径上，关着的时候不写内存、不碰磁盘、也不镜像到宿主
  // logger。打开之后才记录错误与事件，开关状态持久化在日志目录里，重启后保持。
  //
  // 配置形态两种都认：`logging: true` 与 `logging: { enabled, dir, maxBytes }`。
  const loggingConfig = typeof config.logging === 'object' && config.logging !== null ? config.logging : {}
  const diagnostics = new Diagnostics({
    dir: typeof loggingConfig.dir === 'string' && loggingConfig.dir.length > 0
      ? loggingConfig.dir
      : join(vaultDir, 'logs'),
    enabled: typeof config.logging === 'boolean' ? config.logging : loggingConfig.enabled === true,
    mirror: ctx.logger,
    maxBytes: Number.isFinite(loggingConfig.maxBytes) ? loggingConfig.maxBytes : undefined,
  })

  /**
   * 把一个工具的 `execute` 包一层：失败时写进诊断日志，然后原样抛出。
   *
   * 工具失败在界面上只呈现成一段文字，出问题的人看不到到堆栈；这里补上证据，
   * 但只在开关打开时留下，参数不整份进日志（里面可能有口令）。
   *
   * @param toolName - 工具名。
   * @param execute - 原执行函数。
   * @returns 包好的执行函数。
   */
  const traceTool = (toolName, execute) => async (args, exec) => {
    try {
      if (['ssh_run', 'ssh_transfer', 'ftp', 'ssh_probe'].includes(toolName)) {
        return await live.run(exec?.callId, (preview) => execute(args, { ...exec, preview }))
      }
      return await execute(args, exec)
    } catch (error) {
      if (error?.code === 'permission' && !error.audited) {
        await audit.track(toolName, error.alias, 'denied', exec?.agent?.id, async () => ({ denied: true }))
      }
      diagnostics.error(`tool:${toolName}`, error, {
        host: args?.host,
        alias: args?.alias,
        action: args?.action,
      })
      throw error
    }
  }

  /**
   * 注册工具：在 `textTool` 之上补上失败日志。
   * @param spec - 工具定义。
   * @returns 可直接交给 `ctx.tools.register` 的定义。
   */
  const scopedTool = sessionPolicy(ctx)
  const registerTool = (spec) => scopedTool(textTool({ ...spec, execute: traceTool(spec.name, spec.execute) }))

  // —— 本地转发隧道 ——
  //
  // 隧道是长生命周期资源，必须挂在插件生命周期上：插件卸载时若留着 ssh -N 子进程，
  // 本地端口会一直被占用，下次启动就会报「端口已被占用」而查不到占用者。
  const tunnelManager = new TunnelManager({
    sshExecutable,
    onEvent: (event) => {
      diagnostics.info('tunnel', `${event.type} ${event.id ?? ''}`.trim(), event.detail)
    },
  })
  ctx.effect(() => () => {
    return tunnelManager.dispose()
  }, 'ssh-vault: close tunnels')

  const observations = new Map()
  const fileRequests = new Set()
  let transfers
  let interactive
  let vmLinks
  const vault = new Vault({
    dir: vaultDir,
    keyProtection,
    masterPassword: config.masterPassword,
    idleLockMs: config.idleLockMs,
    onLock: async () => {
      observations.clear()
      vmLinks?.clear()
      for (const controller of fileRequests) controller.abort()
      transfers?.pauseAll()
      await interactive?.closeAll()
      workspaces.clear()
      savedTunnels.clear()
      await Promise.all(tunnelManager.list().map(({ id }) => tunnelManager.stop({ id })))
    },
  })

  const workspaces = remoteWorkspaces(ctx, vault, vaultDir)
  const tasks = new TaskCenter(vault)
  ctx.effect(() => async () => {
    vmLinks?.clear()
    for (const controller of fileRequests) controller.abort()
    workspaces.clear()
    await interactive?.closeAll()
    await tasks.dispose()
    vault.dispose()
  }, 'ssh-vault: clear key cache')

  // —— 与同目录下 dsh-vm-control 的兼容层 ——
  //
  // 这一层**不激活**对方插件：它只读清单、校验入口导出、按需 import 一次以确认「能加载」，
  // 然后提供一个把虚拟机 SSH 字段写进本保险库的接口。这样无论宿主先加载谁都不会撞名，
  // 因为本插件从不注册 `vm_*` 工具、`/vm-control` 路由或 `/vm` 命令。
  //
  // 配置（全部可选）：
  //   vmControl: {
  //     enabled,            // false 时完全休眠，原有 SSH 功能照旧
  //     dir,                // 显式插件目录；缺省时按包根与相邻目录探测
  //     searchRoots,        // 额外搜索根
  //     aliasPolicy,        // 默认别名冲突策略：reuse | suffix | overwrite
  //     allowOverwrite,     // 是否允许 overwrite（仍要求请求带 confirm=true）
  //     cacheTtlMs, retryTtlMs, probeModule
  //   }
  const vmControlConfig = typeof config.vmControl === 'object' && config.vmControl !== null ? config.vmControl : {}
  const vmCompat = createVmControlCompat({
    enabled: config.vmControl !== false && vmControlConfig.enabled !== false,
    dir: typeof vmControlConfig.dir === 'string' && vmControlConfig.dir.trim().length > 0
      ? vmControlConfig.dir
      : (typeof process.env.DSH_VM_CONTROL_DIR === 'string' && process.env.DSH_VM_CONTROL_DIR.length > 0
        ? process.env.DSH_VM_CONTROL_DIR
        : undefined),
    searchRoots: Array.isArray(vmControlConfig.searchRoots) ? vmControlConfig.searchRoots : [],
    store: vault,
    logger: diagnostics.logger,
    diagnostics,
    aliasPolicy: typeof vmControlConfig.aliasPolicy === 'string' ? vmControlConfig.aliasPolicy : 'reuse',
    allowOverwrite: vmControlConfig.allowOverwrite !== false,
    cacheTtlMs: Number.isFinite(vmControlConfig.cacheTtlMs) ? vmControlConfig.cacheTtlMs : undefined,
    retryTtlMs: Number.isFinite(vmControlConfig.retryTtlMs) ? vmControlConfig.retryTtlMs : undefined,
    probeModule: vmControlConfig.probeModule !== false,
    // 服务探针惰性求值：webServer / commands 往往比本插件晚就绪，启动时快照会得到
    // 一份永久过时的结论。每次查询时现取，加载顺序因此不需要被假设。
    serviceProbe: () => ({
      tools: ctx.tools !== undefined,
      settings: ctx.get('settings') !== undefined,
      webServer: ctx.get('webServer') !== undefined,
      commands: ctx.get('commands') !== undefined,
    }),
  })
  ctx.effect(() => () => vmCompat.dispose(), 'ssh-vault: release vm-control compat cache')

  // —— 界面语言：跟随 DSH 的「设置 → 常规 → 语言」——
  //
  // 用户的显式选择由 `@deepseek-ai/dsh-client-locale` 写进 Host 设置（`locale.preference`），
  // 所以 Host 侧也能读到——不靠浏览器语言猜，否则「DSH 切成英文、系统是中文」时永远猜错。
  // settings 服务可能比本插件晚就绪，因此首次读取重试几次；之后的切换由文档更新事件驱动。
  ctx.inject(['settings'], (settingsCtx) => {
    const sync = () => {
      try {
        const preference = readLocalePreference(settingsCtx.settings)
        if (preference !== undefined) applyPreference(preference)
      } catch {
        // settings 尚未就绪：留给下一次重试或文档更新事件。
      }
    }
    settingsCtx.effect(() => {
      const off = settingsCtx.on('settings/document-updated', (namespace) => {
        if (String(namespace) !== LOCALE_SETTINGS_NAMESPACE) return
        sync()
      })
      // 先同步读一次：多数情况下 settings 已经就绪，命令的初始注册就能用对语言。
      sync()
      // 首次激活时 settings 可能还没就绪；几次重试足够覆盖启动窗口。定时器不阻止进程退出。
      const timers = [250, 1000, 3000].map((delay) => {
        const timer = setTimeout(sync, delay)
        timer.unref?.()
        return timer
      })
      return () => {
        off()
        for (const timer of timers) clearTimeout(timer)
      }
    }, 'ssh-vault: locale preference')
  })

  // known_hosts 默认落在保险库目录里，因此永不触碰用户的 ~/.ssh。
  const knownHostsPath = typeof config.knownHostsFile === 'string' && config.knownHostsFile.length > 0
    ? config.knownHostsFile
    : vault.knownHostsPath

  /** 非 ASCII 保险库路径时专用的临时 askpass 目录。 */
  let helperDir
  ctx.effect(() => () => {
    if (helperDir) void rm(helperDir, { recursive: true, force: true }).catch(() => {})
  }, 'ssh-vault: temporary askpass helper')
  /** 串行化 askpass 文件的准备过程。 */
  let askpassReady

  /**
   * 惰性准备保险库目录与 askpass 辅助脚本。
   * @returns askpass 包装器的绝对路径。
   */
  const prepare = () => {
    if (askpassReady === undefined) {
      askpassReady = vault.ensureDir().then(async (dir) => {
        // Windows OpenSSH may fail to launch a .cmd whose path contains non-ASCII characters.
        if (/[^\x20-\x7e]/.test(dir)) {
          helperDir = await mkdtemp(join(tmpdir(), 'dsh-askpass-'))
          dir = helperDir
        }
        return ensureAskpass(dir)
      }).catch((error) => { askpassReady = undefined; throw error })
    }
    return askpassReady
  }

  /**
   * 解析一次连接需要的口令：优先使用 DSH 凭据服务中的引用，其次使用保险库内密文。
   * @param record - 主机记录。
   * @returns 口令；使用密钥或 ssh-agent 时为 `undefined`。
   */
  const resolveSecret = async (record) => {
    const storedPassword = record.auth?.type === 'password'
      && typeof record.auth.password === 'string' && record.auth.password.length > 0
      ? record.auth.password
      : undefined
    if (typeof record.credentialRef === 'string' && record.credentialRef.length > 0) {
      const credentials = ctx.get('credentials')
      if (credentials !== undefined) {
        const resolved = await credentials.resolve(record.credentialRef)
        if (resolved !== undefined) return { value: resolved.value }
      }
      // 凭据引用不可用属于「环境问题」，不该让整台主机连坐。保险库里还有口令就回退，
      // 并把回退这件事写进结果——否则它会被误读成认证失败，掩盖真正的原因。
      if (storedPassword !== undefined) {
        return {
          value: storedPassword,
          note: t('err.credentialRefFallback', {
            alias: record.alias,
            ref: record.credentialRef,
            reason: credentials === undefined
              ? t('err.credentialsServiceAbsent')
              : t('err.credentialsNotConfigured'),
          }),
        }
      }
      throw new Error(t('err.credentialRefUnavailable', { alias: record.alias, ref: record.credentialRef }))
    }
    if (record.auth?.type === 'password') {
      if (storedPassword === undefined) {
        throw new Error(t('err.noPassword', { alias: record.alias }))
      }
      return { value: storedPassword }
    }
    if (record.auth?.type === 'key' && typeof record.auth.passphrase === 'string' && record.auth.passphrase.length > 0) {
      return { value: record.auth.passphrase }
    }
    return { value: undefined }
  }

  /**
   * 解析一次 sudo 需要的口令：优先主机记录里的 sudoPassword，其次复用登录口令。
   * @param record - 主机记录。
   * @returns 口令；缺失时为 `undefined`。
   */
  const resolveSudoPassword = async (record) => {
    if (typeof record.sudoPassword === 'string' && record.sudoPassword.length > 0) return { value: record.sudoPassword }
    if (record.auth?.type !== 'password') return { value: undefined }
    try {
      return await resolveSecret(record)
    } catch {
      return { value: undefined }
    }
  }

  /**
   * 取出主机记录，不存在时给出可操作的提示。
   * @param alias - 主机别名。
   * @returns 主机记录。
   */
  const requireHost = async (alias) => {
    if (typeof alias !== 'string' || alias.trim().length === 0) {
      throw new Error(t('err.aliasRequired'))
    }
    const record = await vault.get(alias)
    if (record === undefined) {
      const known = (await vault.list()).map((h) => h.alias)
      throw new Error(t('err.aliasNotFound', {
        alias,
        hint: known.length > 0 ? t('err.knownHosts', { list: known.join(', ') }) : t('err.vaultEmptyHint'),
      }))
    }
    return record
  }

  /**
   * 组装一次连接所需的公共参数。
   * @param record - 主机记录。
   * @param timeoutMs - 本次调用的超时；`0` 表示不限时。
   * @param bindAddress - 本次调用覆盖的出口源地址。
   * @returns 传给执行层的参数。
   */
  const connectionFor = async (record, timeoutMs, bindAddress, extraNotes, interactiveAuth = false, model = false) => {
    const askpass = await prepare()
    if (record.auth?.type === 'keyboard-interactive') {
      if (record.jump) throw new Error('Keyboard-interactive requires a direct connection.')
      if (!interactiveAuth) {
        const rules = config.keyboardInteractive
        const rule = rules && Object.hasOwn(rules, record.alias) ? rules[record.alias] : undefined
        if (!rule || rule.host !== record.host || rule.username !== record.username || rule.port !== record.port
          || typeof rule.executable !== 'string' || !/^[a-z]:[\\/][^":\x00-\x1f]+\.exe$/i.test(rule.executable)) {
          throw new Error('Configure a trusted keyboardInteractive helper for this alias, address, port and user, or use manual terminal login.')
        }
        record = { ...record, [promptHelper]: rule.executable }
      }
    }
    const { value: secret, note: secretNote } = interactiveAuth || externalAuth.includes(record.auth?.type) ? {} : await resolveSecret(record)
    if (outputDirReady === undefined) outputDirReady = mkdir(outputDir, { recursive: true }).catch(() => undefined)
    await outputDirReady
    if (record.jump) {
      const hops = []
      let target = record
      for (const hop of jumpChain(record, new Map((await vault.list()).map((h) => [h.alias, h])))) {
        allow(hop, 'jump', model && 'agent')
        if (hop.auth?.type === 'keyboard-interactive') throw new Error('Keyboard-interactive cannot be a jump host.')
        const { value, note } = externalAuth.includes(hop.auth?.type) ? {} : await resolveSecret(hop)
        if (note) extraNotes = [...(extraNotes ?? []), note]
        const destination = `${target.host.includes(':') ? `[${target.host}]` : target.host}:${target.port}`
        hops.push({
          record: {
            ...hostOptions(hop), alias: hop.alias, host: hop.host, username: hop.username,
            bindAddress: hop.bindAddress, auth: { type: hop.auth?.type, privateKeyPath: hop.auth?.privateKeyPath, certificatePath: hop.auth?.certificatePath },
          },
          secret: value, destination,
        })
        target = hop
      }
      record = { ...record, [jumpRoute]: { hops, askpassPath: askpass, knownHostsPath, sshConfigFile, sshExecutable, connectTimeoutSec } }
    }
    const safeAlias = String(record.alias).replace(/[^\w.-]/g, '_')
    return {
      record,
      manualAuth: externalAuth.includes(record.auth?.type) || !!record[jumpRoute]?.hops.some((hop) => externalAuth.includes(hop.record.auth?.type)),
      secret,
      askpassPath: askpass,
      knownHostsPath,
      connectTimeoutSec,
      timeoutMs: timeoutMs === 0 ? 0 : Math.min(timeoutMs, MAX_TIMEOUT_MS),
      maxOutputBytes,
      bindAddress: bindAddress ?? record.bindAddress,
      sshConfigFile,
      sshExecutable,
      scpExecutable,
      outputBase: join(outputDir, `${safeAlias}-${Date.now().toString(36)}-${crypto.randomUUID()}`),
      extraNotes: [
        ...(secretNote !== undefined ? [secretNote] : []),
        ...(Array.isArray(extraNotes) ? extraNotes : []),
      ],
    }
  }

  /**
   * 决定一次调用该用哪种 sudo 形态。
   *
   * 三种形态对应三种真实的远端状态，不是可以互换的风格：
   * - `wrap`：`sudo -n` 本来就通（root 或 NOPASSWD），包一层就够；
   * - `script`：需要口令，于是把命令写成临时文件再以 root 执行——引号、heredoc、
   *   管道、后台、多行流程都在那一个 root 脚本里，不会在提权边界上变形；
   * - `prime`：只预热一次 sudo 缓存，命令里照旧自己写 sudo（历史行为，保留兼容）。
   *
   * 口令永远来自保险库，不接受把口令当参数传进来。
   *
   * @param args - 工具参数。
   * @param record - 主机记录。
   * @returns sudo 形态与口令。
   */
  const resolveSudoPlan = async (args, record) => {
    const requested = args.sudo
    if (requested !== true && typeof requested !== 'string') return { mode: 'none' }
    // sudo 是否可行取决于**本次实际使用的** shell：同一台 Windows 主机可能声明了
    // `powershell,cmd`，两个都不是 POSIX，都必须拒绝。
    const effectiveShell = pickShell(record.shell, args.shell)
    if (shellKind(effectiveShell) !== 'posix') {
      throw new Error(t('sudo.nonPosix', { alias: record.alias, shell: effectiveShell }))
    }
    const explicit = typeof requested === 'string' ? requested : args.sudo_mode
    if (explicit !== undefined && !['auto', 'wrap', 'script', 'prime'].includes(explicit)) {
      throw new Error(t('err.sudoStringMode'))
    }
    const { value: password } = await resolveSudoPassword(record)
    let mode = explicit ?? 'auto'
    if (mode === 'auto') {
      // 优先用上次探测的结论；没有探测就按「有没有可用口令」判断——有口令走脚本模式
      // 最稳，没有口令只能赌 NOPASSWD。
      const probed = record.probe?.sudo
      if (probed === 'nopasswd') mode = 'wrap'
      else if (password !== undefined && password.length > 0) mode = 'script'
      else mode = 'wrap'
    }
    if ((mode === 'script' || mode === 'prime') && (typeof password !== 'string' || password.length === 0)) {
      throw new Error(t('sudo.needPassword', { alias: record.alias }))
    }
    return { mode, password }
  }

  /** 把调用方给的超时收敛到合法范围。 */
  const normalizeTimeout = (value) => {
    if (!Number.isFinite(value) || value <= 0) return defaultTimeoutMs
    return Math.min(value, MAX_TIMEOUT_MS)
  }

  // —— 同一主机上的连接串行化 ——
  //
  // 每次调用都新建 SSH 连接。短时间并发一批（尤其 scp）会触发 sshd 的连接数限制；更糟的是
  // 反复的失败登录会累积失败计数，把账户推向锁定——Windows 上账号一旦被锁，连密钥登录都会
  // 一起失效，整条管理通道断掉。
  //
  // 这里按别名排队，让同一台主机同一时刻只有一个连接在跑。后台任务不进这条队列，否则一个
  // 长任务会把该主机上所有后续调用堵死。
  /** alias -> 队尾 Promise */
  const hostQueues = new Map()
  const identities = createIdentityManager(knownHostsPath)
  if (config.vmControl !== false && vmControlConfig.enabled !== false) {
    vmLinks = createVmLinks({
      vault, identities, lock: withHostLock,
      getTargets: () => ctx.get('vmControlSsh'),
      terminal: config.localTerminal === true ? async (host, signal) => {
        allow(host, 'terminal')
        const interactiveAuth = externalAuth.includes(host.auth?.type)
        const connection = await connectionFor({ ...host, hostKeyPolicy: 'strict' }, 0, undefined, undefined, interactiveAuth)
        // Reuse the reviewed record. Never re-resolve a possibly reused alias
        // as the target. Ignore local SSH config redirects for this session.
        if (vault.locked || JSON.stringify(await requireHost(host.alias)) !== JSON.stringify(host)) throw new Error('Host changed.')
        signal.throwIfAborted()
        return openTerminal({ ...connection, sshConfigFile: 'none', interactiveAuth })
      } : undefined,
    })
  }
  const identity = async (args, signal) => withHostLock(args.alias, async () => {
    const record = await requireHost(args.alias)
    return identities(record, args, signal)
  }, signal)

  // Key maintenance is exposed only in authenticated settings. Never accept
  // private key paths or arbitrary public keys from the browser for these actions.
  const manageKey = async ({ action, alias, type, passphrase, fingerprint, oldFingerprint, confirm }) => withHostLock(alias, async () => {
    const host = await requireHost(alias)
    const keys = managedKeys(vaultDir, host)
    const pending = host.pendingRotation
    if (action === 'list') return keys.map((key) => pending?.fingerprint === key.fingerprint
      ? { ...key, pendingOldFingerprint: pending.oldFingerprint } : key)
    const retry = action === 'rotate' && !!pending && pending.fingerprint === fingerprint && pending.oldFingerprint === oldFingerprint
    if (action === 'dismiss' && pending && confirm === true
      && pending.fingerprint === fingerprint && pending.oldFingerprint === oldFingerprint) {
      if (!await vault.patch(alias, { pendingRotation: undefined }, host)) throw new Error('Host removed.')
      return { dismissed: true }
    }
    if (pending && !retry) throw new Error('Finish or dismiss the pending key cleanup first.')
    if (action === 'generate') {
      const key = await generateKey(vaultDir, type, passphrase, await prepare(), hardenFilePermissions)
      const entry = { name: basename(key.privateKeyPath), publicKey: key.publicKey }
      const saved = await vault.patch(alias, { managedKeys: [...(host.managedKeys ?? []), entry] }, host)
      if (!saved) throw new Error('Host was removed while generating the key.')
      return key
    }
    const key = keys.find((item) => item.fingerprint === fingerprint)
    const old = action === 'rotate' ? keys.find((item) => item.fingerprint === oldFingerprint) : key
    if (!['deploy', 'rotate', 'revoke'].includes(action) || confirm !== true || !key || !old || (action === 'rotate' && old === key)) {
      throw new Error('Select distinct managed keys for rotation and confirm the fingerprints.')
    }
    if (shellKind(pickShell(host.shell)) !== 'posix') throw new Error('Key management requires a POSIX shell.')
    const usingOld = host.auth?.type === 'key' && resolve(host.auth.privateKeyPath).toLowerCase() === resolve(old.privateKeyPath).toLowerCase()
    if (action === 'revoke' && host.auth?.type !== 'password') throw new Error('Switch to a working password login before revoking a key, or use rotation.')
    const usingNew = host.auth?.type === 'key' && resolve(host.auth.privateKeyPath).toLowerCase() === resolve(key.privateKeyPath).toLowerCase()
    // Versions without a pending marker may have already committed the switch.
    const cleanupOnly = retry || (action === 'rotate' && usingNew)
    if (action === 'rotate' && host.auth?.type !== 'password' && (!(cleanupOnly ? usingNew : usingOld) || host.auth.certificatePath)) {
      throw new Error('Rotate the active private key without a certificate, or switch to password login first.')
    }
    allow(host, 'command', 'write')
    const connection = await connectionFor(host, 30000)
    const remove = async (login) => {
      const result = await runRemote({ ...login, command: revokeScript(old.publicKey, action === 'rotate' ? key.publicKey : undefined, cleanupOnly) })
      if (result.exitCode !== 0) throw new Error('Could not confirm old key removal. Check the exact authorized_keys entry. Local key files are retained.')
    }
    if (action === 'revoke') {
      await remove(connection)
      return { revoked: true }
    }
    await checkManagedKey(key, passphrase, connection.askpassPath)
    if (!cleanupOnly) {
      const deployed = await runRemote({ ...connection, command: deployScript(key.publicKey) })
      if (deployed.exitCode !== 0) throw new Error('Could not install the public key. Check remote file permissions.')
    }
    const auth = { type: 'key', privateKeyPath: key.privateKeyPath }
    const replacement = { ...connection, secret: passphrase, sshConfigFile: 'none',
      record: { ...connection.record, hostKeyPolicy: 'strict', auth: { ...auth, verifyOnly: true } } }
    const verified = await runRemote({ ...replacement, command: 'true' })
    if (verified.exitCode !== 0) throw new Error(cleanupOnly
      ? 'Replacement login failed. No keys were removed.'
      : 'New key written, but login failed. Previous access was retained.')
    if (action === 'rotate') {
      // Commit the switch and cleanup intent together. A restart never loses
      // the old fingerprint and cleanup never runs without fresh verification.
      const committed = retry ? host : await vault.patch(alias, {
        ...(usingOld || usingNew ? { auth: { ...auth, passphrase } } : {}),
        pendingRotation: { fingerprint, oldFingerprint },
      }, host)
      if (!committed) throw new Error('Host removed. Old key retained.')
      try {
        if (vault.locked || JSON.stringify(await requireHost(alias)) !== JSON.stringify(committed)) throw new Error('Host changed.')
        await remove(replacement)
        if (!await vault.patch(alias, { pendingRotation: undefined }, committed)) throw new Error('Host removed.')
      } catch (error) {
        throw new Error(`Replacement verified. Cleanup pending. Reopen the key panel to retry. ${error.message}`)
      }
    }
    return { verified: true, rotated: action === 'rotate', switched: (usingOld || usingNew) && action === 'rotate' }
  })

  /**
   * 在同一主机的串行队列里执行任务。
   * @param alias - 主机别名。
   * @param task - 要执行的任务。
   * @returns 任务结果。
   */
  function withHostLock(alias, task, signal) {
    const previous = hostQueues.get(alias) ?? Promise.resolve()
    // 前一个任务的成败不影响后一个入队，队列只负责排序。
    const { result, tail } = enqueueLocked(previous, task, signal)
    hostQueues.set(alias, tail)
    tail.then(() => { if (hostQueues.get(alias) === tail) hostQueues.delete(alias) })
    return result
  }

  /**
   * 前台执行一次命令，并在调用被取消时仍然交回已收到的输出。
   * @param spec - 连接与命令参数。
   * @param signal - 工具调用的取消信号。
   * @returns 面向模型的文本。
   */
  const runForeground = async (spec, exec, detachId) => {
    const { signal } = exec
    const result = await withHostLock(spec.record.alias, () => audit.track('ssh_run', spec.record.alias, 'run', exec.agent?.id,
      () => runRemote({ ...spec, signal, onData: exec.preview })), signal)
    if (result.timedOut || result.aborted || result.signal || result.exitCode === 255 || result.exitCode < 0) {
      result.recovery = detachId ? t('ssh.checkDetached', { id: detachId }) : t('ssh.checkBeforeRetry')
    }
    if (result.aborted) {
      const error = new Error(t('msg.cancelledWithOutput', { output: renderRun(result) }))
      error.name = 'AbortError'
      throw error
    }
    return { ok: result.exitCode === 0 && !result.timedOut, text: renderRun(result) }
  }

  const lastCheck = record => {
    const test = observations.get(record.alias)
    if (!test || test.revision !== vmRevision(record)) return ''
    const os = test.ok && cachedRemoteOs(record)?.prettyName
    return `  [SSH ${test.ok ? 'verified' : test.reason ?? 'unverified'} ${new Date(test.at).toISOString()}${os ? ' · ' + os : ''}]`
  }

  ctx.effect(() => ctx.tools.register(registerTool({
    name: 'ssh_hosts',
    description: 'Manage the encrypted SSH vault that stores host address, port, account, and password. '
      + 'Actions: list, show, add, update, remove, known, scan, trust, forget, audit. Passwords are never returned; addresses and accounts are '
      + 'masked unless reveal is true. Work with host aliases everywhere else — the vault is what makes them resolvable.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'show', 'add', 'update', 'remove', 'audit', 'known', 'scan', 'trust', 'forget'],
          description: 'audit shows up to 50 recent operations (optional alias filter); list returns every saved host; show details one host; add creates one; update changes fields of an existing one; remove deletes it.',
        },
        fingerprint: { type: 'string', description: 'Exact out-of-band verified SHA256 fingerprint for trust or forget. known lists stored keys, scan compares untrusted live keys.' },
        confirm: { type: 'boolean', description: 'Only for explicitly confirmed trust or forget.' },
        authType: { type: 'string', enum: ['agent', 'password', 'key'], description: 'agent clears saved login credentials and uses OpenSSH public key authentication.' },
        jump: { type: 'string', description: 'Vault alias of the next jump host. Empty string for direct connections.' },
        hostKeyPolicy: { type: 'string', enum: ['strict', 'accept-new'], description: 'strict requires a previously trusted host key.' },
        connectTimeoutSec: { type: 'integer', minimum: 1, maximum: 600 },
        serverAliveInterval: { type: 'integer', minimum: 0, maximum: 3600 },
        serverAliveCountMax: { type: 'integer', minimum: 1, maximum: 100 },
        compression: { type: 'boolean' },
        tag: { type: 'string', description: 'Exact tag filter for list.' },
        query: { type: 'string', description: 'Search alias, description and tags on list.' },
        alias: {
          type: 'string',
          description: 'Short name other SSH tools use to address this host. Required for show, add, update, and remove.',
        },
        host: {
          type: 'string',
          description: 'Address the SSH client connects to, such as 192.0.2.10 or a hostname. Required by add.',
        },
        port: {
          type: 'integer',
          description: 'SSH port. Defaults to 22 when omitted on add.',
        },
        username: {
          type: 'string',
          description: 'Account used to sign in. Required by add.',
        },
        password: {
          type: 'string',
          description: 'Password to store. Prefer credentialRef when the user has not already written the password in this '
            + 'conversation: a password passed here is recorded in the session log before it is encrypted. Omit for key or agent authentication.',
        },
        certificatePath: { type: 'string', description: 'Optional absolute local path to an OpenSSH user certificate (.pub) for key authentication. Empty clears it.' },
        privateKeyPath: {
          type: 'string',
          description: 'Absolute path to a private key file on this machine. Use instead of password for key authentication. '
            + 'A .pub file or a PuTTY .ppk is rejected at save time.',
        },
        passphrase: {
          type: 'string',
          description: 'Passphrase protecting privateKeyPath, when that key is encrypted.',
        },
        credentialRef: {
          type: 'string',
          description: 'Name of a credential already configured in the Harness credential store; the password is then read from '
            + 'there at connect time and never enters the conversation. Takes precedence over password.',
        },
        sudoPassword: {
          type: 'string',
          description: 'Password used to prime sudo when a command runs with sudo=true. Set it only when the sudo password '
            + 'differs from the login password. Stored encrypted and never returned.',
        },
        shell: {
          type: 'string',
          description: 'Remote shell(s) used to run commands: bash by default, /bin/sh for Linux hosts without bash, '
            + 'cmd or powershell for Windows targets. Declare several comma-separated (e.g. "powershell,cmd") to let one host '
            + 'answer on more than one terminal; calls then pick one with their own shell parameter, defaulting to the first.',
        },
        bindAddress: {
          type: 'string',
          description: 'Local address to connect from, for a host with several routes or for out-of-band management. '
            + 'Applies to every later command and transfer on this host unless a call overrides it.',
        },
        description: {
          type: 'string',
          description: 'Short human-readable note about this host, shown in list output.',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Free-form labels used to group hosts.',
        },
        reveal: {
          type: 'boolean',
          description: 'On list and show, return the full address and account instead of a mask. Passwords are never returned either way.',
        },
      },
      required: ['action'],
    },
    execute: async (args, exec) => {
      const action = typeof args.action === 'string' ? args.action : 'list'
      if (['known', 'scan', 'trust', 'forget'].includes(action)) {
        allow(await requireHost(args.alias), ['trust', 'forget'].includes(action) ? 'manage' : 'agent')
        return JSON.stringify(await identity(args, exec?.signal), null, 2)
      }
      const reveal = args.reveal === true || (args.reveal === undefined && revealByDefault)
      if (action === 'audit') {
        if (vault.locked) throw new Error(t('vault.masterPasswordMissing'))
        return audit.recent(args.alias)
      }
      if (action === 'list') {
        const hosts = selectHosts((await vault.list()).filter(h => !h.access?.denied.includes('agent')), args)
        if (hosts.length === 0) {
          if (args.tag !== undefined || args.query) return 'No matching SSH hosts.'
          return `SSH vault is empty (${vaultDir}). Add a host with ssh_hosts action=add.`
        }
        return [
          `Saved SSH hosts (${hosts.length}) — credentials stay encrypted; key protection: ${await vaultKeyMode(vault)}`,
          ...hosts.map((record) => describeHost(record, reveal) + lastCheck(record)),
        ].join('\n')
      }
      if (action === 'show') {
        const record = await requireHost(args.alias)
        allow(record, 'agent')
        const lines = [
          `alias: ${record.alias}${lastCheck(record)}`,
          `address: ${reveal ? `${record.host}:${record.port}` : `${maskHost(record.host)}:${record.port}`}`,
          `account: ${reveal ? record.username : maskUser(record.username)}`,
          ...Object.entries(hostOptions(record)).filter(([k]) => k !== 'port').map(([k, v]) => `${k}: ${v}`),
          `auth: ${record.auth?.type ?? 'agent'}`,
          ...(record.auth?.type === 'key' ? [`privateKey: ${record.auth.privateKeyPath}`, ...(record.auth.certificatePath ? [`certificate: ${record.auth.certificatePath}`] : []), `keyPassphrase: ${record.auth.passphrase ? 'set' : 'none'}`] : []),
          ...(record.auth?.type === 'password' ? [`password: ${record.auth.password ? 'set (stored encrypted)' : 'missing'}`] : []),
          ...(record.credentialRef ? [`credentialRef: ${record.credentialRef}`] : []),
          ...(record.sudoPassword ? ['sudoPassword: set (stored encrypted)'] : []),
          `shell: ${record.shell ?? 'bash'}`,
          ...(record.bindAddress ? [`bindAddress: ${record.bindAddress}`] : []),
          ...(record.description ? [`description: ${record.description}`] : []),
          ...(Array.isArray(record.tags) && record.tags.length > 0 ? [`tags: ${record.tags.join(', ')}`] : []),
          ...(record.probe !== undefined
            ? [`probe: ${record.probe.at ?? '(unknown)'} — sudo ${record.probe.sudo ?? 'unknown'}, `
              + `forwarding ${record.probe.forwarding?.allowTcpForwarding ?? 'unknown'}, `
              + `tools ${Array.isArray(record.probe.tools) && record.probe.tools.length > 0 ? record.probe.tools.join(' ') : 'none'}`]
            : []),
          `updatedAt: ${record.updatedAt ?? '(unknown)'}`,
        ]
        return lines.join('\n')
      }
      if (action === 'remove') {
        const current = await vault.get(args.alias)
        allow(current, 'manage')
        const removed = current && await vault.remove(args.alias, current)
        return removed
          ? `Removed ${args.alias} from the SSH vault. The known_hosts entry stays; delete it only if the host was rebuilt.`
          : `No host named ${args.alias} exists in the vault.`
      }
      if (action === 'add' || action === 'update') {
        if (typeof args.alias !== 'string' || args.alias.trim().length === 0) {
          throw new Error('alias is required for add and update.')
        }
        const existing = await vault.get(args.alias)
        allow(existing, 'manage')
        if (action === 'add' && existing !== undefined) {
          throw new Error(`Host ${args.alias} already exists. Use action=update to change it, or pick another alias.`)
        }
        if (action === 'update' && existing === undefined) {
          throw new Error(`Host ${args.alias} does not exist. Use action=add to create it.`)
        }
        const base = existing ?? {
          alias: args.alias,
          host: undefined,
          port: 22,
          username: undefined,
          auth: { type: 'agent' },
          shell: 'bash',
        }
        const next = {
          ...base,
          ...hostOptions(args),
          alias: args.alias,
          host: args.host ?? base.host,
          port: Number.isFinite(args.port) ? args.port : base.port,
          username: args.username ?? base.username,
          shell: args.shell ?? base.shell,
          ...(args.description !== undefined ? { description: args.description } : {}),
          ...(args.tags !== undefined ? { tags: args.tags } : {}),
          ...(args.bindAddress !== undefined ? { bindAddress: args.bindAddress } : {}),
        }
        changeAuth(next, args)
        if (existing?.vmLink && ['host', 'port', 'jump'].some(
          k => (next[k] ?? '') !== (existing[k] ?? ''))) throw new Error(t('compat.error.linked'))
        if (externalAuth.includes(existing?.auth?.type) && ['host', 'port', 'username', 'jump', 'hostKeyPolicy'].some(
          (field) => (next[field] ?? '') !== (existing[field] ?? ''))) {
          throw new Error('Change this authentication endpoint in host settings.')
        }
        if (args.sudoPassword != null) next.sudoPassword = args.sudoPassword
        if (args.privateKeyPath != null) {
          const problem = await inspectPrivateKey(args.privateKeyPath)
          if (problem !== undefined) throw new Error(problem)
        }
        if (typeof next.host !== 'string' || next.host.length === 0) {
          throw new Error('host is required when creating a host.')
        }
        if (typeof next.username !== 'string' || next.username.length === 0) {
          throw new Error('username is required when creating a host.')
        }
        const saved = await vault.put(next, { expected: existing })
        return [
          `${action === 'add' ? 'Added' : 'Updated'} ${saved.alias} in the encrypted vault (key protection: ${await vaultKeyMode(vault)}).`,
          describeHost(saved, reveal),
          saved.auth?.type === 'password' && saved.auth.password === undefined && saved.credentialRef === undefined
            ? 'Warning: no password and no credentialRef is stored, so authentication will fall back to ssh-agent or a key.'
            : '',
        ].filter((line) => line.length > 0).join('\n')
      }
      throw new Error(`Unknown action ${action}.`)
    },
  })))

  const batchFields = {
    hosts: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 64, description: 'Run on these saved aliases, once per host.' },
    tag: { type: 'string', description: 'Run on all saved hosts with this exact tag (max 64).' },
    concurrency: { type: 'integer', minimum: 1, maximum: 8, description: 'Parallel hosts for a batch, default 4.' },
  }
  const runSelected = async (args, exec, single, planBatch) => {
    if ([args.host, args.hosts, args.tag].filter((item) => item !== undefined).length !== 1) {
      throw new Error('Choose exactly one of host, hosts or tag.')
    }
    if (args.host !== undefined) {
      const result = await single(args, exec)
      return result.text
    }
    if (args.run_in_background || args.detach || args.detach_status !== undefined) throw new Error('Batch runs must stay in the foreground without detached jobs.')
    if (args.tag !== undefined && (typeof args.tag !== 'string' || !args.tag.trim())) throw new Error('An empty tag cannot select hosts.')
    const aliases = args.tag !== undefined ? selectHosts(await vault.list(), { tag: args.tag }).map((h) => h.alias) : args.hosts
    const plan = planBatch?.(aliases)
    return runBatch(aliases, args.concurrency, exec.signal, (host) => single({ ...args, host, ...plan?.get(host) }, {
      ...exec, preview: (text) => exec.preview?.(`[${host}] ${text}`),
    }))
  }

  const runTool = {
    name: 'ssh_run',
    terminal: true,
    presentCall: (args) => terminalCall(args.command ?? args.script ?? args.command_array?.join(' ') ??
      (args.detach_status ? `detach_status ${args.detach_status}` : 'wait_for'), args.host ?? args.hosts?.join(', ') ?? args.tag),
    presentResult: (_args, result) => terminalResult(result),
    description: 'Choose exactly one of host, hosts or tag. Run a shell command on each selected SSH host and return its stdout and stderr. '
      + 'The command runs through the remote shell named in the host record (bash by default, cmd or powershell for '
      + 'Windows targets). The connection address, account, and password come from the encrypted vault, so refer to the '
      + 'host by alias only. A non-zero remote exit is reported as an [exit code: N] marker rather than an error. '
      + 'On POSIX targets the script is fed over stdin to a fixed `eval "$(cat)"` runner, so the command text '
      + 'never appears in the remote argv (pkill -f / ps | grep cannot match the shell). '
      + 'When the call times out or is cancelled, the result starts with an INCOMPLETE OUTPUT notice: the output may be missing '
      + 'later parts and the remote command may still be running. Check logs, processes and containers before retrying. '
      + 'For long installs, docker pull/load or E2E tests use run_in_background, or on Linux use detach with a stable detach_id and poll detach_status. '
      + 'For complex POSIX commands pass script directly without nested sh -c wrappers.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        host: {
          type: 'string',
          description: 'Alias of a host saved in the SSH vault.',
        },
        ...batchFields,
        command: {
          type: 'string',
          description: 'Shell command to run on the remote host, written for that host\'s shell. Omit when command_array is given.',
        },
        script: {
          type: 'string',
          description: 'POSIX script body, executed as a private temporary file with the selected shell. Pass multiline text directly. Capture rc=$? immediately and exit "$rc" after logging. Replaces command.',
        },
        command_array: {
          type: 'array',
          items: { type: 'string' },
          description: 'Program and arguments as separate strings, e.g. ["find", ".", "-name", "*.log"]. Every element is quoted '
            + 'individually, so the remote shell performs no word splitting, globbing or variable expansion on any of them — use this '
            + 'when a command contains quotes, brackets, dollar signs or globs that would otherwise be rewritten by the extra shell layer. '
            + 'Mutually exclusive with command.',
        },
        workdir: {
          type: 'string',
          description: 'Remote directory to run the command in (POSIX and PowerShell targets). Defaults to the unique linked workspace folder, if present. Implemented as a leading cd or '
            + 'Set-Location inside the same script, with sudo applied around it when sudo is used, so root-only directories work too. '
            + 'A failed cd aborts the command with a clear error instead of silently running in the login directory. '
            + 'Relative paths resolve against the login home. cmd targets reject workdir: Windows sshd wraps the command in another '
            + 'cmd.exe /c "..." layer, so write `cd /D <dir> && <command>` into the command yourself there.',
        },
        run_in_background: {
          type: 'boolean',
          description: 'Run the command as a background job and return its job id immediately; read output with job_output '
            + 'and stop it with job_kill. Use this for anything that may outlive one call — firewall changes, installs, '
            + 'long scans — so an interrupted call cannot lose the result. No timeout applies.',
        },
        sudo: {
          description: 'Raise the command to root. true selects the best form automatically; a string picks it explicitly: '
            + '"wrap" prepends `sudo -n` to the fixed eval runner and runs the stdin script as root (needs passwordless sudo or root), "script" writes the command '
            + 'to a temporary script and runs it with sudo, which is the safe choice for heredocs, pipelines, background jobs and '
            + 'multi-line root flows, and "prime" only pre-warms the sudo cache while the command still writes its own sudo. '
            + 'The password always comes from the vault (stored sudoPassword, falling back to the login password) and never enters '
            + 'the conversation, the command text, either command line, or the remote process list. POSIX shells only. '
            + 'When elevated this way, do NOT write sudo inside the command itself — it would become sudo sudo.',
          oneOf: [
            { type: 'boolean' },
            { type: 'string', enum: ['auto', 'wrap', 'script', 'prime'] },
          ],
        },
        sudo_mode: {
          type: 'string',
          enum: ['auto', 'wrap', 'script', 'prime'],
          description: 'Force a sudo form when sudo is true. auto resolves from the host\'s last probe (nopasswd → wrap, '
            + 'otherwise script when a vault password exists).',
        },
        bindAddress: {
          type: 'string',
          description: 'Local address to connect from for this call, overriding the host record. Use it when a rule change '
            + 'may cut the default management path.',
        },
        shell: {
          type: 'string',
          description: 'Which remote shell to use when the host record declares several, comma-separated (e.g. "powershell,cmd"). '
            + 'Defaults to the first declared one. Must match one of them, because cmd and PowerShell accept completely different commands.',
        },
        login_shell: {
          type: 'boolean',
          description: 'Run the script through a login shell (bash -l -c with the fixed eval runner) instead of a plain non-login one '
            + '(bash --norc). Login shells read /etc/profile and your profile files, which is what you want when the PATH you need is '
            + 'defined there; plain shells are the default because profile scripts can emit their own noise into stderr and turn a clean '
            + 'command into a confusing one.',
        },
        timeoutMs: {
          type: 'number',
          description: `Timeout in milliseconds before the connection is interrupted. Defaults to ${defaultTimeoutMs}.`,
        },
        wait_for: {
          type: 'object',
          additionalProperties: false,
          required: ['path'],
          description: 'Wait for a remote condition instead of returning immediately: one call waits until the path exists, or until '
            + 'its content matches regex, then reports the matched line. Replaces `sleep` + read-the-log polling. Combine with '
            + 'run_in_background so the wait itself costs no foreground call. Use wait_for by itself without a command.',
          properties: {
            path: {
              type: 'string',
              description: 'Remote path to wait for.',
            },
            regex: {
              type: 'string',
              description: 'Extended regular expression the file content must match. Omit to wait only for the file to exist.',
            },
            timeoutMs: {
              type: 'number',
              description: 'How long to keep waiting, in milliseconds. Defaults to 600000.',
            },
            intervalMs: {
              type: 'number',
              description: 'Polling interval in milliseconds. Defaults to 3000.',
            },
          },
        },
        detach: {
          type: 'boolean',
          description: 'Linux with nohup and setsid. Launch command or script independently of SSH. Returns ID, PID, log and exit file under /tmp. Do not add &. Use detach_status to check completion.',
        },
        detach_id: {
          type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$',
          description: 'With detach=true, choose a unique stable ID before launch so a lost response can be recovered. An existing ID blocks another launch while its job directory exists. Defaults to a UUID.',
        },
        detach_status: {
          type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$',
          description: 'Check the ID on the same host with the same sudo privileges, without starting anything. Returns state, final exit_code if known and the last 40 lines (up to 16 KiB). Omit command, script and detach.',
        },
      },
    },
    execute: async (args, exec) => {
      return runSelected(args, exec, runOne)
    },
  }

  const runOne = async (args, exec) => {
    const wantsWait = args.wait_for !== undefined && args.wait_for !== null
    const commandArray = Array.isArray(args.command_array) && args.command_array.length > 0 ? args.command_array : undefined
    const commandText = args.script ?? args.command
    const checking = args.detach_status !== undefined
    if ([args.command, args.script, args.command_array, args.wait_for, args.detach_status].filter(v => v !== undefined).length !== 1
      || (!checking && !wantsWait && !commandArray && (typeof commandText !== 'string' || !commandText.trim()))) {
      throw new Error('Pass exactly one non-empty command, script, command_array, wait_for or detach_status.')
    }
    if (args.detach_id !== undefined && args.detach !== true) throw new Error('detach_id requires detach=true.')
    if ((args.detach && (checking || wantsWait || commandArray)) || ((checking || args.detach) && args.run_in_background)) {
      throw new Error('Use detach only with command or script. Run detach and detach_status separately from run_in_background.')
    }
    const record = await requireHost(args.host)
    allow(record, 'agent', 'command', (args.sudo === true || typeof args.sudo === 'string') && 'sudo')
    const notes = []
    const shell = pickShell(record.shell, args.shell)
    const kind = shellKind(shell)
    if (kind !== 'posix' && (checking || args.detach || args.script !== undefined || wantsWait)) {
      throw new Error('script, detach, detach_status and wait_for require a POSIX shell.')
    }
    const workdir = checking ? undefined : typeof args.workdir === 'string' && args.workdir.trim().length > 0 ? args.workdir.trim()
      : kind === 'cmd' ? undefined : workspaces.defaultPath(exec.agent?.session, 'host', record.alias)
        ?.replace(/^\/([A-Za-z]:\/)/, kind === 'powershell' ? '$1' : '$&')

    // 手写 `sudo -S`：提醒一次，口令其实不必进命令文本。
    if (args.sudo !== true && typeof commandText === 'string' && /sudo\s+-S/.test(commandText)) {
      notes.push(t('note.sudoInline'))
    }

    // 会改账户或锁定策略的命令：先把风险说清楚，再执行。
    if (typeof commandText === 'string'
      && /net\s+accounts|account\s*lockout|lockout\s*threshold|net\s+user\s+\S+\s+\/active:no|usermod\s+-L|passwd\s+-l|faillock/i.test(commandText)) {
      notes.push(t('note.accountLockRisk'))
    }

    const sudoPlan = await resolveSudoPlan(args, record)

    // 等待条件与远端脱离都只是「换一段远端脚本」，其余流程完全一致。
    let command = commandText
    let detachId
    let callTimeoutMs = normalizeTimeout(args.timeoutMs)
    if (wantsWait) {
      const waitTimeoutMs = Number.isFinite(args.wait_for.timeoutMs) ? args.wait_for.timeoutMs : 600000
      command = buildWaitScript({
        path: args.wait_for.path,
        regex: args.wait_for.regex,
        timeoutMs: waitTimeoutMs,
        intervalMs: args.wait_for.intervalMs,
      })
      // 别让调用自身的超时先于等待条件生效。
      callTimeoutMs = Math.min(waitTimeoutMs + 15000, MAX_TIMEOUT_MS)
    } else if (args.detach === true) {
      detachId = args.detach_id ?? crypto.randomUUID()
      command = buildDetachScript({ command: commandText, token: detachId, shell })
    } else if (checking) {
      detachId = args.detach_status
      command = buildDetachStatus(detachId)
    } else if (args.script !== undefined) {
      command = buildScriptFileRunner({ command: commandText, shell })
    }

    if (args.run_in_background === true) {
      const registry = ctx.get('jobs')
      if (registry === undefined) {
        throw new Error(t('err.jobsUnavailable'))
      }
      const connection = await connectionFor(record, 0, args.bindAddress, notes, false, true)
      let jobId
      try {
        jobId = await startBackgroundJob(registry, {
          ...connection,
          command,
          commandArray,
          sudoMode: sudoPlan.mode,
          sudoPassword: sudoPlan.password,
          loginShell: args.login_shell === true,
          workdir,
          shell: args.shell,
        }, { tasks, kind: 'command', owner: exec.agent?.id, runner: (spec) => audit.track('ssh_run', record.alias, 'background', exec.agent?.id, () => runRemote(spec)) })
      } catch (error) {
        throw new Error(t('err.backgroundRegister', {
          message: error instanceof Error ? error.message : String(error),
        }))
      }
      return { text: `started background job ${jobId}\n`
        + `The command keeps running on ${record.alias}. Read newer output with job_output and stop it with job_kill.` }
    }
    const connection = await connectionFor(record, callTimeoutMs, args.bindAddress, notes, false, true)
    return runForeground({
      ...connection,
      command,
      commandArray,
      sudoMode: sudoPlan.mode,
      sudoPassword: sudoPlan.password,
      loginShell: args.login_shell === true,
      workdir,
      shell: args.shell,
    }, exec, detachId)
  }
  ctx.effect(() => ctx.tools.register(registerTool(runTool)))

  const sync = createSync(config, vault)
  const transferOne = async (args, exec) => {
    const record = await requireHost(args.host)
    validateSync(args)
    const rsync = args.method === 'rsync'
    validateTransfer(rsync ? { retries: args.retries, limit_kbps: args.limit_kbps } : args)
    const wantsSudo = args.sudo === true
    allow(record, 'agent', 'read', args.direction !== 'download' && !(rsync && args.dry_run === true) && 'write',
      wantsSudo && 'sudo', (rsync || wantsSudo || args.upload_progress) && 'command')
    // flatten 只对目录传输有意义；显式传了却没用 recursive 时直接报错，
    // 免得调用方以为已经合并、实际只传了一个文件。
    if (args.flatten !== undefined && args.recursive !== true) {
      throw new Error(t('xfer.flattenNeedsRecursive'))
    }
    const effectiveShell = pickShell(record.shell, args.shell)
    if (wantsSudo && shellKind(effectiveShell) !== 'posix') {
      throw new Error(t('sudo.nonPosix', { alias: record.alias, shell: effectiveShell }))
    }
    if (rsync && shellKind(effectiveShell) !== 'posix') throw new Error('rsync requires a POSIX SSH server with rsync installed.')
    const cwd = exec.agent?.session?.header?.cwd
    const local = rsync ? resolve(cwd ?? process.cwd(), args.local)
      : isAbsolute(args.local) || cwd === undefined ? args.local : resolve(cwd, args.local)
    await checkLargeTransfer(args, local)
    // 下载时自动创建本地父目录。scp 自己不会建，原先用户必须先手工 mkdir 一次，
    // 而且那时候失败信息还会把原因引向"远端路径不存在"。
    if (!rsync && args.direction === 'download') {
      await mkdir(dirname(local), { recursive: true })
    }
    const connection = await connectionFor(record, normalizeTimeout(args.timeoutMs), args.bindAddress, undefined, false, true)
    if (args.upload_progress) {
      if (args.direction !== 'upload' || args.recursive) throw new Error('upload_progress requires a single file upload.')
      if (connection.manualAuth) {
        throw new Error('Disable upload_progress for interactive authentication to avoid a second login.')
      }
    }
    const sudoResolved = wantsSudo ? await resolveSudoPassword(record) : { value: undefined }
    const spec = rsync ? {
      ...connection, local, args, owner: exec.agent?.id, syncBatch: exec.syncBatch,
      timeoutMs: exec.syncJob && args.timeoutMs === undefined ? 0 : connection.timeoutMs,
    } : {
      uploadProgress: args.upload_progress === true,
      expectedBytes: args.expected_bytes, resume: args.resume === true, retries: args.retries, limitKbps: args.limit_kbps, verify: args.verify ?? (args.resume === true),
      sftpExecutable: config.sftpExecutable ?? 'sftp',
      ...connection,
      direction: args.direction,
      local,
      remote: args.remote,
      recursive: args.recursive === true,
      flatten: args.flatten,
      sudo: wantsSudo,
      sudoPassword: sudoResolved.value,
      normalizeEol: args.normalize_eol === true,
      mode: args.mode,
      owner: args.owner,
      preserveMode: args.preserve_mode === true,
      shell: args.shell,
    }
    const operation = rsync
      ? ['rsync', args.direction, args.delete_extra ? 'mirror' : 'merge', exec.syncBatch?.phase ?? (args.dry_run ? 'preview' : 'apply')].join(':')
      : args.direction
    const runner = (options) => audit.track('ssh_transfer', record.alias, operation, exec.agent?.id,
      () => rsync ? sync(options) : transferFile(options))
    if (args.run_in_background) {
      const registry = ctx.get('jobs')
      if (!registry) throw new Error(t('err.jobsUnavailable'))
      const id = await startBackgroundJob(registry, { ...spec, command: operation }, {
        tasks, kind: rsync ? args.dry_run ? 'syncPreview' : 'syncApply' : args.direction,
        owner: exec.agent?.id, runner: rsync ? (options) => withHostLock(record.alias, () => runner(options), options.signal) : runner,
      })
      return { ok: true, text: `started background job ${id}\nRead progress with job_output and stop it with job_kill.` }
    }
    const result = await withHostLock(record.alias, () => runner({ ...spec, signal: exec.signal, onData: exec.preview }), exec.signal)
    if (result.aborted) {
      throw new Error(t('err.transferCancelled', { stderr: result.stderr?.trim() ?? '' }))
    }
    if (rsync) {
      const action = args.dry_run ? 'preview' : args.delete_extra ? 'mirror' : 'sync'
      const ok = result.exitCode === 0 && !result.timedOut
      const head = `rsync ${args.direction} ${action} ${ok ? 'completed' : 'failed'} on ${record.alias}`
      const text = terminalText(result, [head, result.stdout.trim(), result.stderr.trim()].filter(Boolean), result.notes)
      return { ok, text }
    }
    const verb = args.direction === 'upload' ? 'Uploaded to' : 'Downloaded from'
    const partial = result.partialSuccess === true
    const route = args.direction === 'upload' ? `${local} -> ${args.remote}` : `${args.remote} -> ${local}`
    const head = partial
      ? t('xfer.uploadPartialHead', { alias: record.alias, local, remote: args.remote })
      : result.exitCode === 0
        ? `${verb} ${record.alias}: ${route}`
        : `Transfer to ${record.alias} failed`
    const detail = result.stderr?.trim() || result.failureDetail
    const notes = Array.isArray(result.notes) ? result.notes : []
    const categoryKey = typeof result.category === 'string' ? CATEGORY_MESSAGE[result.category] : undefined
    // 传输超时同样不是「完成但失败」：文件可能只传了一半，必须让调用方看到这条置顶提示。
    const incomplete = result.timedOut === true ? t('err.incompleteTimeout') : undefined
    const advice = notes.filter((note) => note !== detail)
    if (categoryKey !== undefined) advice.unshift(t(categoryKey))
    const text = terminalText(result, [incomplete, head, detail].filter(Boolean), advice)
    // 复制成功但属性收尾失败属于部分成功：不能报告为完全成功。
    return { ok: result.exitCode === 0 && !result.timedOut && !partial, ...(partial ? { partialSuccess: true, partial: true } : {}), text }
  }

  const dispatchSync = createSyncDispatcher({ vault, transferOne, jobs: () => ctx.get('jobs'), maxOutputBytes, tasks })
  ctx.effect(() => ctx.tools.register(registerTool({
    name: 'ssh_transfer',
    terminal: true,
    presentCall: (args) => terminalCall(
      `${args.method === 'rsync' ? 'rsync' + (args.dry_run ? ' --dry-run' : '') + (args.delete_extra ? ' --delete-after' : '') : args.resume ? 'sftp' : 'scp'} ${args.direction === 'bidirectional' ? `${args.local} ↔ ${args.remote}` : args.direction === 'upload' ? `${args.local} → ${args.remote}` : `${args.remote} → ${args.local}`}`,
      args.host ?? args.hosts?.join(', ') ?? args.tag,
    ),
    presentResult: (_args, result) => terminalResult(result),
    description: 'Use method=rsync for block deltas. Two-way directory sync uses direction=bidirectional, recursive=true and dry_run=true. For multiple hosts give each a separate directory such as work/{host}. Resolve conflicts, preview again, then obtain approval before confirm_sync. Background preview and execution use job_output. '
      + 'Choose one of host, hosts, tag. Batch uploads send one local source to each host. Batch downloads require {host} in local, e.g. "logs/{host}/app.log". One-way batches are foreground only. '
      + 'For large images prefer a direct remote pull. Single files >=256 MiB (upload size or download expected_bytes) require explicit run_in_background or timeoutMs. Prefer background with verify=true. '
      + 'Relative local paths resolve against the session working directory. The host is addressed by vault alias, '
      + 'and the connection address, account, and password come from the encrypted vault.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...batchFields,
        host: {
          type: 'string',
          description: 'Alias of a host saved in the SSH vault.',
        },
        direction: {
          type: 'string',
          enum: ['upload', 'download', 'bidirectional'],
          description: 'upload sends local files, download fetches remote files, bidirectional reconciles two existing directories using rsync and a saved baseline.',
        },
        local: {
          type: 'string',
          description: 'Path on this machine, absolute or relative to the session working directory.',
        },
        remote: {
          type: 'string',
          description: 'Path on the remote host, using its own path form.',
        },
        recursive: {
          type: 'boolean',
          description: 'Copy directories recursively. Required for directory sync. rsync always merges the directory contents.',
        },
        ...transferOptions,
        ...syncFields,
        resume: { type: 'boolean', description: 'rsync keeps partial data for reuse on the next run. Otherwise continue a known partial single file with SFTP.' },
        upload_progress: { type: 'boolean', description: 'Estimate single-file upload progress via an extra SSH session reading the exact destination file size. Default false. Requires shell access and non-interactive login.' },
        verify: { type: 'boolean', description: 'Verify single file with SHA-256 after copy, default true for resume (POSIX sha256sum/shasum or Windows PowerShell, including cmd targets). Use exact file paths.' },
        run_in_background: { type: 'boolean', description: 'Start as a cancellable host job.' },
        flatten: {
          type: 'boolean',
          description: 'Only for recursive copies. Default true: copy the contents of the source directory into the target directory, '
            + 'merging when the target already exists (upload src/ to /root/app puts files directly in /root/app). '
            + 'Set false for the raw scp nesting semantics, where an existing target directory receives the source directory as a subdirectory '
            + '(upload src/ to /root/app lands in /root/app/src).',
        },
        bindAddress: {
          type: 'string',
          description: 'Local address to connect from for this transfer, overriding the host record.',
        },
        timeoutMs: {
          type: 'number',
          description: `Timeout in milliseconds for the whole transfer. Defaults to ${defaultTimeoutMs}.`,
        },
        sudo: {
          type: 'boolean',
          description: 'Move a root-only file. Download: the remote side copies the file as root into a temporary path, hands it to '
            + 'your account, and deletes it afterwards. Upload: the file goes to /tmp first and is then installed into place as root '
            + '(which also applies mode/owner). Needs password-capable sudo for password-protected sudo, and a POSIX remote shell.',
        },
        normalize_eol: {
          type: 'boolean',
          description: 'On upload, convert CRLF line endings to LF before sending. Use this for scripts written on Windows — a stray '
            + '\\r makes the remote shell report "$\'\\r\': command not found" on a line that looks empty. Binary files are detected '
            + 'and left untouched.',
        },
        mode: {
          type: 'string',
          description: 'Octal permissions to apply to the remote file after upload, e.g. "640" or "0755".',
        },
        owner: {
          type: 'string',
          description: 'Owner to set on the remote file, as user or user:group (e.g. "sentinel:sentinel"). Needs privilege — combine '
            + 'with sudo for files the login account cannot chown.',
        },
        preserve_mode: {
          type: 'boolean',
          description: 'On upload, apply the local file\'s permission bits to the remote file. Write bits are stripped first, because '
            + 'a Windows 666 would otherwise become a world-writable file on Linux.',
        },
        shell: {
          type: 'string',
          description: 'Which remote shell to use for the staging commands when the host record declares several, comma-separated '
            + '(e.g. "powershell,cmd"). Defaults to the first declared one.',
        },
      },
      required: ['direction', 'local', 'remote'],
    },
    execute: (args, exec) => args.direction === 'bidirectional'
      ? dispatchSync(args, exec)
      : runSelected(args, exec, transferOne, (aliases) => batchDestinations(args, aliases)),
  })))

  // ————————————————————————————————————————————————————————————
  // FTP / FTPS / SFTP
  // ————————————————————————————————————————————————————————————
  //
  // 与 SSH 主机分表存放（`vault.sites`）：同一台机器的 SFTP 端点和它的 SSH 记录
  // 可以有同一个别名而不互相覆盖。凭据同样整体加密，工具输出里的地址与账号默认脱敏。

  /**
   * FTP 站点记录的单行摘要。
   * @param site - 站点记录。
   * @param reveal - 是否显示完整地址与账号。
   * @returns 面向模型的摘要行。
   */
  const describeSite = (site, reveal) => {
    const endpoint = reveal ? `${site.host}:${sitePort(site)}` : `${maskHost(site.host)}:${sitePort(site)}`
    const account = reveal ? site.username : maskUser(site.username)
    const proto = site.protocol === 'ftps' ? `ftps:${site.ftpsMode ?? 'explicit'}` : site.protocol
    const auth = site.auth?.type ?? 'password'
    const root = typeof site.rootPath === 'string' && site.rootPath.length > 0 ? `  root=${site.rootPath}` : ''
    const flags = site.insecure === true ? '  [insecure]' : ''
    const note = typeof site.description === 'string' && site.description.length > 0 ? `  — ${site.description}` : ''
    return `- ${site.alias}  (${endpoint}, ${account}, ${proto}, ${auth}${root})${flags}${note}`
  }

  /**
   * 取出站点记录，不存在时给出可操作的提示。
   * @param alias - 站点别名。
   * @returns 站点记录。
   */
  const requireSite = async (alias) => {
    if (typeof alias !== 'string' || alias.trim().length === 0) throw new Error(t('ftp.sites.aliasRequired'))
    const record = await vault.getSite(alias)
    if (record === undefined) {
      const known = (await vault.listSites()).map((site) => site.alias)
      throw new Error(known.length > 0
        ? `No FTP site named ${alias}. Saved sites: ${known.join(', ')}.`
        : `No FTP site named ${alias}, and the site list is empty. Add one with ftp_sites action=add.`)
    }
    return record
  }

  /**
   * 解析一个站点本次要用的口令。
   *
   * 与 SSH 主机同一套优先级：DSH 凭据服务里的引用优先，其次保险库内的密文。
   * 匿名登录（既无口令也无 credentialRef）返回空串而不是 `undefined`，
   * 因为 curl 的 `user = "anonymous:"` 与「不给 user」是两种不同的行为。
   *
   * @param site - 站点记录。
   * @returns 口令文本与需要附带的说明。
   */
  const resolveSitePassword = async (site) => {
    const stored = site.auth?.type === 'password' && typeof site.auth.password === 'string' ? site.auth.password : undefined
    if (typeof site.credentialRef === 'string' && site.credentialRef.length > 0) {
      const credentials = ctx.get('credentials')
      if (credentials !== undefined) {
        const resolved = await credentials.resolve(site.credentialRef)
        if (resolved !== undefined) return { value: resolved.value }
      }
      if (stored !== undefined && stored.length > 0) {
        return {
          value: stored,
          note: t('err.credentialRefFallback', {
            alias: site.alias,
            ref: site.credentialRef,
            reason: credentials === undefined ? t('err.credentialsServiceAbsent') : t('err.credentialsNotConfigured'),
          }),
        }
      }
      throw new Error(t('err.credentialRefUnavailable', { alias: site.alias, ref: site.credentialRef }))
    }
    if (site.protocol === 'sftp' && site.auth?.type === 'key') {
      return { value: site.auth.passphrase ?? '' }
    }
    return { value: stored ?? '' }
  }

  /**
   * 站点操作的公共超时归一化。
   * @param value - 调用方给的毫秒数。
   * @returns 毫秒数。
   */
  const normalizeFtpTimeout = (value) => (Number.isFinite(value) && value > 0 ? Math.min(value, MAX_TIMEOUT_MS) : defaultTimeoutMs)

  ctx.effect(() => ctx.tools.register(registerTool({
    name: 'ftp_sites',
    description: 'Manage FTP / FTPS / SFTP sites stored in the same encrypted vault as the SSH hosts. '
      + 'Actions: list, show, add, update, remove. Passwords are never returned; addresses and accounts are masked '
      + 'unless reveal is true. Every other FTP tool addresses a site by its alias. '
      + 'Protocols: ftp (cleartext), ftps (TLS — explicit on port 21 by default, implicit on 990), sftp (reuses the '
      + 'OpenSSH client, the vault known_hosts file, and key authentication).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'show', 'add', 'update', 'remove'],
          description: 'list returns every saved site; show details one site; add creates one; update changes fields of an existing one; remove deletes it.',
        },
        alias: {
          type: 'string',
          description: 'Short name the ftp tool uses to address this site. Required for show, add, update, and remove.',
        },
        protocol: {
          type: 'string',
          enum: [...SITE_PROTOCOLS],
          description: 'Transport to use. ftp is cleartext; ftps negotiates TLS; sftp rides on SSH. Defaults to ftp on add.',
        },
        ftps_mode: {
          type: 'string',
          enum: ['explicit', 'implicit'],
          description: 'Only for protocol=ftps. explicit connects in cleartext on port 21 and upgrades with AUTH TLS '
            + '(the common case); implicit speaks TLS from the first byte and usually listens on 990. Defaults to explicit.',
        },
        host: {
          type: 'string',
          description: 'Address the client connects to, such as 192.0.2.10 or ftp.example.com. Required by add.',
        },
        port: {
          type: 'integer',
          description: `Port. Omit to use the protocol default: ${DEFAULT_PORTS.ftp} for ftp, `
            + `${DEFAULT_PORTS['ftps:explicit']} for explicit FTPS, ${DEFAULT_PORTS['ftps:implicit']} for implicit FTPS, `
            + `${DEFAULT_PORTS.sftp} for sftp.`,
        },
        username: {
          type: 'string',
          description: 'Account used to sign in. Required by add. Omit to fall back to anonymous for ftp.',
        },
        password: {
          type: 'string',
          description: 'Password to store. Prefer credentialRef when the user has not already written the password in this '
            + 'conversation: a password passed here is recorded in the session log before it is encrypted.',
        },
        credentialRef: {
          type: 'string',
          description: 'Name of a credential already configured in the Harness credential store; the password is read from '
            + 'there at connect time and never enters the conversation. Takes precedence over password.',
        },
        authType: { type: 'string', enum: ['agent', 'password', 'key'], description: 'Explicit authentication for SFTP sites.' },
        certificatePath: { type: 'string', description: 'Optional absolute local path to an OpenSSH user certificate (.pub) for key authentication. Empty clears it.' },
        privateKeyPath: {
          type: 'string',
          description: 'Absolute path to a private key file, for protocol=sftp key authentication only.',
        },
        passphrase: {
          type: 'string',
          description: 'Passphrase protecting privateKeyPath, for protocol=sftp.',
        },
        rootPath: {
          type: 'string',
          description: 'Remote base directory prepended to relative paths, e.g. "/www/site". Absolute paths in a call '
            + 'ignore it.',
        },
        insecure: {
          type: 'boolean',
          description: 'For protocol=ftps only: skip server certificate verification. Keep it off unless the server uses a '
            + 'self-signed certificate you cannot add through caCert.',
        },
        caCert: {
          type: 'string',
          description: 'For protocol=ftps only: absolute path to a PEM bundle used to verify the server certificate.',
        },
        bindAddress: {
          type: 'string',
          description: 'Local address to connect from, for a host with several routes. Applies to every later call on this site.',
        },
        description: {
          type: 'string',
          description: 'Short human-readable note about this site, shown in list output.',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Free-form labels used to group sites.',
        },
        reveal: {
          type: 'boolean',
          description: 'On list and show, return the full address and account instead of a mask. Passwords are never returned either way.',
        },
      },
      required: ['action'],
    },
    execute: async (args) => {
      const action = typeof args.action === 'string' ? args.action : 'list'
      const reveal = args.reveal === true || (args.reveal === undefined && revealByDefault)
      if (action === 'list') {
        const sites = (await vault.listSites()).filter(s => !s.access?.denied.includes('agent'))
        if (sites.length === 0) return t('ftp.sites.empty', { dir: vaultDir })
        return [
          t('ftp.sites.header', { count: sites.length, mode: await vaultKeyMode(vault) }),
          ...sites.map((site) => describeSite(site, reveal)),
        ].join('\n')
      }
      if (action === 'show') {
        const site = await requireSite(args.alias)
        allow(site, 'agent')
        const lines = [
          `alias: ${site.alias}`,
          `address: ${reveal ? `${site.host}:${sitePort(site)}` : `${maskHost(site.host)}:${sitePort(site)}`}`,
          `protocol: ${site.protocol}${site.protocol === 'ftps' ? ` (${site.ftpsMode ?? 'explicit'})` : ''}`,
          `account: ${reveal ? site.username : maskUser(site.username)}`,
          `auth: ${site.auth?.type ?? 'password'}`,
          ...(site.auth?.type === 'key' ? [`privateKey: ${site.auth.privateKeyPath}`, ...(site.auth.certificatePath ? [`certificate: ${site.auth.certificatePath}`] : []), `keyPassphrase: ${site.auth.passphrase ? 'set' : 'none'}`] : []),
          ...(site.auth?.type === 'password' ? [`password: ${site.auth.password ? 'set (stored encrypted)' : 'missing'}`] : []),
          ...(site.credentialRef ? [`credentialRef: ${site.credentialRef}`] : []),
          ...(typeof site.rootPath === 'string' && site.rootPath.length > 0 ? [`rootPath: ${site.rootPath}`] : []),
          ...(site.insecure === true ? ['insecure: true (certificate verification disabled)'] : []),
          ...(typeof site.caCert === 'string' && site.caCert.length > 0 ? [`caCert: ${site.caCert}`] : []),
          ...(typeof site.bindAddress === 'string' && site.bindAddress.length > 0 ? [`bindAddress: ${site.bindAddress}`] : []),
          ...(typeof site.description === 'string' && site.description.length > 0 ? [`description: ${site.description}`] : []),
          ...(Array.isArray(site.tags) && site.tags.length > 0 ? [`tags: ${site.tags.join(', ')}`] : []),
          `updatedAt: ${site.updatedAt ?? '(unknown)'}`,
        ]
        return lines.join('\n')
      }
      if (action === 'remove') {
        const current = await vault.getSite(args.alias)
        allow(current, 'manage')
        const removed = current && await vault.removeSite(args.alias, current)
        return removed ? t('ftp.sites.removed', { alias: args.alias }) : t('ftp.sites.removeMissing', { alias: args.alias })
      }
      if (action === 'add' || action === 'update') {
        if (typeof args.alias !== 'string' || args.alias.trim().length === 0) throw new Error(t('ftp.sites.aliasRequired'))
        const existing = await vault.getSite(args.alias)
        allow(existing, 'manage')
        if (action === 'add' && existing !== undefined) throw new Error(t('ftp.sites.exists', { alias: args.alias }))
        if (action === 'update' && existing === undefined) throw new Error(t('ftp.sites.missing', { alias: args.alias }))
        const protocol = args.protocol !== undefined ? normalizeProtocol(args.protocol) : (existing?.protocol ?? 'ftp')
        const base = existing ?? {
          alias: args.alias,
          host: undefined,
          username: undefined,
          protocol: 'ftp',
          auth: { type: 'password' },
        }
        const next = {
          ...base,
          alias: args.alias,
          protocol,
          host: args.host ?? base.host,
          username: args.username ?? base.username,
          ...(args.description !== undefined ? { description: args.description } : {}),
          ...(args.tags !== undefined ? { tags: args.tags } : {}),
        }
        // 端口：显式给了就用它，否则在协议变化时跟着协议走（否则 ftp:21 的站点改成 ftps 隐式后
        // 会继续停在 21 上，握手必然失败，而错误信息只会说 TLS 失败）。
        if (Number.isInteger(args.port) && args.port > 0) next.port = args.port
        else if (args.port === undefined && (args.protocol !== undefined || args.ftps_mode !== undefined)) delete next.port
        if (protocol === 'ftps') {
          next.ftpsMode = normalizeFtpsMode(args.ftps_mode ?? existing?.ftpsMode, protocol)
        } else {
          delete next.ftpsMode
          delete next.insecure
          delete next.caCert
        }
        for (const field of ['bindAddress', 'rootPath', 'caCert']) {
          if (args[field] !== undefined && args[field] !== null) {
            if (String(args[field]).length > 0) next[field] = args[field]
            else delete next[field]
          }
        }
        if (args.insecure !== undefined && args.insecure !== null) {
          if (args.insecure === true) next.insecure = true
          else delete next.insecure
        }
        if (protocol === 'sftp') {
          changeAuth(next, args)
          if (args.privateKeyPath != null) {
            const problem = await inspectPrivateKey(args.privateKeyPath)
            if (problem !== undefined) throw new Error(problem)
          }
        } else {
          if ((args.authType && args.authType !== 'password') || args.privateKeyPath || args.certificatePath || args.passphrase) {
            throw new Error('Only SFTP supports key and agent authentication.')
          }
          if (next.auth?.type !== 'password') next.auth = { type: 'password' }
          if (args.credentialRef) {
            next.credentialRef = args.credentialRef
            next.auth = { type: 'password' }
          } else if (args.password != null) {
            next.auth = { type: 'password', password: args.password }
            delete next.credentialRef
          }
        }
        if (args.username === undefined && existing === undefined) {
          // 匿名 FTP 是合法的：只给更明确的提示，不拦截。
          next.username = 'anonymous'
        }
        if (typeof next.host !== 'string' || next.host.trim().length === 0) throw new Error(t('ftp.sites.hostRequired'))
        if (typeof next.username !== 'string' || next.username.trim().length === 0) {
          throw new Error(t('ftp.sites.usernameRequired'))
        }
        const saved = await vault.putSite(next, { expected: existing })
        const warnings = []
        if (saved.auth?.type !== 'agent' && (saved.auth?.type !== 'password' || saved.auth.password === undefined) && saved.credentialRef === undefined && saved.auth?.type !== 'key') {
          warnings.push(t('ftp.sites.noCredential'))
        }
        if (saved.protocol === 'ftp') warnings.push(t('ftp.sites.cleartextWarning'))
        if (saved.insecure === true) warnings.push(t('ftp.sites.insecureNote'))
        return [
          t(action === 'add' ? 'ftp.sites.added' : 'ftp.sites.updated', {
            alias: saved.alias,
            mode: await vaultKeyMode(vault),
          }),
          describeSite(saved, reveal),
          ...warnings,
        ].join('\n')
      }
      throw new Error(t('ftp.action.unknown', { action }))
    },
  })))

  /**
   * 把一次站点操作的结果整理成模型可见的文本。
   *
   * 与 SSH 侧保持同一套标记：首行是结论，失败时附分类标签与可执行的修复方向，
   * 末尾是 `[exit code: N]`，于是对话里渲染的还是同一种终端卡片。
   *
   * @param options - 结论行、结果与补充说明。
   * @returns 面向模型的文本。
   */
  const renderSiteResult = ({ head, result, notes = [], extra = [] }) => {
    const parts = []
    if (result.timedOut === true) parts.push(t('err.incompleteTimeout'))
    else if (result.aborted === true) parts.push(t('err.incompleteCancelled'))
    parts.push(head)
    const out = String(result.stdout ?? '').trim()
    const err = String(result.stderr ?? '').trim()
    if (out.length > 0) parts.push(out)
    if (err.length > 0) parts.push(`[stderr]\n${err}`)
    return terminalText(result, parts, [...notes, ...extra])
  }

  /**
   * 按失败类别给出下一步该改什么。
   * @param category - `classifyFtpCategory` 的结论。
   * @param stderr - 错误输出。
   * @returns 建议行数组。
   */
  const siteAdvice = (category, stderr) => {
    const text = String(stderr ?? '')
    const advice = []
    if (category === 'tls-reuse') advice.push(t('ftp.action.tlsReuse'))
    else if (category === 'tls') advice.push(t('ftp.action.tlsFailed'))
    else if (category === 'auth') advice.push(t('ftp.action.ftpNoLogin'))
    else if (category === 'path') {
      if (/File exists/i.test(text)) advice.push(t('ftp.action.exists'))
      else advice.push(t('ftp.action.notFound'))
    } else if (category === 'connection' && /425|426|passive/i.test(text)) {
      advice.push(t('ftp.action.passiveFailed'))
    }
    return advice
  }

  /**
   * 执行一次站点动作（协议分发点）。
   *
   * 把「curl 还是 sftp」「要不要建本地父目录」「路径怎么归一化」都收在这里，
   * 上面的工具只负责参数校验与结果呈现。
   *
   * @param options - 站点、动作与路径。
   * @returns 归一化后的执行结果。
   */
  const runSiteOperation = async ({
    site, operation, remotePath, localPath, targetPath, mode,
    recursive = false, createDirs = false, bindAddress, timeoutMs, signal, resume, limitKbps, largeTransfer,
  }) => {
    const { value: password, note } = await resolveSitePassword(site)
    const effectiveTimeout = largeTransfer ? 86400000 : normalizeFtpTimeout(timeoutMs)
    const notes = note === undefined ? [] : [note]
    const common = {
      site,
      password,
      operation,
      remotePath,
      localPath,
      targetPath,
      mode,
      recursive,
      createDirs, resume, limitKbps,
      connectTimeoutSec,
      timeoutSec: Math.max(1, Math.floor(effectiveTimeout / 1000)),
      signal,
      maxOutputBytes,
      bindAddress,
    }
    if (site.protocol === 'sftp') {
      const askpass = await prepare()
      const result = await runSftp({
        ...common,
        batchLines: [
          ...buildSftpBatchLines({ operation, remotePath, localPath, targetPath, mode, recursive, resume, createDirs }),
          // 没有这条时 `-b -` 读完 EOF 就退出，退出码永远是 0：失败被彻底吞掉。
          'bye',
        ],
        knownHostsPath,
        secret: password,
        askpassEnv: {
          DSH_SSH_NODE: process.execPath,
          SSH_ASKPASS: askpass,
          SSH_ASKPASS_REQUIRE: 'force',
        },
      })
      return { ...result, notes: [...notes, ...(Array.isArray(result.notes) ? result.notes : [])] }
    }
    let result
    try {
      result = await runCurl({ ...common, curlExecutable: config.curlExecutable })
    } catch (error) {
      // `spawn curl ENOENT`：被裁掉 curl 的环境（精简版 Windows、部分容器镜像）。
      // 原始错误只有一句 "spawn curl ENOENT"，说不出该换什么，这里补上。
      if (error?.code === 'ENOENT') throw new Error(t('ftp.action.curlMissing'))
      throw error
    }
    // `spawn` 在某些封装下不会抛 ENOENT 而是直接失败返回，这里按错误码收口。
    // 只看 `ENOENT` 与"不是内部或外部命令"：FTP 服务器的 `550 No such file` 是
    // 路径错误，绝不能误判成缺 curl。
    if (result.exitCode !== 0
      && (/\bENOENT\b/.test(String(result.stderr ?? '')) || /不是内部或外部命令/.test(String(result.stderr ?? '')))) {
      return { ...result, notes: [...notes, t('ftp.action.curlMissing')] }
    }
    return { ...result, notes: [...notes, ...(Array.isArray(result.notes) ? result.notes : [])] }
  }

  /**
   * 一次站点连通性自检，供设置页的「测试连接」复用。
   *
   * 探法就是真跑一次 `list`：FTP 的「连不上」与「连上了但进不去目录」是两件不同的事，
   * 只握手不列目录的话，chroot 配错、rootPath 写错、被动端口被封都会漏报——而那几种
   * 恰恰是最常见的现场故障。列目录还顺手证明了数据通道真的通。
   *
   * @param alias - 站点别名。
   * @param timeoutMs - 可选超时；设置页会传入一个短值。
   * @returns 归一化的探测结果。
   */
  const probeSite = async (alias, timeoutMs) => {
    try {
      const site = await vault.getSite(alias)
      allow(site, 'read')
      if (site === undefined) return { ok: false, detail: t('ftp.sites.missing', { alias }), notes: [], exitCode: null }
      // 从站点根开始列：rootPath 若写错，这里就会直接暴露出来。
      const remotePath = resolveRemotePath('', site.rootPath)
      const result = await runSiteOperation({
        site,
        operation: 'list',
        remotePath,
        timeoutMs,
      })
      const out = String(result.stdout ?? '').trim()
      const err = String(result.stderr ?? '').trim()
      if (result.exitCode === 0) {
        const lines = out.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
        const endpoint = revealByDefault ? `${site.host}:${sitePort(site)}` : `${maskHost(site.host)}:${sitePort(site)}`
        return {
          ok: true,
          detail: [
            `${site.alias} (${endpoint}, ${site.protocol}${site.protocol === 'ftps' ? `/${site.ftpsMode ?? 'explicit'}` : ''})`,
            `${remotePath} — ${t('siteProbe.entries', { count: lines.length })}`,
            ...lines.slice(0, 8).map((line) => `  ${line}`),
            ...(lines.length > 8 ? [`  ${t('siteProbe.moreEntries', { count: lines.length - 8 })}`] : []),
          ].join('\n'),
          notes: result.notes ?? [],
          exitCode: 0,
        }
      }
      // 失败时把「属于哪一层」和原始错误一起交出去：界面不解析 stderr，但人要看得见。
      return {
        ok: false,
        detail: err.length > 0 ? err : (result.timedOut === true ? t('probe.timeoutDetail', { ms: normalizeFtpTimeout(timeoutMs) }) : '(no output)'),
        category: result.category,
        notes: [
          ...(Array.isArray(result.notes) ? result.notes : []),
          ...siteAdvice(result.category, result.stderr),
        ],
        exitCode: result.exitCode,
      }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error), notes: [], exitCode: null }
    }
  }

  ctx.effect(() => ctx.tools.register(registerTool({
    name: 'ftp',
    terminal: true,
    presentCall: (args) => terminalCall(
      `ftp ${args.action ?? 'list'} ${args.site ?? ''}`.trim(),
      args.site,
    ),
    presentResult: (_args, result) => terminalResult(result),
    description: 'Transfer files to and from an FTP / FTPS / SFTP site saved with ftp_sites, and inspect or change the '
      + 'remote file tree. Actions: list (directory contents), stat (size and timestamp), download, upload, delete, mkdir, '
      + 'rmdir, rename, chmod. Passwords come from the encrypted vault and never appear on the command line. '
      + 'Relative remote paths resolve against the site rootPath; local paths resolve against the session working directory. '
      + 'FTP/FTPS go through the system curl in binary mode; SFTP uses the OpenSSH sftp client with the vault known_hosts '
      + 'and the same askpass mechanism as the SSH tools. Batch arrays (files) are allowed for upload and download.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'stat', 'download', 'upload', 'delete', 'mkdir', 'rmdir', 'rename', 'chmod'],
          description: 'list shows directory contents; stat reports size/timestamp; download and upload move one file or a '
            + 'whole files array; delete/mkdir/rmdir/rename/chmod change the remote side.',
        },
        site: {
          type: 'string',
          description: 'Alias of a site saved with ftp_sites.',
        },
        path: {
          type: 'string',
          description: 'Remote path. A directory for list; a file for stat, download, delete, chmod. Required for every action '
            + 'except rename (which uses this as the source).',
        },
        local: {
          type: 'string',
          description: 'Local path for download (where to write) and upload (what to send). Absolute, or relative to the '
            + 'session working directory.',
        },
        to: {
          type: 'string',
          description: 'New remote name for rename, or the remote directory for a multi-file upload (files land as '
            + '<to>/<basename>).',
        },
        mode: {
          type: 'string',
          description: 'Octal permissions for chmod, e.g. "644". Only some FTP servers support SITE CHMOD.',
        },
        files: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              local: { type: 'string', description: 'Local path for this item.' },
              remote: { type: 'string', description: 'Remote path for this item.' },
            },
            required: ['local', 'remote'],
          },
          description: `Batch form for download and upload: up to ${MAX_BATCH_FILES} {local, remote} pairs in one call. `
            + 'Each item is attempted independently, and the result lists which succeeded.',
        },
        recursive: {
          type: 'boolean',
          description: 'Copy directories recursively. SFTP passes -r to the client; FTP has no recursive transfer, so the '
            + 'call fails early with an explanation instead of silently copying nothing.',
        },
        ...transferOptions,
        expected_sha256: { type: 'string', description: 'Expected SHA-256 hex for a single download.' },
        create_dirs: {
          type: 'boolean',
          description: 'Create missing remote parent directories before upload.',
        },
        bindAddress: {
          type: 'string',
          description: 'Local address to connect from for this call, overriding the site record.',
        },
        timeoutMs: {
          type: 'number',
          description: `Timeout in milliseconds for the whole operation. Defaults to ${defaultTimeoutMs}.`,
        },
      },
      required: ['action', 'site'],
    },
    execute: async (args, exec) => {
      const action = typeof args.action === 'string' ? args.action : 'list'
      const site = await requireSite(args.site)
      allowFiles(site, action, true)
      const cwd = exec.agent?.session?.header?.cwd
      const siteOperation = (options) => audit.track('ftp', site.alias, action, exec.agent?.id, () => runSiteOperation(options))
      const toLocal = (value) => (isAbsolute(value) || cwd === undefined ? value : resolve(cwd, value))
      const remoteOf = (value) => resolveRemotePath(value, value?.trim().startsWith('/') ? undefined
        : workspaces.defaultPath(exec.agent?.session, 'site', site.alias) ?? site.rootPath)
      const notes = []
      // 二进制模式只在真正传输数据时有意义：删除、建目录这类动作跟传输类型无关。
      const transfersData = action === 'upload' || action === 'download'
      if (site.protocol === 'ftp' && transfersData) notes.push(t('ftp.action.binaryHostNote'))

      // —— 目录列举 / 单文件详情 ——
      if (action === 'list' || action === 'stat') {
        if (typeof args.path !== 'string' || args.path.trim().length === 0) {
          throw new Error(t('ftp.action.needPaths', { operation: action, fields: 'path' }))
        }
        const remotePath = remoteOf(args.path)
        const result = await siteOperation({
          site,
          operation: action,
          remotePath,
          bindAddress: args.bindAddress,
          timeoutMs: args.timeoutMs,
          signal: exec.signal,
        })
        if (result.exitCode !== 0) {
          return renderSiteResult({
            head: t('ftp.action.failedWith', {
              site: site.alias,
              operation: action,
              detail: String(result.stderr ?? '').trim().split('\n')[0] ?? '',
            }),
            result,
            notes: [...notes, ...siteAdvice(result.category, result.stderr)],
          })
        }
        const body = String(result.stdout ?? '').trim()
        if (action === 'stat') {
          return renderSiteResult({ head: t('ftp.action.stat', { site: site.alias, path: remotePath }), result, notes })
        }
        return body.length > 0
          ? renderSiteResult({ head: t('ftp.action.listed', { site: site.alias, path: remotePath }), result, notes })
          : renderSiteResult({ head: t('ftp.action.listedEmpty', { site: site.alias, path: remotePath }), result, notes })
      }

      // —— 上传 / 下载（单文件与批量统一成同一张表）——
      if (action === 'upload' || action === 'download') {
        const batch = Array.isArray(args.files) && args.files.length > 0 ? args.files : undefined
        if (batch !== undefined && batch.length > MAX_BATCH_FILES) {
          throw new Error(t('ftp.action.tooMany', { max: MAX_BATCH_FILES, count: batch.length }))
        }
        const singleLocal = typeof args.local === 'string' ? args.local.trim() : ''
        const singleRemote = typeof args.path === 'string' && args.path.trim().length > 0 ? args.path : args.to
        if (batch === undefined && (singleLocal.length === 0 || typeof singleRemote !== 'string')) {
          throw new Error(t('ftp.action.needPaths', {
            operation: action,
            fields: action === 'upload' ? 'local and path' : 'path and local',
          }))
        }
        // FTP 没有递归传输能力：先明确拒绝，别让调用方以为传完了。
        if (args.recursive === true && site.protocol !== 'sftp') {
          throw new Error(`recursive transfers need protocol=sftp on site ${site.alias}; FTP has no recursive copy. `
            + 'Upload a single archive, or switch the site to sftp.')
        }
        validateTransfer(args)
        if (args.expected_sha256 !== undefined && (batch || args.recursive || action !== 'download' || !/^[a-f0-9]{64}$/i.test(args.expected_sha256))) {
          throw new Error('expected_sha256 requires a single download and 64 hex characters.')
        }
        const items = batch ?? [{ local: singleLocal, remote: singleRemote }]
        const targetDir = typeof args.to === 'string' && args.to.trim().length > 0 && batch !== undefined
          ? args.to.replace(/\/+$/, '')
          : undefined
        const lines = []
        const advice = []
        let failed = 0
        for (const item of items) {
          exec.signal?.throwIfAborted()
          const localPath = toLocal(String(item.local ?? ''))
          let rawRemote = String(item.remote ?? '').trim()
          // 批量上传时 `to` 是目标目录，远程名沿用本地 basename。
          if (targetDir !== undefined && action === 'upload') rawRemote = `${targetDir}/${basename(localPath)}`
          if (rawRemote.length === 0 || localPath.length === 0) {
            failed += 1
            lines.push(`  ✖ ${localPath || '(local path missing)'} — remote path missing`)
            continue
          }
          const remotePath = remoteOf(rawRemote)
          const label = action === 'upload' ? `${localPath} -> ${remotePath}` : `${remotePath} -> ${localPath}`
          if (action === 'download') await mkdir(dirname(localPath), { recursive: true })
          const result = await audit.track('ftp', site.alias, action, exec.agent?.id, async () => {
            const outcome = await copyWithRetry({ local: localPath, direction: action, total: args.expected_bytes, resume: args.resume, retries: args.retries,
              signal: exec.signal, onData: exec.preview }, () => runSiteOperation({
              site, operation: action, remotePath, localPath, recursive: args.recursive === true,
              createDirs: args.create_dirs === true, resume: args.resume === true, limitKbps: args.limit_kbps,
              bindAddress: args.bindAddress, timeoutMs: args.timeoutMs, signal: exec.signal,
            }))
            if (outcome.exitCode === 0 && args.expected_sha256) {
              const hash = await fileHash(localPath, exec.signal)
              if (hash !== args.expected_sha256.toLowerCase()) return { ...outcome, exitCode: 1, stderr: `SHA-256 mismatch: ${hash}` }
              notes.push(`SHA-256 verified: ${hash}`)
            }
            return outcome
          })
          exec.preview?.(`${result.exitCode === 0 ? '✔' : '✖'} ${label}\n`)
          if (result.exitCode !== 0) {
            failed += 1
            const detail = String(result.stderr ?? '').trim().split('\n')[0] ?? ''
            lines.push(`  ✖ ${label}${detail.length > 0 ? `  ${detail}` : ''}`)
            for (const line of siteAdvice(result.category, result.stderr)) {
              if (!advice.includes(line)) advice.push(line)
            }
            continue
          }
          lines.push(`  ✔ ${label}`)
        }
        const single = items[0]
        const head = batch === undefined
          ? (failed > 0
            ? t('ftp.action.failedWith', { site: site.alias, operation: action, detail: '' }).trim()
            : t(action === 'upload' ? 'ftp.action.uploaded' : 'ftp.action.downloaded', {
              site: site.alias,
              local: toLocal(String(single.local ?? '')),
              remote: remoteOf(String(single.remote ?? '')),
              size: '',
            }))
          : t('ftp.action.batchHeader', { site: site.alias, operation: action, count: items.length })
        const summary = failed > 0
          ? t('ftp.action.batchSummary', { ok: items.length - failed, failed })
          : ''
        const text = [head, ...lines, ...(summary ? [summary] : []), ...notes, ...(failed ? ['[exit code: 1]'] : [])].join('\n')
        return withDiagnostics(text, advice)
      }

      // —— 控制通道动作：删除 / 建目录 / 删目录 / 改名 / 改权限 ——
      if (action === 'delete' || action === 'mkdir' || action === 'rmdir' || action === 'chmod') {
        if (typeof args.path !== 'string' || args.path.trim().length === 0) {
          throw new Error(t('ftp.action.needPaths', { operation: action, fields: 'path' }))
        }
        if (action === 'chmod' && (typeof args.mode !== 'string' || !/^[0-7]{3,4}$/.test(args.mode.trim()))) {
          throw new Error(t('ftp.action.needPaths', { operation: 'chmod', fields: 'mode (octal, e.g. "644")' }))
        }
        const remotePath = remoteOf(args.path)
        const result = await siteOperation({
          site,
          operation: action,
          remotePath,
          mode: args.mode?.trim(),
          bindAddress: args.bindAddress,
          timeoutMs: args.timeoutMs,
          signal: exec.signal,
        })
        if (result.exitCode !== 0) {
          return renderSiteResult({
            head: t('ftp.action.failedWith', {
              site: site.alias,
              operation: action,
              detail: String(result.stderr ?? '').trim().split('\n')[0] ?? '',
            }),
            result,
            notes: [...notes, ...siteAdvice(result.category, result.stderr)],
          })
        }
        const keyByAction = {
          delete: 'ftp.action.deleted',
          mkdir: 'ftp.action.mkdir',
          rmdir: 'ftp.action.rmdir',
          chmod: 'ftp.action.chmod',
        }
        return renderSiteResult({
          head: t(keyByAction[action], { site: site.alias, path: remotePath, mode: args.mode ?? '' }),
          result,
          notes,
        })
      }

      if (action === 'rename') {
        if (typeof args.path !== 'string' || args.path.trim().length === 0
          || typeof args.to !== 'string' || args.to.trim().length === 0) {
          throw new Error(t('ftp.action.needPaths', { operation: 'rename', fields: 'path (source) and to (new name)' }))
        }
        const from = remoteOf(args.path)
        const to = remoteOf(args.to)
        const result = await siteOperation({
          site,
          operation: 'rename',
          remotePath: from,
          targetPath: to,
          bindAddress: args.bindAddress,
          timeoutMs: args.timeoutMs,
          signal: exec.signal,
        })
        if (result.exitCode !== 0) {
          return renderSiteResult({
            head: t('ftp.action.failedWith', {
              site: site.alias,
              operation: 'rename',
              detail: String(result.stderr ?? '').trim().split('\n')[0] ?? '',
            }),
            result,
            notes: [...notes, ...siteAdvice(result.category, result.stderr)],
          })
        }
        return renderSiteResult({ head: t('ftp.action.renamed', { site: site.alias, from, to }), result, notes })
      }

      throw new Error(t('ftp.action.unknown', { action }))
    },
  })))

  const rememberTest = (alias, revision, ok, kind, reason) => {
    if (!revision || vault.locked) return
    observations.set(alias, { revision, ok, kind, reason, at: Date.now() })
    if (observations.size > 512) observations.delete(observations.keys().next().value)
  }

  // A TCP accept or even a successful forced command is not a system probe.
  // 认证失败与「已连接但身份/内核采集失败」由 evaluateProbe 区分，各自给出对应建议。
  const checkProbe = evaluateProbe

  const probeOne = async (args, exec) => {
    const record = await requireHost(args.host)
    const effectiveShell = pickShell(record.shell, args.shell)
    allow(record, 'agent', 'command')
    const connection = await connectionFor(record, normalizeTimeout(args.timeoutMs), args.bindAddress, undefined, false, true)
    const result = await withHostLock(record.alias, () => audit.track('ssh_probe', record.alias, 'probe', exec.agent?.id, () => runRemote({
      ...connection,
      command: buildFullProbeScript(effectiveShell),
      onData: exec.preview,
      shell: args.shell,
      signal: exec.signal,
    })), exec.signal)
    if (result.aborted) throw new Error(t('err.probeCancelled', { output: renderRun(result) }))
    const { parsed, reason, detail } = checkProbe(result, cachedRemoteOs(record))
    if (!parsed && !args.bindAddress) rememberTest(record.alias, vmRevision(record), false, 'probe', reason)
    const endpoint = revealByDefault ? `${record.host}:${record.port}` : `${maskHost(record.host)}:${record.port}`
    const account = revealByDefault ? record.username : maskUser(record.username)
    const route = connection.record[jumpRoute]?.hops.map((hop) => hop.record.alias).reverse()
    const via = route?.length ? `\nRoute: ${[...route, record.alias].join(' → ')}` : ''
    if (!parsed) {
      if (detail) result.notes = result.notes.filter(note => note !== detail)
      const output = result.exitCode === 0 && !result.timedOut ? '[exit code: 1]' : renderRun(result)
      return { ok: false, text: [`Could not verify ${record.alias}${via}`, detail, output].filter(Boolean).join('\n') }
    }
    const header = `Connected to ${record.alias} (${endpoint}, ${account}, ${record.auth?.type ?? 'agent'}, shell ${effectiveShell}; vault key protection: ${await vaultKeyMode(vault)})${via}`
    const { facts, detectedOs } = parsed
    const sudo = parseSudoProbe(result.stdout)
    const posix = shellKind(effectiveShell) === 'posix'
    const forwarding = posix
      ? parseSshdForwarding(result.stdout ?? '')
      : { allowTcpForwarding: 'unknown', permitOpen: [], source: 'unknown' }
    const lines = Object.entries(facts)
      .filter(([key]) => !['sudo', 'allowtcpforwarding', 'permitopen', 'gatewayports'].includes(key))
      .map(([key, value]) => `${key}: ${value}`)
      .filter((line) => line.trim().length > 3)
    const extra = []
    if (sudo === 'nopasswd') extra.push(`sudo: ${t('sudo.probeNopasswd')}`)
    else if (sudo === 'password') extra.push(`sudo: ${t('sudo.probePassword')}`)
    else if (sudo === 'none') extra.push(`sudo: ${t('sudo.probeNone')}`)
    if (forwarding.allowTcpForwarding !== 'unknown') {
      const allowed = ['yes', 'all', 'local'].includes(forwarding.allowTcpForwarding)
      const permit = Array.isArray(forwarding.permitOpen) && forwarding.permitOpen.length > 0
        && !(forwarding.permitOpen.length === 1 && forwarding.permitOpen[0] === 'any')
        ? `, permitopen=${forwarding.permitOpen.join(',')}`
        : ''
      extra.push(`forwarding: ${allowed ? t('probe.forwardingOn') : t('probe.forwardingOff')} `
        + `(allowtcpforwarding=${forwarding.allowTcpForwarding}${permit})`)
    } else if (posix) {
      extra.push(t('probe.sshdUnavailable'))
    }
    // 写回主机元数据：ssh_run 的 sudo 自动模式与 ssh_tunnel 的预检都读这份结论，
    // 省掉每次调用前的重复探测。
    const saved = await vault.patch(record.alias, {
      ...(detectedOs && { detectedOs }),
      probe: {
        at: new Date().toISOString(),
        os: facts.os,
        kernel: facts.kernel,
        shell: effectiveShell,
        sudo,
        forwarding: {
          allowTcpForwarding: forwarding.allowTcpForwarding,
          permitOpen: forwarding.permitOpen,
          source: forwarding.source,
        },
        tools: String(facts.tools ?? '').split(/\s+/).filter((item) => item.length > 0),
        disk: facts.disk,
        mem: facts.mem,
      },
    }, record).catch(() => undefined)
    if (!args.bindAddress) rememberTest(record.alias, vmRevision(saved ?? record), true, 'probe')
    const summary = t(saved ? 'probe.metaSaved' : 'probe.metaNotSaved', { alias: record.alias })
    return { ok: true, text: [header, ...lines, ...extra, summary].join('\n') }
  }

  ctx.effect(() => ctx.tools.register(registerTool({
    name: 'ssh_probe',
    terminal: true,
    presentCall: (args) => terminalCall(`ssh_probe ${args.host ?? args.hosts?.join(', ') ?? args.tag}`, args.host),
    presentResult: (_args, result) => terminalResult(result),
    description: 'Choose exactly one of host, hosts or tag. Check each saved SSH host is reachable and report what the remote system is. '
      + 'It adapts to the host record\'s shell, so it works for both Linux and Windows targets. '
      + 'Use it before the first real command. TCP success alone cannot verify SSH. If a saved address looks stale, check VM identity and the host key before changing it. '
      + 'On POSIX targets it also records sudo capability, the sshd forwarding policy, common tools and disk/memory into the host '
      + 'metadata, and later ssh_run and ssh_tunnel calls reuse that instead of probing again.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...batchFields,
        host: {
          type: 'string',
          description: 'Alias of a host saved in the SSH vault.',
        },
        bindAddress: {
          type: 'string',
          description: 'Local address to connect from for this probe, overriding the host record.',
        },
        timeoutMs: {
          type: 'number',
          description: `Timeout in milliseconds. Defaults to ${defaultTimeoutMs}.`,
        },
        shell: {
          type: 'string',
          description: 'Which remote shell to probe with when the host record declares several, comma-separated (e.g. "powershell,cmd"). '
            + 'Defaults to the first declared one.',
        },
      },
    },
    execute: (args, exec) => runSelected(args, exec, probeOne),
  })))

  const savedTunnels = new Map()
  const tunnelSpec = {
    name: 'ssh_tunnel',
    terminal: true,
    presentCall: (args) => terminalCall(`ssh_tunnel ${args.action}${typeof args.host === 'string' ? ` ${args.host}` : ''}`, args.host),
    presentResult: (_args, result) => terminalResult(result),
    description: 'Maintain local (-L), remote (-R) and loopback SOCKS (-D) tunnels to a saved SSH host. '
      + 'action=start opens one or more forwards and returns the local URLs; action=list shows running tunnels with their status; '
      + 'action=stop closes one by id. Before opening, it reads the remote sshd policy and refuses early with the exact fix '
      + 'when AllowTcpForwarding or GatewayPorts conflicts with the requested direction or address. '
      + 'Tunnels are tied to the plugin lifetime and are closed when it unloads.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['start', 'list', 'stop', 'resume'],
          description: 'start opens forwards. list includes imported paused definitions. resume activates a paused id with persistence. The id stays the same on resume and reload. stop closes or removes by id.',
        },
        host: {
          type: 'string',
          description: 'Alias of a host saved in the SSH vault. Required for start.',
        },
        forwards: {
          type: 'array',
          items: { type: 'string' },
          description: 'D:PORT for local SOCKS5, R:[REMOTE_BIND:]REMOTEPORT:LOCALHOST:LOCALPORT for reverse forwarding. Local forwards as "LOCALPORT:REMOTEHOST:REMOTEPORT" or "LOCALHOST:LOCALPORT:REMOTEHOST:REMOTEPORT", '
            + 'e.g. ["18787:127.0.0.1:8787", "18443:127.0.0.1:8443"]. Remote host/port are resolved from the remote side.',
        },
        persist: { type: 'boolean', description: 'Save a successfully started tunnel for automatic restart. Stop removes the saved definition.' },
        id: {
          type: 'string',
          description: 'Tunnel id from list, required for stop or resume.',
        },
        bindAddress: {
          type: 'string',
          description: 'Local address to connect from for this tunnel, overriding the host record.',
        },
        timeoutMs: {
          type: 'number',
          description: `Timeout in milliseconds for the sshd precheck. Defaults to ${defaultTimeoutMs}.`,
        },
        shell: {
          type: 'string',
          description: 'Which remote shell to run the sshd precheck with when the host record declares several, comma-separated. '
            + 'Defaults to the first declared one.',
        },
      },
      required: ['action'],
    },
    execute: async (args, exec) => {
      const action = typeof args.action === 'string' ? args.action : 'list'
      if (action === 'list') {
        const tunnels = tunnelManager.list()
        for (const [id, saved] of savedTunnels) {
          if (saved.error) tunnels.push({ id, status: 'restore-failed', label: saved.alias, forwards: saved.forwards,
            localUrls: [], pid: null, lastError: saved.error, reconnects: 0, uptimeSec: 0 })
        }
        for (const saved of await vault.listTunnels({ paused: true })) {
          tunnels.push({ id: saved.id, label: saved.alias, status: 'paused', forwards: saved.forwards,
            localUrls: [], pid: null, reconnects: 0, uptimeSec: 0 })
        }
        if (tunnels.length === 0) return t('tunnel.none')
        return tunnels.map((item) => {
          const urls = item.localUrls.length > 0 ? `  ${item.localUrls.join(' ')}` : ''
          const pid = item.pid !== null ? `  pid=${item.pid}` : ''
          const error = typeof item.lastError === 'string' && item.lastError.length > 0 ? `\n  ${item.lastError}` : ''
          return `- ${item.id}  [${item.status}]  ${item.label}  ${item.forwards.join(', ')}${pid}${urls}  uptime=${item.uptimeSec}s reconnects=${item.reconnects}${savedTunnels.has(item.id) ? ' persistent' : ''}${error}`
        }).join('\n')
      }
      if (action === 'resume') {
        const paused = (await vault.listTunnels({ paused: true })).find((item) => item.id === args.id)
        if (!paused) throw new Error('Choose a paused tunnel id from list.')
        args = { ...paused, action: 'start', host: paused.alias, persist: true }
        exec = { ...exec, resumeId: paused.id }
      }
      if (action === 'stop') {
        if (typeof args.id !== 'string' || args.id.trim().length === 0) {
          throw new Error('id is required when action=stop.')
        }
        const id = args.id.trim()
        const saved = savedTunnels.get(id) ?? (await vault.listTunnels({ paused: true })).find((item) => item.id === id)
        if (saved) {
          await vault.saveTunnel(null, saved.id)
          savedTunnels.delete(id)
        }
        const result = await tunnelManager.stop({ id })
        return result.stopped === true || saved
          ? t('tunnel.stopped', { id: args.id.trim() })
          : `${args.id} — not found. Use action=list to see running tunnel ids.`
      }

      if (args.action !== 'start') throw new Error('Unknown tunnel action.')
      const record = await requireHost(args.host)
      allow(record, 'tunnel', !exec.restore && 'agent')
      const forwards = Array.isArray(args.forwards)
        ? args.forwards
        : (typeof args.forwards === 'string' && args.forwards.length > 0 ? [args.forwards] : [])
      if (forwards.length === 0) {
        throw new Error('forwards is required when action=start, e.g. ["18787:127.0.0.1:8787"].')
      }
      checkForwards(forwards)
      const notes = []
      let policy = {}
      const effectiveShell = pickShell(record.shell, args.shell)
      const connection = await connectionFor(record, normalizeTimeout(args.timeoutMs), args.bindAddress, undefined, false, !exec.restore)

      // 先读 sshd 的转发策略。AllowTcpForwarding no 时现在就把「改什么、怎么改」说清楚，
      // 而不是等 ssh 打出 administratively prohibited 再让模型猜。
      if (!record.access?.denied.includes('command') && !connection.manualAuth && shellKind(effectiveShell) === 'posix') {
        const probe = await withHostLock(record.alias, () => runRemote({
          ...connection,
          command: buildSshdProbeCommand(),
          shell: args.shell,
          signal: exec.signal,
        }), exec.signal)
        if (probe.exitCode === 0 && typeof probe.stdout === 'string' && probe.stdout.trim().length > 0) {
          const forwarding = parseSshdForwarding(probe.stdout)
          policy = { ...forwarding, user: record.username }
          await vault.patch(record.alias, {
            probe: {
              ...(record.probe ?? {}),
              at: new Date().toISOString(),
              forwarding: {
                allowTcpForwarding: forwarding.allowTcpForwarding,
                permitOpen: forwarding.permitOpen,
                source: forwarding.source,
              },
            },
          })
        } else {
          notes.push(t('tunnel.probeUnavailable'))
        }
      }

      notes.push(...checkForwards(forwards, policy))
      exec.signal?.throwIfAborted()
      if (vault.locked) throw new Error(t('vault.masterPasswordMissing'))
      const persistentId = exec.restore?.id ?? exec.resumeId ?? (args.persist === true ? crypto.randomUUID() : undefined)
      let started
      try {
        started = await tunnelManager.start({
          persistentId,
          ...connection,
          forwards,
          label: record.alias,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        // sshd 拒绝转发时 ssh 只给一行 administratively prohibited；把它和「该改哪里」绑在一起。
        const extra = /administratively prohibited/i.test(message) ? [t('tunnel.adminProhibited')] : []
        throw new Error(withDiagnostics(message, [...extra, ...notes]))
      }
      if (vault.locked || exec.signal?.aborted) {
        await tunnelManager.stop({ id: started.id })
        throw new Error('Tunnel startup cancelled.')
      }
      if (args.persist === true || exec.restore) {
        const saved = exec.restore ?? { id: persistentId, alias: record.alias, forwards, bindAddress: args.bindAddress, shell: args.shell }
        try {
          if (!exec.restore) await vault.saveTunnel(saved, saved.id)
          savedTunnels.set(started.id, saved)
        } catch (error) {
          await tunnelManager.stop({ id: started.id })
          throw error
        }
      }
      return [
        t('tunnel.started', { id: started.id, summary: started.forwards.join(', ') }),
        ...started.localUrls.map((url) => `  ${url}`),
        ...notes,
      ].join('\n')
    },
  }
  const tunnelTool = registerTool({
    ...tunnelSpec,
    execute: async (args, exec) => {
      if (!['start', 'resume', 'stop'].includes(args.action)) return tunnelSpec.execute(args, exec)
      const alias = args.action === 'start' ? args.host
        : savedTunnels.get(args.id)?.alias ?? tunnelManager.list().find((item) => item.id === args.id)?.label
          ?? (await vault.listTunnels({ paused: true })).find((item) => item.id === args.id)?.alias
      const result = await audit.track('ssh_tunnel', typeof alias === 'string' ? alias : undefined, exec.restore ? 'restore' : args.action, exec.agent?.id, async () => {
        const text = await tunnelSpec.execute(args, exec)
        return { text, exitCode: args.action === 'stop' && text.includes('not found.') ? 1 : 0 }
      })
      return result.text
    },
  })
  ctx.effect(() => ctx.tools.register(tunnelTool))
  const restoreTunnels = async (signal) => {
    for (const saved of await vault.listTunnels()) {
      if (signal.aborted) break
      try {
        await tunnelTool.execute({ action: 'start', host: saved.alias, forwards: saved.forwards,
          bindAddress: saved.bindAddress, shell: saved.shell }, { restore: saved, signal })
      } catch (error) {
        if (!signal.aborted) savedTunnels.set(saved.id, { ...saved, error: error.message })
      }
    }
  }
  const restoration = new AbortController()
  const restoreSaved = () => {
    restoreTunnels(restoration.signal).catch((error) => {
      if (!vault.locked) diagnostics.error('tunnel:restore', error)
    })
  }
  ctx.effect(() => {
    restoreSaved()
    return () => restoration.abort()
  }, 'ssh-vault: restore saved tunnels')

  /**
   * 一次连接自检，供设置界面的「测试连接」、卡片自动体检与对话里的 `/ssh` 复用。
   * @param alias - 主机别名。
   * @param timeoutMs - 可选超时；设置页体检会传入一个短值，避免一台不通的主机挂很久。
   * @param refreshOs - 手动测试刷新系统信息，自动体检可复用缓存。
   * @returns 归一化的探测结果。
   */
  const probeHost = async (alias, timeoutMs, refreshOs = true) => {
    let revision
    const remember = (ok, reason) => rememberTest(alias, revision, ok, refreshOs ? 'test' : 'batch', reason)
    try {
      const record = await requireHost(alias)
      allow(record, 'command')
      if (!refreshOs && record.vmLink) return { ok: false, detail: t('compat.error.linked'), notes: [] }
      revision = vmRevision(record)
      const connection = await connectionFor(record, normalizeTimeout(timeoutMs), undefined)
      const cached = cachedRemoteOs(record)
      const detectOs = refreshOs || !record.detectedOs || !cached
      const command = probeCommand(record.shell, { detectOs })
      const result = await withHostLock(record.alias, () => runRemote({ ...connection, command }))
      const { parsed, reason, detail: advice } = checkProbe(result, cached)
      if (parsed) {
        const detectedOs = (detectOs && parsed.detectedOs) || cached
        if (detectedOs) parsed.facts.os = detectedOs.prettyName
        const detail = Object.entries(parsed.facts).filter(([, value]) => value)
          .map(([key, value]) => `${key}: ${value}`).join('\n')
        const notes = [...(result.notes ?? [])]
        if (detectOs && detectedOs && (detectedOs.icon !== record.detectedOs?.icon
          || detectedOs.prettyName !== record.detectedOs?.prettyName)) {
          // 仅修改检测字段，目标已变、锁库或落盘失败都不应使成功的连接变红。
          const saved = await vault.patch(alias, { detectedOs }, record).catch(() => undefined)
          if (saved) revision = vmRevision(saved)
          if (!saved) notes.push(t('probe.metaNotSaved', { alias }))
        }
        remember(true)
        return { ok: true, detail, detectedOs, notes, exitCode: 0 }
      }
      remember(false, reason)
      return {
        ok: false,
        // 超时常常意味着"主机活着但 SSH 端口不通"或"地址变了"，而不是命令本身失败；
        // 退回一句 (no output) 会把这个区别抹掉，让人以为是插件的问题。
        detail: [advice, (result.stderr ?? '').trim() || (result.timedOut === true
          ? t('probe.timeoutDetail', { ms: normalizeTimeout(timeoutMs) })
          : '')].filter(Boolean).join('\n') || '(no output)',
        notes: (result.notes ?? []).filter(note => note !== advice),
        exitCode: result.exitCode,
      }
    } catch (error) {
      remember(false)
      return {
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
        notes: [],
        exitCode: null,
      }
    }
  }

  try {
    ctx.provide?.('sshVaultObservation', observation({
      vault, observations, tunnelManager, savedTunnels, terminals: () => interactive?.counts(),
    }))
  } catch { /* optional on older hosts */ }

  // —— 连通性缓存 ——
  //
  // 一次探测要真连 SSH，不能在用户敲命令时现测。缓存结果、后台定期刷新，
  // `/ssh` 的输入提示与无参输出都读这份缓存。
  /** alias -> { ok, at } */
  const healthCache = new Map()
  /** 后台体检间隔。 */
  const HEALTH_REFRESH_MS = 5 * 60 * 1000
  /** `/hosts` 里分号后那条命令的超时——它可能是 apt upgrade 这类长活。 */
  const HOSTS_COMMAND_TIMEOUT_MS = 120000
  /** `/hosts` 单台主机最多回显多少行输出，防止一条命令刷满整段对话。 */
  const HOSTS_OUTPUT_MAX_LINES = 40
  /**
   * 无参 `/hosts` 的探测超时，比设置页的 15 秒紧得多。
   *
   * 无参调用是在对话里等结果的，用户能容忍的等待只有几秒；并行探测之下总耗时约等于这个
   * 值而不是「台数 × 超时」。探不完的主机按离线处理，重新执行即可再测一次。
   */
  const HOSTS_LIST_PROBE_TIMEOUT_MS = 4000
  /**
   * 生成一条分节标记，形如 `─── 连接状态:ok ───`。
   *
   * Client 端按这些标记把一次 `/hosts` 拆成两张卡片，并**各自**判断该亮绿还是红——
   * 「连上了没有」和「命令跑成功没有」是两个独立的事实，混用一个标志会让连通的卡片
   * 因为命令失败而变红。段名走 `t()`，所以切换界面语言后卡片标题也跟着变。
   *
   * @param title - 段名。
   * @param failed - 该段是否有失败。
   * @returns 标记行。
   */
  const sectionMark = (title, failed) => `─── ${title}:${failed ? 'fail' : 'ok'} ───`

  /**
   * 体检全部主机并写入缓存。
   *
   * 各主机之间**并行**探测：`withHostLock` 是按别名的，不同主机本来就互不相干，串行只会
   * 让总耗时变成「台数 × 超时」。真正需要串行的是同一台主机上的连接，那里由锁保证。
   *
   * @param timeoutMs - 单台探测超时；默认沿用设置页的宽松值。
   * @returns 是否拿到了结果。
   */
  const refreshHealth = async (timeoutMs = SETTINGS_PROBE_TIMEOUT_MS) => {
    try {
      const hosts = await vault.list()
      const byAlias = new Map(hosts.map((h) => [h.alias, h]))
      await Promise.all(hosts.map(async (host) => {
        if (manualProbe(host, byAlias)) { healthCache.delete(host.alias); return }
        const result = await probeHost(host.alias, timeoutMs, false)
        healthCache.set(host.alias, { ok: result.ok === true, at: Date.now() })
      }))
      const live = new Set(hosts.map((host) => host.alias))
      for (const alias of [...healthCache.keys()]) {
        if (!live.has(alias)) healthCache.delete(alias)
      }
      return true
    } catch {
      return false
    }
  }

  const connect = async (source, alias, operation, model = false) => {
    const record = await (source === 'host' ? requireHost(alias) : requireSite(alias))
    allowFiles(record, operation, model)
    const sftp = source === 'host' || record.protocol === 'sftp'
    const run = sftp
      ? sftpRunner(await connectionFor(record, defaultTimeoutMs, undefined, undefined, false, model), config.sftpExecutable ?? 'sftp')
      : options => runSiteOperation({ ...options, site: record })
    const revalidate = async () => {
      const next = await (source === 'host' ? requireHost(alias) : requireSite(alias))
      if (JSON.stringify(next) !== JSON.stringify(record)) throw new Error('Connection changed. Refresh first.')
    }
    return { record, sftp, run, revalidate }
  }
  transfers = createTransfers({ vault, tasks, connect, lock: withHostLock, audit,
    authorize: async cp => {
      const record = await (cp.source === 'host' ? requireHost(cp.alias) : requireSite(cp.alias))
      allowFiles(record, cp.upload ? 'upload' : 'download')
      return record
    } })
  const remoteFiles = createRemoteFiles({
    connect, transfers, lock: withHostLock, workspace: workspaces.prepare, audit, tasks, timeoutMs: normalizeTimeout(defaultTimeoutMs),
  })
  const workspaceFiles = createWorkspaceFiles(workspaces, remoteFiles)
  ctx.effect(() => ctx.tools.register(registerTool(workspaceFiles.tool)))

  // —— 设置界面的管理接口：口令经 HTTP body 提交，不进入会话日志 ——
  ctx.inject(['webServer'], (webCtx) => {
    interactive = interactiveTerminals({
      vault, tasks, audit,
      provider: peer => config.embeddedTerminal !== false && (peer
        ? peer.principal?.kind === 'owner' && !peer.signal?.aborted
        : typeof ctx.get('connection')?.requestRejection === 'function')
        ? ctx.get('subprocess') : undefined,
      connect: async (alias, interactiveAuth) => {
        const record = await requireHost(alias)
        allow(record, 'terminal')
        const connection = await connectionFor(record, 0, undefined, undefined, interactiveAuth)
        return { ...connection, interactiveAuth }
      },
    })
    webCtx.effect(() => () => interactive.closeAll(), 'ssh-vault: close embedded terminals')
    const api = createVaultApi({
      remoteFiles, fileRequests, remoteFolders: workspaces.list, tasks, transfers, interactive, workspaceFiles,
      onAccess: () => workspaces.clear(),
      vault,
      vaultDir,
      audit,
      identity,
      manageKey,
      terminal: config.localTerminal === true ? async (alias, interactiveAuth) => {
        const record = await requireHost(alias)
        allow(record, 'terminal')
        const connection = await connectionFor(record, 0, undefined, undefined, interactiveAuth)
        return openTerminal({ ...connection, interactiveAuth })
      } : undefined,
      onUnlock: restoreSaved,
      progress: (body) => live.read(body),
      probe: probeHost,
      probeSite,
      diagnostics,
      logger: diagnostics.logger,
      vmCompat, vmLinks,
      // 这条路由能读写凭据与私钥，必须和 /api 一样过宿主的 Connection 信任栅栏：
      // Host/Origin 校验（防 DNS rebinding / 跨站调用）+ 浏览器登录认证。
      // connection 服务缺失时（非 Web 组合）退回放行，由宿主自身的鉴权层兜底。
      requestRejection: (req) => ctx.get('connection')?.requestRejection?.(req),
    })
    webCtx.effect(() => webCtx.webServer.register({ kind: 'prefix', path: API_PREFIX, auth: 'required', handler: api }))
  })

  // —— 对话里的 `/ssh <别名>` 快捷调用 ——
  ctx.inject(['commands'], (cmdCtx) => {
    /** 当前 `/hosts` 的注销句柄。 */
    let disposeHostsCommand

    /**
     * `/hosts` 的命令定义。
     *
     * 做成工厂函数是为了语言切换时能拿到新文案：`description` 与 `input.hint` 都是注册时捕获的
     * 静态字符串（`CommandInputDescriptor` 没有 thunk 形态），要跟着界面语言走只能重新注册。
     *
     * 历史教训：早先版本按体检结果**定时**重注册，用户正输入参数时定义被换掉，输入框失去
     * 命令上下文（退格失灵，只能重启界面）。所以这里**只在 locale 真的变化时**重注册一次——
     * 那发生在设置页切语言的那一刻，输入框里没有进行中的命令。
     *
     * 代价不变：hint 里放不下在线主机的动态列表，因此无参执行时才列出来。
     *
     * 命令名用 `hosts` 而不是 `ssh`：输入框是 Lexical 编辑器，普通文本节点仍受浏览器拼写
     * 检查约束，`ssh` 会被标红，而 `hosts` 是词典里的词。
     */
    const hostsCommandDefinition = () => ({
      name: 'hosts',
      description: t('hosts.description'),
      input: { hint: t('hosts.hint') },
      handler: async (invocation) => {
        // 格式：`/hosts 别名[,别名][; shell 命令]`。
        // 分号之前是主机选择器；分号之后**如果是 shell 命令**就在每台可达主机上执行。
        // 中英文标点都认：中文输入法下打出来的是全角「，」和「；」。
        const segments = invocation.rawInput.split(/[;；]/)
        const names = segments[0].split(/[,，]/).map((part) => part.trim()).filter((part) => part.length > 0)
        // 命令里若还有分号，原样拼回去，只把第一个分号当作分隔。
        const remoteCommand = segments.slice(1).join(';').trim()
        const usage = t('hosts.usage')
        try {
          // 分号后不一定是命令。命令 handler 的产出不会回流给模型，所以这里**不能**把
          // 一句中文当 shell 命令硬跑——那只会得到一条看不懂的语法错误。识别出来就停下，
          // 把话交还给用户，让它在下一轮以自然语言发给模型。
          if (remoteCommand.length > 0 && looksLikeNaturalLanguage(remoteCommand)) {
            return {
              kind: 'success',
              text: t('hosts.notNatural', {
                text: remoteCommand,
                alias: names.length > 0 ? names.join(',') : t('hosts.aliasPlaceholder'),
              }),
            }
          }
          if (names.length === 0 && remoteCommand.length === 0) {
            const hosts = await vault.list()
            if (hosts.length === 0) {
              return { kind: 'success', text: t('hosts.vaultEmpty') }
            }
            // 还没有体检结果就现测一遍；已有结果就直接用，别让无参调用白等一轮探测。
            // 这里刻意用短超时：这是对话里等结果的地方，不能让 5 台不可达主机把总耗时
            // 拉成 75 秒——那在界面上就是「输入了回车但没有任何反应」。
            if (healthCache.size === 0) await refreshHealth(HOSTS_LIST_PROBE_TIMEOUT_MS)
            const online = []
            const offline = []
            for (const record of hosts) {
              const line = t('hosts.listLine', {
                alias: record.alias,
                host: maskHost(record.host),
                port: record.port,
                user: maskUser(record.username),
                auth: record.auth?.type ?? 'agent',
              })
              const entry = healthCache.get(record.alias)
              if (entry !== undefined && entry.ok === true) online.push(line)
              else offline.push(line)
            }
            // 状态只由标题行的圆点表达，正文保持纯文本——emoji 色点和终端卡片上的实心圆点
            // 并排出现时，前者明显更丑，也重复表达了同一件事。
            const sections = [online.length > 0
              ? `${t('hosts.onlineCount', { n: online.length })}\n${online.join('\n')}`
              : t('hosts.noReachable')]
            if (offline.length > 0) sections.push(`${t('hosts.offlineCount', { n: offline.length })}\n${offline.join('\n')}`)
            sections.push(usage)
            return { kind: offline.length > 0 ? 'error' : 'success', text: sections.join('\n\n') }
          }
          if (names.length === 0) {
            return { kind: 'error', text: t('hosts.needHostWithUsage', { head: t('hosts.needHost'), usage }) }
          }

          // 先剔掉不存在的别名，免得把「找不到」混进连接失败里。
          const known = new Set((await vault.list()).map((host) => host.alias))
          const unknown = names.filter((alias) => !known.has(alias))
          // 探测与命令执行分两段输出，各自带一个状态标记：对话里渲染成两张卡片，
          // 「连上了没有」和「命令跑了什么」不但分开显示，也各自亮各自的灯。
          const probeLines = []
          const execLines = []
          let probeFailed = false
          let execFailed = false
          for (const alias of names) {
            if (!known.has(alias)) continue
            const probe = await probeHost(alias, SETTINGS_PROBE_TIMEOUT_MS)
            healthCache.set(alias, { ok: probe.ok === true, at: Date.now() })
            if (!probe.ok) {
              probeFailed = true
              probeLines.push(`${alias} — ${probe.detail.split('\n')[0].trim() || t('hosts.probeFailed')}`)
              continue
            }
            // 多行 facts 压成一行：一台机器不该把整段对话撑满。
            const facts = probe.detail.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
            probeLines.push(`${alias}${facts.length > 0 ? ` — ${facts.join(' · ')}` : ''}`)
            if (remoteCommand.length === 0) continue

            execLines.push(`${alias}  $ ${remoteCommand}`)
            const record = await requireHost(alias)
            // 命令以 sudo 开头就预置 sudo 缓存：否则非交互 SSH 下会干等密码直到超时。
            allow(record, 'command')
            let sudoPassword
            if (/^\s*sudo(\s|$)/.test(remoteCommand) && shellKind(record.shell) === 'posix') {
              allow(record, 'sudo')
              const resolved = await resolveSudoPassword(record)
              sudoPassword = resolved.value
            }
            const connection = await connectionFor(record, normalizeTimeout(HOSTS_COMMAND_TIMEOUT_MS), undefined)
            const run = await withHostLock(alias, () => runRemote({ ...connection, command: remoteCommand, sudoPassword }))
            const output = [run.stdout, run.stderr]
              .filter((part) => typeof part === 'string' && part.trim().length > 0)
              .join('\n')
              .trim()
            if (output.length > 0) {
              const clipped = output.split('\n').slice(0, HOSTS_OUTPUT_MAX_LINES)
              execLines.push(clipped.map((line) => `  ${line}`).join('\n'))
              if (output.split('\n').length > HOSTS_OUTPUT_MAX_LINES) execLines.push(`  ${t('hosts.outputTruncated')}`)
            }
            if (run.timedOut === true) {
              execFailed = true
              execLines.push(`  ${t('hosts.timeout', { ms: HOSTS_COMMAND_TIMEOUT_MS })}`)
            } else if (run.exitCode !== 0 && run.exitCode !== null) {
              execFailed = true
              execLines.push(`  [exit ${run.exitCode}]`)
            }
          }
          if (unknown.length > 0) {
            probeFailed = true
            probeLines.push(t('hosts.unknownWithUsage', {
              list: unknown.join(t('hosts.listSeparator')),
              usage,
            }))
          }
          const sections = [`${sectionMark(t('hosts.probeSection'), probeFailed)}\n${probeLines.join('\n')}`]
          if (execLines.length > 0) {
            sections.push(`${sectionMark(t('hosts.execSection'), execFailed)}\n${execLines.join('\n')}`)
          }
          // 整体成败仍交给 kind（会话卡片以外的通用呈现会用到），但两张卡片各自按分段标记亮灯。
          return { kind: probeFailed || execFailed ? 'error' : 'success', text: sections.join('\n\n') }
        } catch (error) {
          diagnostics.error('command:hosts', error)
          return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
        }
      },
    })

    /** 注册（或按当前语言重新注册）`/hosts`。 */
    const registerHostsCommand = () => {
      disposeHostsCommand?.()
      disposeHostsCommand = cmdCtx.commands.register(hostsCommandDefinition())
    }
    registerHostsCommand()

    // 语言切换后换一份定义，让 `/` 菜单里的说明与输入提示立刻跟着换语言。
    // 命令定义的生命周期归这个 effect 管；体检定时器只管缓存，不碰命令定义。
    cmdCtx.effect(() => {
      const off = onLocaleChange(() => registerHostsCommand())
      return () => {
        off()
        disposeHostsCommand?.()
      }
    }, 'ssh-vault: localized command definition')

    // 后台只刷新连通性缓存，不动命令定义。
    cmdCtx.effect(() => {
      let stopped = false
      const tick = async () => {
        if (stopped || config.idleLockMs > 0 || vault.locked) return
        await refreshHealth()
      }
      // 首次延后几秒：别让插件激活时的启动过程被一串 SSH 握手拖住。
      const warmup = setTimeout(tick, 3000)
      const timer = setInterval(tick, HEALTH_REFRESH_MS)
      return () => {
        stopped = true
        clearTimeout(warmup)
        clearInterval(timer)
      }
    })
  })
}

/**
 * 读取保险库当前的数据密钥保护方式，用于在结果里说明安全边界。
 * @param vault - 保险库实例。
 * @returns 保护方式名称。
 */
async function vaultKeyMode(vault) {
  try {
    await vault.list()
    return vault.keyMode ?? 'unknown'
  } catch {
    return 'unavailable'
  }
}
