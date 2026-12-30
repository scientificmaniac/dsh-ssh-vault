/**
 * 设置界面的 HTTP API —— 让 Web 设置页能够管理保险库。
 *
 * 这条通道与模型面向的 `ssh_hosts` 工具有两点本质差别，也正是它的价值所在：
 *
 * 1. 口令经 HTTP body 提交，**不进入会话日志**；工具参数则会。
 * 2. 私钥可以整份上传，由 Host 写进保险库目录并收紧权限，用户不必自己处理文件 ACL。
 *
 * 路由挂在 Web 服务器的 `/ssh-vault/` 前缀下，客户端用同源、document-relative 的
 * `fetch('ssh-vault/list', ...)` 提交 JSON，响应统一是 `{ ok, value }` / `{ ok, error }`。
 *
 * @module dsh-ssh-vault/vault-api
 */

import { certificateOption, exportConfig, externalAuth, hostOptions, manualProbe } from './hosts.js'
import { cachedRemoteOs, osIcons } from './remote-os.js'
import { hardenFilePermissions, resetFilePermissions } from './key-acl.js'
import { securityView, policy } from './access.js'
export { hardenFilePermissions, resetFilePermissions }
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { learnLocaleFromHeader, t } from './i18n.js'
import { DEFAULT_PORTS, normalizeFtpsMode, normalizeProtocol } from './ftp.js'
import { maskHost, maskUser } from './vault.js'
import { vmRevision } from './vm-links.js'

/**
 * 路由前缀。
 *
 * **不要带尾斜杠**：Web 服务器的 `kind: 'prefix'` 按「`path` 或 `path + '/'`」匹配，
 * 注册 `/ssh-vault/` 时 `/ssh-vault/list` 两者都不命中，请求会落到 fallback 而不是这里。
 * 官方插件注册的是 `/git`，这里与它保持一致。
 */
export const API_PREFIX = '/ssh-vault'
/** 请求体上限：私钥经 base64 上传，留出足够余量。 */
const MAX_BODY_BYTES = 512 * 1024
/** 私钥副本的存放子目录。 */
const KEYS_DIR = 'keys'
/**
 * 设置页自动体检的超时。
 *
 * 卡片一出来就会各自摸一次连接，用默认的两分钟会让一台不通的主机把整个页面拖成"一直转圈"。
 * 八秒足够越过一次正常握手，也短到能接受。
 */
export const SETTINGS_PROBE_TIMEOUT_MS = 15000

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
}

/**
 * 写一个 JSON 响应。
 * @param res - HTTP 响应对象。
 * @param status - 状态码。
 * @param body - 可序列化的响应体。
 */
function writeJson(res, status, body) {
  res.writeHead(status, JSON_HEADERS)
  res.end(JSON.stringify(body))
}

/** 写一个成功 envelope。 */
const ok = (res, value) => writeJson(res, 200, { ok: true, value })

/**
 * 写一个失败 envelope。
 *
 * `details` 是可选的机器可读补充（冲突的候选别名、可用字段等）。它只出现在失败分支，
 * 老客户端只看 `error.message` 也仍然能工作，因此这是纯增量扩展。
 *
 * @param res - 响应对象。
 * @param code - 错误码。
 * @param message - 已本地化的消息。
 * @param status - HTTP 状态码。
 * @param details - 可选附加信息。
 */
const fail = (res, code, message, status = 200, details) => writeJson(res, status, {
  ok: false,
  error: { code, message, ...(details === undefined ? {} : { details }) },
})

/**
 * 读取有界的 JSON 请求体。
 * @param req - HTTP 请求对象。
 * @returns 解析后的对象；为空、超限或非法 JSON 时返回 `undefined`。
 */
async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      req.destroy()
      return undefined
    }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim().length === 0) return {}
  try {
    const parsed = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * 插件版本。**故意不缓存**：这个字段的唯一用途就是让设置页显示「当前跑的是哪一版代码」，
 * 一个滞后的版本号比没有更糟。package.json 很小，每次列主机时读一次的开销可以忽略。
 * @returns 版本号，读取失败时为 `unknown`。
 */
async function pluginVersion() {
  try {
    return JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * 把一条主机记录整理成设置界面需要的形状（地址与账号脱敏，永不返回口令）。
 * @param record - 保险库中的主机记录。
 * @returns 可安全送到浏览器的视图对象。
 */
function hostView(record) {
  return {
    security: securityView(record),
    alias: record.alias,
    ...(record.vmLink ? { vmLinked: true, vmRevision: vmRevision(record) } : {}),
    ...(record.pendingRotation ? { pendingCleanup: true } : {}),
    host: maskHost(record.host),
    port: record.port,
    username: maskUser(record.username),
    ...hostOptions(record),
    authType: record.auth?.type ?? 'agent',
    shell: record.shell ?? 'bash',
    osIcon: osIcons.has(record.osIcon) ? record.osIcon : 'auto',
    detectedOs: cachedRemoteOs(record),
    description: record.description ?? '',
    tags: Array.isArray(record.tags) ? record.tags : [],
    bindAddress: record.bindAddress ?? '',
    credentialRef: record.credentialRef ?? '',
    certificatePath: record.auth?.certificatePath ?? '',
    privateKeyPath: record.auth?.type === 'key' ? record.auth.privateKeyPath : '',
    hasPassword: record.auth?.type === 'password' && typeof record.auth.password === 'string' && record.auth.password.length > 0,
    hasSudoPassword: typeof record.sudoPassword === 'string' && record.sudoPassword.length > 0,
    updatedAt: record.updatedAt ?? '',
  }
}

/**
 * 把一条 FTP 站点记录整理成设置界面需要的形状（地址与账号脱敏，永不返回口令）。
 *
 * 与 {@link hostView} 保持同样的字段风格，界面层因此可以复用同一套渲染思路。
 *
 * @param record - 保险库中的站点记录。
 * @returns 可安全送到浏览器的视图对象。
 */
function siteView(record) {
  return {
    security: securityView(record),
    alias: record.alias,
    host: maskHost(record.host),
    port: Number.isInteger(record.port) ? record.port : 0,
    username: maskUser(record.username),
    protocol: record.protocol ?? 'ftp',
    ftpsMode: record.ftpsMode ?? '',
    rootPath: record.rootPath ?? '',
    authType: record.auth?.type ?? 'password',
    certificatePath: record.auth?.certificatePath ?? '',
    privateKeyPath: record.auth?.type === 'key' ? record.auth.privateKeyPath : '',
    hasPassword: record.auth?.type === 'password' && typeof record.auth.password === 'string' && record.auth.password.length > 0,
    hasPassphrase: record.auth?.type === 'key' && typeof record.auth.passphrase === 'string' && record.auth.passphrase.length > 0,
    credentialRef: record.credentialRef ?? '',
    insecure: record.insecure === true,
    caCert: record.caCert ?? '',
    bindAddress: record.bindAddress ?? '',
    description: record.description ?? '',
    tags: Array.isArray(record.tags) ? record.tags : [],
    updatedAt: record.updatedAt ?? '',
  }
}

/**
 * 取某协议的默认端口（表单留空时用）。
 * @param protocol - 已归一化的协议。
 * @param ftpsMode - FTPS 的 TLS 形态。
 * @returns 端口号。
 */
function defaultPortFor(protocol, ftpsMode) {
  if (protocol === 'ftps') return DEFAULT_PORTS[`ftps:${ftpsMode ?? 'explicit'}`]
  return DEFAULT_PORTS[protocol] ?? 21
}

/**
 * 用系统文件管理器打开一个目录。
 *
 * 只被内部以插件自己的 `vaultDir` 调用，**从不接受请求方传入的路径**——否则这就成了
 * 一个「按需启动本机程序」的接口。
 *
 * @param target - 要打开的目录。
 */
function defaultOpenFolder(target) {
  const [command, args] = process.platform === 'win32'
    ? ['explorer.exe', [target]]
    : process.platform === 'darwin'
      ? ['open', [target]]
      : ['xdg-open', [target]]
  return new Promise((resolve, reject) => {
    // 用 spawn 而不是 execFile：文件管理器是 GUI 程序，没有理由等它退出，
    // 而 explorer.exe 又可能长期驻留——等下去只会把这条请求挂住。
    const child = spawn(command, args, { detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/**
 * 构造路由处理器。
 *
 * @param options - 依赖注入。
 * @param options.vault - 保险库实例。
 * @param options.vaultDir - 保险库目录（私钥副本落在其下的 keys/）。
 * @param options.probe - 连接自检回调 `(alias, timeoutMs, refreshOs) => Promise<{ ok, detail, notes, detectedOs }>`。
 * @param options.openFolder - 打开目录的实现，默认交给系统文件管理器；测试可替换。
 * @param options.requestRejection - 可选：把请求交给宿主的 Connection 信任栅栏
 *   （Host/Origin 校验 + 浏览器认证），返回 401 / 403 / undefined。
 * @param options.diagnostics - 可选的诊断日志：设置页可以开关它、读最近条目、清空。
 * @param options.logger - 可选日志接口。
 * @param options.vmCompat - 可选的虚拟机兼容层（`dsh-vm-control`）。缺席时
 *   `vmStatus` / `vmImport` 返回明确的不可用错误，其余动作完全不受影响。
 * @returns `(req, res) => Promise<void>` 形式的处理器。
 */
export function createVaultApi({ onAccess, remoteFiles, fileRequests, remoteFolders, tasks, transfers, interactive, workspaceFiles, vault, vaultDir, audit, progress, identity, manageKey, terminal, onUnlock, probe, probeSite, openFolder, requestRejection, logger, diagnostics, vmCompat, vmLinks }) {
  /**
   * 保存一条主机记录。
   * @param body - 浏览器提交的表单数据。
   * @returns 面向浏览器的结果。
   */
  const saveHost = async (body, vmSignal) => {
    // vmCreate is create-only, never a credential merge. It is only used by
    // the vault's own editor, without uploads or any pre-commit file writes.
    if (vmSignal && (body.renameFrom || body.privateKeyFile || body.sudoPassword || body.credentialRef || body.jump ||
        body.hostKeyPolicy !== 'strict' || !body.vm || body.confirm !== true)) {
      return { code: 'invalid', error: t('vmLink.invalid') }
    }
    const alias = typeof body.alias === 'string' ? body.alias.trim() : ''
    if (alias.length === 0) return { error: t('api.aliasRequired') }
    if (!/^[A-Za-z0-9._-]+$/.test(alias)) return { error: t('api.aliasInvalid') }

    // 改名：编辑表单会带上它开始编辑时的旧别名。凭据、私钥路径、备注都随记录一起搬过去。
    const renameFrom = typeof body.renameFrom === 'string' ? body.renameFrom.trim() : ''
    const sourceAlias = renameFrom.length > 0 && renameFrom !== alias ? renameFrom : alias
    const renaming = sourceAlias !== alias
    const existing = vmSignal ? undefined : await vault.get(sourceAlias)
    // A legacy one-shot import and a stale editor must never overwrite a linked record.
    if (!vmSignal && (existing?.vmLink || body.vmRevision !== undefined) &&
        (!existing?.vmLink || !renameFrom || body.vmRevision !== vmRevision(existing))) {
      return { code: 'stale', error: t('vmLink.stale') }
    }
    if (renaming) {
      if (existing === undefined) return { error: t('api.renameSourceMissing', { alias: sourceAlias }) }
      if ((await vault.get(alias)) !== undefined) return { error: t('api.aliasTaken', { alias }) }
    }

    const host = typeof body.host === 'string' ? body.host.trim() : ''
    const username = typeof body.username === 'string' ? body.username.trim() : ''
    if (host.length === 0) return { error: t('api.hostRequired') }
    if (username.length === 0) return { error: t('api.usernameRequired') }

    const port = Number.isFinite(body.port) ? Number(body.port) : 22
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: t('api.portInvalid') }

    const authType = body.authType ?? 'password'
    if (!['password', 'agent', 'key', ...externalAuth].includes(authType)) return { error: 'Invalid authType.' }
    const next = {
      ...(existing ?? {}),
      ...hostOptions(body),
      alias,
      host,
      port,
      username,
      shell: typeof body.shell === 'string' && body.shell.trim().length > 0 ? body.shell.trim() : 'bash',
      description: typeof body.description === 'string' ? body.description : '',
      tags: Array.isArray(body.tags) ? body.tags.filter((tag) => typeof tag === 'string' && tag.length > 0) : [],
      bindAddress: typeof body.bindAddress === 'string' ? body.bindAddress.trim() : '',
    }
    if (existing?.vmLink && body.confirmDetach !== true &&
        ['host', 'port', 'jump'].some(k => (existing[k] ?? '') !== (next[k] ?? ''))) {
      return { code: 'confirm', error: t('vmLink.confirm') }
    }
    if (body.osIcon === 'auto') delete next.osIcon
    else if (body.osIcon !== undefined) {
      if (!osIcons.has(body.osIcon)) return { error: t('api.invalidOsIcon') }
      next.osIcon = body.osIcon
    }

    if (authType === 'agent' || externalAuth.includes(authType)) {
      if (externalAuth.includes(authType)) next.hostKeyPolicy = 'strict'
      if (authType === 'keyboard-interactive' && next.jump) return { error: 'Keyboard-interactive requires a direct connection.' }
      next.auth = { type: authType }
      delete next.credentialRef
    } else if (authType === 'key') {
      let keyPath = typeof body.privateKeyPath === 'string' ? body.privateKeyPath.trim() : ''
      const certificate = certificateOption(body.certificatePath ?? (!body.privateKeyFile && existing?.auth?.privateKeyPath === keyPath ? existing.auth.certificatePath : undefined))
      const upload = body.privateKeyFile
      if (upload !== undefined && upload !== null) {
        if (typeof upload.base64 !== 'string' || upload.base64.length === 0) return { error: t('api.keyEmpty') }
        if (upload.base64.length > MAX_BODY_BYTES) return { error: t('api.keyTooLarge') }
        let bytes
        try {
          bytes = Buffer.from(upload.base64, 'base64')
        } catch {
          return { error: t('api.keyBadBase64') }
        }
        const text = bytes.toString('utf8')
        const head = text.slice(0, 8192)
        // 诊断顺序：公钥 → PuTTY → 根本不是密钥。越具体的结论越先给。
        if (/^(ssh-rsa|ssh-ed25519|ssh-dss|ecdsa-sha2-|sk-ssh-|sk-ecdsa-)/m.test(head.split(/\r?\n/, 1)[0] ?? '')) {
          return { error: t('api.keyPublic') }
        }
        if (/^PuTTY-User-Key-File-/m.test(head)) {
          return { error: t('api.keyPpk') }
        }
        // 要求真正的私钥封装头。只搜 "PRIVATE KEY" 字样不够——任意文本里出现这几个词就能混过去。
        if (!/^-----BEGIN (?:OPENSSH |RSA |DSA |EC |ENCRYPTED )?PRIVATE KEY-----/m.test(head)) {
          return { error: t('api.keyNotPrivate') }
        }
        const keyDir = path.join(vaultDir, KEYS_DIR)
        await mkdir(keyDir, { recursive: true })
        const target = path.join(keyDir, `${alias.replace(/[^A-Za-z0-9._-]/g, '_')}_id`)
        // 上一次上传留下的同名副本已被收紧成只读 ACL，直接覆盖会被拒；先恢复再写。
        await resetFilePermissions(target)
        await writeFile(target, bytes, { mode: 0o600 })
        const hardened = await hardenFilePermissions(target)
        keyPath = target
        logger?.info?.(`ssh-vault: 已把上传的私钥保存到 ${target}（权限收紧：${hardened ? '是' : '否'}）`)
      }
      if (keyPath.length === 0) return { error: t('api.keyRequired') }
      next.auth = {
        type: 'key',
        privateKeyPath: keyPath,
        ...certificate,
        ...(body.passphrase ? { passphrase: body.passphrase }
          : !upload && existing?.auth?.privateKeyPath === keyPath && existing.auth.passphrase
            ? { passphrase: existing.auth.passphrase } : {}),
      }
      delete next.credentialRef
    } else {
      const password = typeof body.password === 'string' ? body.password : ''
      if (password.length > 0) {
        next.auth = { type: 'password', password }
        delete next.credentialRef
      } else if (existing?.auth?.type === 'password' && typeof existing.auth.password === 'string' && existing.auth.password.length > 0) {
        // 留空表示沿用已保存的口令。
        next.auth = { type: 'password', password: existing.auth.password }
      } else if (body.credentialRef?.trim() || existing?.credentialRef) {
        next.auth = { type: 'password' }
      } else {
        return { error: t('api.passwordRequired') }
      }
    }

    if (typeof body.sudoPassword === 'string' && body.sudoPassword.length > 0) next.sudoPassword = body.sudoPassword
    if (authType === 'password' && typeof body.credentialRef === 'string' && body.credentialRef.trim().length > 0) next.credentialRef = body.credentialRef.trim()

    if (vmSignal) return vmLinks.run({
      action: 'create', key: body.vm.key, instance: body.vm.instance, revision: body.vm.revision, confirm: true,
    }, vmSignal, next)
    await vault.put(next, { expected: existing, ...(renaming ? { renameFrom: sourceAlias } : {}) })
    return { value: { alias, created: existing === undefined, renamedFrom: renaming ? sourceAlias : undefined } }
  }

  /**
   * 保存一条 FTP 站点记录。
   *
   * 与 {@link saveHost} 的区别全部来自协议：端口默认值随协议变（ftp/ftps 显式 21、
   * ftps 隐式 990、sftp 22），`ftpsMode` 只对 ftps 有意义，`insecure` / `caCert` 同理。
   * 「留空表示沿用已保存的口令」这条规则与主机一致——设置页不应该迫使用户每次重输。
   *
   * @param body - 浏览器提交的表单数据。
   * @returns 面向浏览器的结果。
   */
  const saveSite = async (body) => {
    const alias = typeof body.alias === 'string' ? body.alias.trim() : ''
    if (alias.length === 0) return { error: t('api.aliasRequired') }
    if (!/^[A-Za-z0-9._-]+$/.test(alias)) return { error: t('api.aliasInvalid') }

    const renameFrom = typeof body.renameFrom === 'string' ? body.renameFrom.trim() : ''
    const sourceAlias = renameFrom.length > 0 && renameFrom !== alias ? renameFrom : alias
    const renaming = sourceAlias !== alias
    const existing = await vault.getSite(sourceAlias)
    if (renaming) {
      if (existing === undefined) return { error: t('api.renameSourceMissing', { alias: sourceAlias }) }
      if ((await vault.getSite(alias)) !== undefined) return { error: t('api.aliasTaken', { alias }) }
    }

    const host = typeof body.host === 'string' ? body.host.trim() : ''
    const username = typeof body.username === 'string' ? body.username.trim() : ''
    if (host.length === 0) return { error: t('api.hostRequired') }
    if (username.length === 0) return { error: t('api.usernameRequired') }

    let protocol
    try {
      protocol = normalizeProtocol(body.protocol ?? existing?.protocol ?? 'ftp')
    } catch {
      return { error: t('api.siteProtocolInvalid') }
    }
    let ftpsMode
    try {
      ftpsMode = normalizeFtpsMode(body.ftpsMode ?? existing?.ftpsMode, protocol)
    } catch {
      return { error: t('api.siteFtpsModeInvalid') }
    }

    // 端口：表单里留空就按协议默认值走；显式填了才校验。
    const rawPort = body.port === '' || body.port === null || body.port === undefined ? undefined : Number(body.port)
    if (rawPort !== undefined && (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535)) {
      return { error: t('api.portInvalid') }
    }
    const port = rawPort ?? defaultPortFor(protocol, ftpsMode)

    // 可选字段的规则是「没提供 = 保留原值，提供空串 = 清空」。
    //
    // 不能写成「没提供就当空串」：编辑表单只提交它渲染出来的字段，任何一次
    // 不经过完整表单的保存（比如只改口令、只在脚本里改端口）都会把 rootPath
    // 悄悄抹掉——而 rootPath 决定的正是每个相对路径落在哪里，丢了它不会报错，
    // 只会让文件飞到服务器根目录去。
    const optionalText = (key, previous) => {
      const given = body[key]
      if (given === undefined || given === null) return previous
      const text = typeof given === 'string' ? given.trim() : ''
      return text.length > 0 ? text : undefined
    }
    const next = {
      ...(existing ?? {}),
      alias,
      host,
      port,
      username,
      protocol,
      description: typeof body.description === 'string' ? body.description : (existing?.description ?? ''),
      tags: Array.isArray(body.tags)
        ? body.tags.filter((tag) => typeof tag === 'string' && tag.length > 0)
        : (Array.isArray(existing?.tags) ? existing.tags : []),
      ...(protocol === 'ftps' ? { ftpsMode } : {}),
    }
    // insecure 是三态：true 打开、false 关闭（必须显式清掉旧值）、未提供则保留原值。
    // 不能只在 true 时写入：展开 existing 会把旧的 true 留下来，取消勾选后记录仍然「跳过证书校验」。
    if (protocol === 'ftps') {
      if (body.insecure === true) next.insecure = true
      else if (body.insecure === false) delete next.insecure
    }
    const rootPath = optionalText('rootPath', existing?.rootPath)
    if (rootPath !== undefined) next.rootPath = rootPath
    else delete next.rootPath
    const bindAddress = optionalText('bindAddress', existing?.bindAddress)
    if (bindAddress !== undefined) next.bindAddress = bindAddress
    else delete next.bindAddress
    const caCert = optionalText('caCert', existing?.caCert)
    if (protocol === 'ftps' && caCert !== undefined) next.caCert = caCert
    else delete next.caCert
    if (protocol !== 'ftps') {
      delete next.ftpsMode
      delete next.insecure
      delete next.caCert
    }

    const authType = body.authType ?? 'password'
    if (protocol === 'sftp' && authType === 'agent') {
      next.auth = { type: 'agent' }
      delete next.credentialRef
    } else if (protocol === 'sftp' && authType === 'key') {
      let keyPath = typeof body.privateKeyPath === 'string' ? body.privateKeyPath.trim() : ''
      const certificate = certificateOption(body.certificatePath ?? (!body.privateKeyFile && existing?.auth?.privateKeyPath === keyPath ? existing.auth.certificatePath : undefined))
      const upload = body.privateKeyFile
      if (upload !== undefined && upload !== null) {
        if (typeof upload.base64 !== 'string' || upload.base64.length === 0) return { error: t('api.keyEmpty') }
        if (upload.base64.length > MAX_BODY_BYTES) return { error: t('api.keyTooLarge') }
        let bytes
        try {
          bytes = Buffer.from(upload.base64, 'base64')
        } catch {
          return { error: t('api.keyBadBase64') }
        }
        const text = bytes.toString('utf8')
        const head = text.slice(0, 8192)
        if (/^(ssh-rsa|ssh-ed25519|ssh-dss|ecdsa-sha2-|sk-ssh-|sk-ecdsa-)/m.test(head.split(/\r?\n/, 1)[0] ?? '')) {
          return { error: t('api.keyPublic') }
        }
        if (/^PuTTY-User-Key-File-/m.test(head)) return { error: t('api.keyPpk') }
        if (!/^-----BEGIN (?:OPENSSH |RSA |DSA |EC |ENCRYPTED )?PRIVATE KEY-----/m.test(head)) {
          return { error: t('api.keyNotPrivate') }
        }
        const keyDir = path.join(vaultDir, KEYS_DIR)
        await mkdir(keyDir, { recursive: true })
        const target = path.join(keyDir, `${alias.replace(/[^A-Za-z0-9._-]/g, '_')}_sftp_id`)
        await resetFilePermissions(target)
        await writeFile(target, bytes, { mode: 0o600 })
        await hardenFilePermissions(target)
        keyPath = target
      }
      if (keyPath.length === 0) return { error: t('api.keyRequired') }
      next.auth = {
        type: 'key',
        privateKeyPath: keyPath,
        ...certificate,
        ...(body.passphrase ? { passphrase: body.passphrase }
          : !upload && existing?.auth?.privateKeyPath === keyPath && existing.auth.passphrase
            ? { passphrase: existing.auth.passphrase } : {}),
      }
      delete next.credentialRef
    } else {
      const password = typeof body.password === 'string' ? body.password : ''
      if (password.length > 0) {
        next.auth = { type: 'password', password }
        delete next.credentialRef
      } else if (existing?.auth?.type === 'password' && typeof existing.auth.password === 'string' && existing.auth.password.length > 0) {
        next.auth = { type: 'password', password: existing.auth.password }
      } else if (existing?.auth?.type === 'key' && protocol === 'sftp') {
        // 已存的是密钥认证、这次没改认证方式：保留原密钥配置，不要把记录降级成空口令。
        next.auth = existing.auth
      } else {
        return { error: t('api.passwordRequired') }
      }
      if (typeof body.credentialRef === 'string' && body.credentialRef.trim().length > 0) {
        next.credentialRef = body.credentialRef.trim()
      }
    }

    await vault.putSite(next, { renameFrom: renaming ? sourceAlias : undefined })
    return { value: { alias, created: existing === undefined, renamedFrom: renaming ? sourceAlias : undefined } }
  }

  /**
   * 分发一次 API 调用。
   * @param action - 路由末段。
   * @param body - 已解析的请求体。
   * @returns `{ value }` 或 `{ error }`。
   */
  const dispatch = async (action, body, peer) => {
    if (action === 'remoteFolders' && remoteFolders) return { value: await remoteFolders() }
    if (action === 'security') {
      const { source, alias, revision, confirm } = body
      if (confirm !== true || !['host', 'site'].includes(source) || typeof alias !== 'string') throw new Error('Confirmation required.')
      const host = source === 'host'
      const record = await (host ? vault.get(alias) : vault.getSite(alias))
      if (!record || securityView(record).revision !== revision) return { error: 'Connection changed. Refresh first.' }
      const access = policy(source, body)
      const options = { expected: record, access }
      const saved = await (host ? vault.put(record, options) : vault.putSite(record, options))
      onAccess?.()
      if (host && access.denied.includes('terminal')) await interactive?.closeAll(alias)
      if (access.denied.some(key => key === 'read' || key === 'write')) transfers?.pauseAll(source, alias)
      return { value: securityView(saved) }
    }
    if (action === 'terminal' && terminal && body.confirm === true) return { value: await terminal(body.alias, body.interactiveAuth === true) }
    if (action === 'identity' && identity) return { value: await identity(body) }
    if (action === 'manageKey' && manageKey) return { value: await manageKey(body) }
    if (action === 'progress' && progress) return { value: progress(body) }
    if (action === 'lockState') return { value: { locked: vault.locked === true } }
    if (action === 'lock') {
      await vault.lock()
      return { value: { locked: true } }
    }
    if (action === 'unlock') {
      await vault.unlock(body.password)
      onUnlock?.()
      return { value: { locked: false } }
    }
    if (action === 'exportConfig') {
      if (body.confirm !== true) return { error: 'Confirm export of unmasked addresses and usernames.' }
      return { value: exportConfig(await vault.list()) }
    }
    if (action === 'audit' && audit) {
      await vault.list()
      if (body.enabled !== undefined) await audit.setEnabled(body.enabled)
      const page = audit.enabled ? await audit.search(body) : { entries: [], total: 0, offset: 0 }
      return { value: { enabled: audit.enabled, ...page, warning: !!audit.writeFailed } }
    }
    if (action === 'importConfig') return { value: await vault.importConfig(body.text, body.confirm) }
    if (action === 'changePassword') {
      await vault.changePassword(body.password, body.nextPassword)
      return { value: true }
    }
    if (action === 'backup') {
      if (body.includeSecrets === true && body.confirm !== true) return { error: 'Confirm export of private keys first.' }
      return { value: await vault.backup(body.password, { includeSecrets: body.includeSecrets === true }) }
    }
    if (action === 'restore') {
      if (body.confirm !== true) return { error: 'Confirm the import first.' }
      return { value: await vault.restore(body.backup, body.password) }
    }
    if (action === 'list') {
      let hosts
      try { hosts = await vault.list() } catch (error) {
        if (!vault.locked) throw error
        return { value: { locked: true, hosts: [], sites: [], keyMode: 'passphrase', vaultDir, version: await pluginVersion() } }
      }
      // 站点表是后加的：`listSites` 不存在时退回空数组，而不是让整个列表请求失败。
      // 这条路径同时也被自定义/替身保险库使用（例如兼容层测试里的内存实现），
      // 一个可选能力的缺失不该连坐主机列表。
      const sites = typeof vault.listSites === 'function'
        ? await vault.listSites()
        : []
      // 兼容状态是**附加字段**：没有兼容层时干脆不出现，老客户端的形状不变。
      // 状态读取失败也绝不连坐列表本身——主机列表是最基础的能力。
      const hostMap = new Map(hosts.map((h) => [h.alias, h]))
      const vmControl = vmLinks?.available()
        ? { state: 'ready', lifecycle: true, enabled: true }
        : await vmCompat?.status().catch(() => ({ state: 'error', importReady: false, message: t('api.vmCompatUnavailable') }))
      return {
        value: {
          hosts: hosts.map((host) => ({ ...hostView(host), ...(manualProbe(host, hostMap) ? { manualProbe: true } : {}) })),
          terminal: !!terminal,
          embeddedTerminal: !!interactive?.available(peer),
          sites: sites.map(siteView),
          keyMode: vault.keyMode ?? 'unknown',
          vaultDir,
          version: await pluginVersion(),
          ...(vmControl === undefined ? {} : { vmControl }),
        },
      }
    }
    if (action === 'save') return saveHost(body)
    // —— FTP 站点：与主机共用同一条路由与同一套信任栅栏 ——
    if (action === 'saveSite') return saveSite(body)
    if (action === 'removeSite') {
      const alias = typeof body.alias === 'string' ? body.alias.trim() : ''
      if (alias.length === 0) return { error: t('api.removeAliasRequired') }
      const removed = await vault.removeSite(alias)
      return removed ? { value: { alias } } : { error: t('api.siteNotFound', { alias }) }
    }
    if (action === 'revealSite') {
      const alias = typeof body.alias === 'string' ? body.alias.trim() : ''
      const site = await vault.getSite(alias)
      if (site === undefined) return { error: t('api.siteNotFound', { alias }) }
      return {
        value: {
          alias,
          host: site.host,
          port: site.port,
          username: site.username,
          rootPath: site.rootPath ?? '',
        },
      }
    }
    if (action === 'testSite') {
      const alias = typeof body.alias === 'string' ? body.alias.trim() : ''
      if (alias.length === 0) return { error: t('api.removeAliasRequired') }
      if (probeSite === undefined) return { error: t('api.siteProbeUnavailable') }
      const site = await vault.getSite(alias)
      if (site === undefined) return { error: t('api.siteNotFound', { alias }) }
      return { value: await probeSite(alias, SETTINGS_PROBE_TIMEOUT_MS) }
    }
    if (action === 'vmStatus') {
      if (vmCompat === undefined) return { error: t('api.vmCompatUnavailable'), code: 'compat-disabled' }
      return { value: { ...await vmCompat.status({ refresh: body.refresh === true }), lifecycle: vmLinks?.available() === true } }
    }
    if (action === 'vmImport') {
      if (vmCompat === undefined) return { error: t('api.vmCompatUnavailable'), code: 'compat-disabled' }
      return vmCompat.importHost(body)
    }
    if (action === 'remove') {
      const alias = typeof body.alias === 'string' ? body.alias.trim() : ''
      if (alias.length === 0) return { error: t('api.removeAliasRequired') }
      const removed = await vault.remove(alias)
      return removed ? { value: { alias } } : { error: t('api.hostNotFound', { alias }) }
    }
    if (action === 'test') {
      const alias = typeof body.alias === 'string' ? body.alias.trim() : ''
      if (alias.length === 0) return { error: t('api.removeAliasRequired') }
      const record = await vault.get(alias)
      if (record === undefined) return { error: t('api.hostNotFound', { alias }) }
      const result = await probe(alias, SETTINGS_PROBE_TIMEOUT_MS, body.automatic !== true)
      return { value: result }
    }
    if (action === 'openVault') {
      // 路径来自插件自身，不接受请求体里的任何路径。
      try {
        await (openFolder ?? defaultOpenFolder)(vaultDir)
        return { value: { opened: true, path: vaultDir } }
      } catch (error) {
        return { error: t('api.openFolderFailed', { message: error instanceof Error ? error.message : String(error) }) }
      }
    }
    if (action === 'reveal') {
      const alias = typeof body.alias === 'string' ? body.alias.trim() : ''
      const record = await vault.get(alias)
      if (record === undefined) return { error: t('api.hostNotFound', { alias }) }
      return { value: { alias, host: record.host, port: record.port, username: record.username } }
    }
    if (action === 'diagnostics' || action === 'setDiagnostics' || action === 'clearDiagnostics' || action === 'openLogs') {
      if (diagnostics === undefined) return { error: t('api.diagnosticsUnavailable') }
      if (action === 'diagnostics') return { value: await diagnostics.status() }
      if (action === 'setDiagnostics') {
        // 只认显式的 true：`enabled: "false"` 这种表单值不该被当成开启。
        await diagnostics.setEnabled(body.enabled === true)
        return { value: await diagnostics.status() }
      }
      if (action === 'clearDiagnostics') {
        await diagnostics.clear()
        return { value: await diagnostics.status() }
      }
      // 与 openVault 同一原则：只打开插件自己的日志目录，不接受请求体里的路径。
      try {
        // 从未开过日志时目录不存在，直接交给 explorer 只会弹一个「找不到」的错误框。
        await diagnostics.ensureDir()
        await (openFolder ?? defaultOpenFolder)(diagnostics.dir)
        return { value: { opened: true, path: diagnostics.dir } }
      } catch (error) {
        return { error: t('api.openFolderFailed', { message: error instanceof Error ? error.message : String(error) }) }
      }
    }
    return { error: t('api.unknownAction', { action }) }
  }

  /**
   * 一次 HTTP 请求的处理入口。
   * @param req - HTTP 请求。
   * @param res - HTTP 响应。
   */
  return async function handle(req, res, peer) {
    try {
      // 信任栅栏先于一切：这条路由能读写凭据与私钥，未认证/跨站请求不该有机会
      // 读请求体、改进程内语言、或探测动作是否存在。宿主 Connection 的
      // requestRejection 负责 Host/Origin 校验与浏览器登录 cookie 认证，
      // 与 /api 及 open-in-app 等内置路由使用同一套判定。
      const rejection = peer?.principal && peer.principal.kind !== 'owner' ? 403
        : typeof requestRejection === 'function' ? requestRejection(req) : undefined
      if (rejection !== undefined) {
        res.writeHead(rejection, {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        })
        res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
        return
      }
      // 最后一道语言信号：没有显式偏好时，浏览器的 Accept-Language 与 DSH 未设置偏好时
      // 派生出的界面语言一致。显式偏好优先级更高，`learnLocaleFromHeader` 会忽略它。
      try {
        learnLocaleFromHeader(req?.headers?.['accept-language'])
      } catch {
        // 头缺失或形状异常都不影响请求本身。
      }
      if (req.method === 'GET' && interactive?.available(peer)) {
        const path = new URL(req.url, 'http://localhost').pathname
        const asset = path.slice(API_PREFIX.length + 1)
        if (path.startsWith(API_PREFIX + '/') && ['xterm.css', 'xterm.mjs', 'addon-fit.mjs'].includes(asset)) {
          const bytes = await readFile(new URL('../assets/terminal/' + asset, import.meta.url))
          res.writeHead(200, { 'content-type': asset.endsWith('.css') ? 'text/css' : 'text/javascript',
            'x-content-type-options': 'nosniff', 'cache-control': 'private, no-cache' })
          return res.end(bytes)
        }
      }
      if (req.method !== 'POST') {
        fail(res, 'method-not-allowed', t('api.methodPostOnly'), 405)
        return
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      const rest = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length) : ''
      const action = rest.startsWith('/') ? rest.slice(1) : rest
      if (action.length === 0 || action.includes('/')) {
        fail(res, 'not-found', t('api.routeUnknown'), 404)
        return
      }
      const chunked = (action === 'transfers' || action === 'transferChunk') && transfers
      const scoped = action === 'workspaceFiles' && workspaceFiles
      if (scoped || chunked || ((action === 'files' || action === 'fileUpload') && remoteFiles)) {
        const controller = new AbortController()
        const cancel = () => { if (!res.writableEnded) controller.abort() }
        res.once?.('close', cancel)
        fileRequests?.add(controller)
        try {
          const binary = action === 'fileUpload' || action === 'transferChunk'
          const type = req.headers?.['content-type']?.split(';')[0].toLowerCase()
          if (type !== (binary ? 'application/octet-stream' : 'application/json')) {
            return fail(res, 'bad-request', t('api.bodyInvalid'), 415)
          }
          const data = binary ? JSON.parse(decodeURIComponent(req.headers['x-ssh-vault-file'])) : await readJsonBody(req)
          if (!data || typeof data !== 'object' || Array.isArray(data) || binary !== (chunked ? data.action === 'append' : data.operation === 'upload')) {
            return fail(res, 'bad-request', t('api.bodyInvalid'), 400)
          }
          const run = scoped ? workspaceFiles.request : chunked ? transfers.request : remoteFiles
          const result = await run(data, { req: binary ? req : undefined, res, signal: controller.signal, cancel: () => controller.abort() })
          if (!(chunked ? data.action === 'read' : data.operation === 'download') && !res.destroyed) ok(res, result)
        } catch (error) {
          if (!res.headersSent && !res.destroyed) {
            const edit = typeof error.code === 'string' && error.code.startsWith('edit')
            fail(res, edit ? error.code : 'files', error.message ?? t('api.bodyInvalid'), 200,
              error.code === 'editConflict' && !controller.signal.aborted ? error.details : undefined)
          }
        } finally {
          fileRequests?.delete(controller)
          res.off?.('close', cancel)
        }
        return
      }
      const body = await readJsonBody(req, action === 'restore' ? 16 * 1024 * 1024 : MAX_BODY_BYTES)
      if (body === undefined) {
        fail(res, 'bad-request', t('api.bodyInvalid'), 400)
        return
      }
      if (action === 'pty' && interactive?.available(peer)) {
        if (req.headers?.['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          return fail(res, 'bad-request', t('api.bodyInvalid'), 415)
        }
        const controller = new AbortController()
        const cancel = () => { if (!res.writableEnded) controller.abort() }
        res.once?.('close', cancel)
        try {
          const value = await interactive.request(body, controller.signal, peer)
          if (!res.destroyed) ok(res, value)
        } catch {
          // No terminal input, output, connection details or provider exceptions in diagnostics.
          if (!res.destroyed) fail(res, 'terminal', 'Terminal unavailable.')
        } finally { res.off?.('close', cancel) }
        return
      }
      if (action === 'tasks' && tasks) {
        if (req.headers?.['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          return fail(res, 'bad-request', t('api.bodyInvalid'), 415)
        }
        if (vault.locked) return fail(res, 'locked', t('vault.masterPasswordMissing'))
        try {
          const run = async () => ({ exitCode: 0, value: await tasks.request(body) })
          const result = audit && ['clear', 'cancel'].includes(body.action)
            ? await audit.track('tasks', undefined, body.action, 'settings', run) : await run()
          return ok(res, result.value)
        } catch (error) {
          return fail(res, vault.locked ? 'locked' : 'tasks', error.message)
        }
      }
      if (action === 'vmLinks' || action === 'vmCreate') {
        if (!vmLinks) return fail(res, 'compat-disabled', t('api.vmCompatUnavailable'))
        if (req.headers?.['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          return fail(res, 'bad-request', t('api.bodyInvalid'), 415)
        }
        const controller = new AbortController()
        const cancel = () => { if (!res.writableEnded) controller.abort() }
        res.once?.('close', cancel)
        const operation = action === 'vmCreate' ? 'create' : body.action
        const run = async () => {
          const response = action === 'vmCreate' ? await saveHost(body, controller.signal)
            : await vmLinks.run(body, controller.signal)
          return { response, exitCode: response.error ? 1 : 0 }
        }
        try {
          const tracked = audit && ['create', 'link', 'unlink', 'update', 'trust', 'connect'].includes(operation)
          const { response } = tracked
            ? await audit.track('settings', undefined, 'vm:' + operation, 'settings', run) : await run()
          if (res.destroyed) return
          if (response.error) fail(res, response.code ?? 'request-failed', response.error)
          else ok(res, response.value)
        } catch {
          if (!res.destroyed) fail(res, 'failed', t('vmLink.failed'))
        } finally { res.off?.('close', cancel) }
        return
      }
      const tracked = !(action === 'manageKey' && body.action === 'list') && ['backup', 'restore', 'changePassword', 'lock', 'unlock', 'save', 'saveSite', 'remove',
        'removeSite', 'manageKey', 'identity', 'terminal', 'security', 'importConfig', 'exportConfig'].includes(action)
      const full = (action === 'backup' && body.includeSecrets === true)
        || (action === 'restore' && body.backup?.format === 'dsh-ssh-vault:backup:v2')
      const operation = action === 'manageKey' && ['generate', 'deploy', 'rotate', 'revoke', 'dismiss'].includes(body.action)
        ? 'manageKey:' + body.action : full ? action + ':full' : action
      const outcome = audit && tracked
        ? (await audit.track('settings', ['save', 'saveSite', 'remove', 'removeSite', 'identity', 'manageKey', 'security', 'terminal'].includes(action)
          && typeof body.alias === 'string' && /^[\w.-]{1,255}$/.test(body.alias) ? body.alias : undefined, operation, 'settings', async () => {
          const response = await dispatch(action, body, peer)
          return { exitCode: response.error === undefined ? 0 : 1, response }
        })).response
        : await dispatch(action, body, peer)
      if (outcome.error !== undefined) fail(res, outcome.code ?? 'request-failed', outcome.error, 200, outcome.details)
      else ok(res, outcome.value)
    } catch (error) {
      logger?.warn?.(`ssh-vault: settings request failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
      fail(res, 'internal', error instanceof Error ? error.message : String(error), 500)
    }
  }
}
