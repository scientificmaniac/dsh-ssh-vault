/**
 * 加密保险库（vault）—— 用 AES-256-GCM 保护 SSH 主机清单。
 *
 * 设计要点：
 * - 主机地址、端口、账号、口令全部位于密文内部，磁盘上只留下 `vault.json` 的
 *   `iv` / `tag` / `data` 三段 base64，不出现任何明文。
 * - 数据密钥（DEK）为 32 字节随机数，其保护方式由 `keyProtection` 决定：
 *     · `dpapi`（默认）—— 用 Windows DPAPI 以当前用户身份加密后写入 `key.json`，
 *       文件被复制到其他机器或其他用户下都无法解开；
 *     · `file` —— 直接写入 `key.json`，安全边界等同于文件系统权限；
 *     · `passphrase` —— 由用户主口令经 scrypt 派生，磁盘上不保存密钥材料。
 * - GCM 的附加认证数据（AAD）绑定格式版本，避免密文被降级重放。
 *
 * @module dsh-ssh-vault/vault
 */

import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { hostOptions, importConfig, jumpChain } from './hosts.js'
import { policy, preserveAccess } from './access.js'
import { t } from './i18n.js'
import { collectFiles, installFiles } from './migration.js'
import { enqueueLocked, withVaultLock } from './vault-lock.js'
import { assertSupportedPlatform } from './platform.js'

function sameEndpoint(a, b) {
  return ['host', 'username', 'port', 'jump', 'protocol', 'ftpsMode'].every(key => a[key] === b[key])
}

/** 保险库格式版本；同时参与 AAD 计算。 */
export const VAULT_VERSION = 1
/** AES-256 密钥长度（字节）。 */
const KEY_BYTES = 32
/** GCM 推荐 IV 长度（字节）。 */
const IV_BYTES = 12
/** scrypt 盐长度（字节）。 */
const SALT_BYTES = 16
/** GCM 认证标签长度（字节）。 */
const TAG_BYTES = 16
/** 绑定到密文的附加认证数据。 */
const AAD = Buffer.from('dsh-ssh-vault:v1', 'utf8')
/** scrypt 参数：约 32 MiB 内存开销，兼顾强度与启动延迟。 */
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }

const WRAP_AAD = Buffer.from('dsh-ssh-vault:key:v2')
function unwrapKey(stored, password) {
  const derived = scryptSync(password, Buffer.from(stored.salt, 'base64'), KEY_BYTES, SCRYPT)
  if (stored.version === 1 && !stored.wrapped) return derived
  try {
    if (stored.version !== 2) throw new Error()
    const decipher = createDecipheriv('aes-256-gcm', derived, Buffer.from(stored.iv, 'base64'), { authTagLength: TAG_BYTES })
    decipher.setAAD(WRAP_AAD)
    decipher.setAuthTag(Buffer.from(stored.tag, 'base64'))
    const key = Buffer.concat([decipher.update(stored.wrapped, 'base64'), decipher.final()])
    if (key.length !== KEY_BYTES) throw new Error()
    return key
  } catch { throw new Error(t('vault.decryptFailed')) }
  finally { derived.fill(0) }
}

/** 默认保险库目录：优先使用 DSH_HOME，保持与 Harness 其他私有数据同处一地。 */
export function defaultVaultDir() {
  const home = process.env.DSH_HOME ?? path.join(homedir(), '.dsh')
  return path.join(home, 'ssh-vault')
}

/**
 * 用 Windows DPAPI 保护一段数据（仅当前用户可解密）。
 * @param data - 待保护的原始字节。
 * @returns base64 形式的受保护数据。
 */
async function dpapiProtect(data) {
  return runPowerShell(
    "Add-Type -AssemblyName System.Security;"
    + "$in=[Console]::In.ReadToEnd().Trim();"
    + "$b=[Convert]::FromBase64String($in);"
    + "$p=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);"
    + "[Console]::Out.Write([Convert]::ToBase64String($p))",
    data.toString('base64'),
  )
}

/**
 * 解除 DPAPI 保护。
 * @param payload - base64 形式的受保护数据。
 * @returns 原始字节。
 */
async function dpapiUnprotect(payload) {
  const out = await runPowerShell(
    "Add-Type -AssemblyName System.Security;"
    + "$in=[Console]::In.ReadToEnd().Trim();"
    + "$b=[Convert]::FromBase64String($in);"
    + "$p=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);"
    + "[Console]::Out.Write([Convert]::ToBase64String($p))",
    payload,
  )
  return Buffer.from(out.trim(), 'base64')
}

/**
 * 通过 stdin 传入数据并执行一段 Windows PowerShell，避免任何命令行转义问题。
 * @param script - PowerShell 脚本，从 stdin 读取输入。
 * @param input - 写入子进程 stdin 的文本。
 * @returns 子进程的标准输出。
 */
function runPowerShell(script, input) {
  return new Promise((resolve, reject) => {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const exe = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(t('vault.dpapiTimeout')))
    }, 15000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0 && stdout.trim().length > 0) resolve(stdout)
      else reject(new Error(t('vault.dpapiFailed', { code, output: stderr.trim() || t('vault.noOutput') })))
    })
    child.stdin.end(input)
  })
}

/**
 * 对主机地址做脱敏，只保留网络前缀。
 * @param host - 原始地址。
 * @returns 形如 `192.168.*.*` 的掩码。
 */
export function maskHost(host) {
  if (typeof host !== 'string' || host.length === 0) return '(unknown)'
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split('.')
    return `${parts[0]}.${parts[1]}.*.*`
  }
  const dot = host.indexOf('.')
  if (dot > 0) return `${host.slice(0, dot)}.${'*'.repeat(Math.max(1, host.length - dot - 1))}`
  return `${host.slice(0, 2)}${'*'.repeat(Math.max(1, host.length - 2))}`
}

/**
 * 对账号名做脱敏，保留首字符。
 * @param user - 原始账号。
 * @returns 掩码后的账号。
 */
export function maskUser(user) {
  if (typeof user !== 'string' || user.length === 0) return '(unknown)'
  if (user.length <= 2) return `${user[0]}*`
  return `${user[0]}${'*'.repeat(Math.min(user.length - 1, 4))}`
}

/**
 * 加密保险库。所有主机记录都以密文形式保存在一个文件中，读取时才在内存解密。
 */
export class Vault {
  #dir
  #keyProtection
  #masterPassword
  #key = null
  #keyRecord
  #mode = null
  #hosts = null
  #chain = Promise.resolve()
  #idleMs
  #timer
  #onLock

  /**
   * @param options - 保险库配置。
   * @param options.dir - 保险库目录。
   * @param options.keyProtection - 数据密钥的保护方式。
   * @param options.masterPassword - `passphrase` 模式下的主口令。
   * @param options.idleLockMs - 主口令模式空闲锁定时间。
   * @param options.onLock - 锁定时的资源回收回调。
   */
  constructor({ dir, keyProtection = 'dpapi', masterPassword, idleLockMs, onLock } = {}) {
    assertSupportedPlatform()
    this.#dir = dir ?? defaultVaultDir()
    this.#keyProtection = keyProtection
    this.#masterPassword = masterPassword
    this.#onLock = onLock
    this.#idleMs = Number.isInteger(idleLockMs) && idleLockMs > 0 ? Math.min(idleLockMs, 2147483647) : 0
  }

  /** 保险库目录（其中包含密文、密钥与 askpass 辅助脚本）。 */
  get dir() {
    return this.#dir
  }

  /** 当前数据密钥的保护方式，初始化后可用。 */
  get keyMode() {
    return this.#mode
  }

  #file(name) {
    return path.join(this.#dir, name)
  }

  async #ensureDir() {
    await mkdir(this.#dir, { recursive: true })
  }

  async #writeKey(record) {
    const text = JSON.stringify(record, null, 2) + '\n'
    const temp = this.#file(`key.json.${process.pid}.tmp`)
    await writeFile(temp, text, { mode: 0o600 })
    await rename(temp, this.#file('key.json'))
    this.#keyRecord = text
  }

  /** 载入或首次创建数据密钥。 */
  async #loadKey() {
    if (this.#key !== null) return
    await this.#ensureDir()
    const keyPath = this.#file('key.json')
    if (existsSync(keyPath)) {
      this.#keyRecord = await readFile(keyPath, 'utf8')
      const stored = JSON.parse(this.#keyRecord)
      if (stored.mode === 'passphrase') {
        this.#mode = 'passphrase'
        if (typeof this.#masterPassword !== 'string' || this.#masterPassword.length === 0) {
          throw new Error(t('vault.masterPasswordMissing'))
        }
        const password = this.#masterPassword
        this.#masterPassword = undefined
        this.#key = unwrapKey(stored, password)
      } else if (stored.mode === 'dpapi') {
        try {
          this.#key = await dpapiUnprotect(stored.payload)
        } catch (error) {
          throw new Error(t('vault.dpapiUnwrapFailed', {
            message: error instanceof Error ? error.message : String(error),
          }))
        }
      } else if (stored.mode === 'file') {
        this.#key = Buffer.from(stored.payload, 'base64')
      } else throw new Error('Unknown vault key protection mode.')
      this.#mode = stored.mode
      return
    }
    if (existsSync(this.#file('vault.json'))) throw new Error('Vault key.json is missing. Restore the matching key file.')
    // 首次运行：生成数据密钥并按既定方式保护。
    const key = randomBytes(KEY_BYTES)
    let record
    if (this.#keyProtection === 'passphrase') {
      this.#mode = 'passphrase'
      if (typeof this.#masterPassword !== 'string' || this.#masterPassword.length === 0) {
        throw new Error(t('vault.masterPasswordRequired'))
      }
      const salt = randomBytes(SALT_BYTES)
      record = { version: VAULT_VERSION, mode: 'passphrase', salt: salt.toString('base64') }
      await this.#writeKey(record)
      this.#key = scryptSync(this.#masterPassword, salt, KEY_BYTES, SCRYPT)
      this.#masterPassword = undefined
      this.#mode = 'passphrase'
      return
    }
    if (this.#keyProtection === 'dpapi') {
      try {
        const payload = await dpapiProtect(key)
        record = { version: VAULT_VERSION, mode: 'dpapi', payload }
        await this.#writeKey(record)
        this.#key = key
        this.#mode = 'dpapi'
        return
      } catch (error) {
        throw new Error(t('vault.dpapiUnavailable', {
          message: error instanceof Error ? error.message : String(error),
        }))
      }
    }
    if (this.#keyProtection !== 'file') throw new Error('Unknown vault key protection mode.')
    record = { version: VAULT_VERSION, mode: 'file', payload: key.toString('base64') }
    await this.#writeKey(record)
    this.#key = key
    this.#mode = 'file'
  }

  /** 读取并解密主机清单。 */
  async #loadHosts() {
    if (this.#hosts !== null) return this.#hosts
    await this.#loadKey()
    const vaultPath = this.#file('vault.json')
    if (!existsSync(vaultPath)) {
      this.#hosts = { version: VAULT_VERSION, hosts: {}, sites: {} }
      if (this.#mode === 'passphrase') await this.#storeHosts()
      return this.#hosts
    }
    const envelope = JSON.parse(await readFile(vaultPath, 'utf8'))
    const decipher = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(envelope.iv, 'base64'), { authTagLength: TAG_BYTES })
    decipher.setAAD(AAD)
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
    let plain
    try {
      plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()])
    } catch {
      this.#clear()
      throw new Error(t('vault.decryptFailed'))
    }
    const parsed = JSON.parse(plain.toString('utf8'))
    // `sites` 是后加的段：旧保险库里没有它，读出来补空表即可，不需要迁移写盘。
    this.#hosts = { version: VAULT_VERSION, hosts: parsed.hosts ?? {}, sites: parsed.sites ?? {},
      syncBases: parsed.syncBases ?? {}, remoteFolders: parsed.remoteFolders ?? [], tasks: parsed.tasks ?? [] }
    return this.#hosts
  }

  /** 原子地把主机清单加密落盘。 */
  async #storeHosts(signal) {
    await this.#loadKey()
    signal?.throwIfAborted()
    const iv = randomBytes(IV_BYTES)
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv)
    cipher.setAAD(AAD)
    const plain = Buffer.from(JSON.stringify(this.#hosts), 'utf8')
    const data = Buffer.concat([cipher.update(plain), cipher.final()])
    const tag = cipher.getAuthTag()
    const envelope = {
      version: VAULT_VERSION,
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: data.toString('base64'),
    }
    const target = this.#file('vault.json')
    const temp = this.#file(`vault.json.${process.pid}.tmp`)
    try {
      await writeFile(temp, `${JSON.stringify(envelope)}\n`, { encoding: 'utf8', signal })
      signal?.throwIfAborted()
      await rename(temp, target)
    } catch (error) {
      await unlink(temp).catch(() => {})
      throw error
    }
  }

  /**
   * 在保险库锁内执行一次读改写，避免并发工具调用互相覆盖。
   * @param fn - 收到当前主机表并返回结果的操作。
   * @returns 操作结果。
   */
  #locked(fn, signal, passive = false) {
    const wrapped = async () => {
      // Reading VM badges must not extend a passphrase vault's idle time.
      if (!passive) clearTimeout(this.#timer)
      try {
        await this.#ensureDir()
        return await withVaultLock(this.#dir, async () => {
          // Each operation sees changes committed by other plugin instances.
          this.#hosts = null
          if (this.#key && this.#keyRecord !== await readFile(this.#file('key.json'), 'utf8')) {
            this.#clear()
            await this.#onLock?.()
          }
          return fn()
        }, undefined, signal)
      } finally {
        this.#hosts = null
        if (this.#mode === 'passphrase' && this.#key && this.#idleMs && (!passive || !this.#timer)) {
          this.#timer = setTimeout(() => { void this.lock().catch(() => {}) }, this.#idleMs)
          this.#timer.unref?.()
        }
      }
    }
    const { result, tail } = enqueueLocked(this.#chain, wrapped, signal)
    this.#chain = tail
    return result
  }

  #clear() {
    clearTimeout(this.#timer)
    this.#key?.fill(0)
    this.#key = null
    this.#keyRecord = undefined
    this.#masterPassword = undefined
    this.#hosts = null
  }

  get locked() {
    return this.#mode === 'passphrase' && !this.#key && !this.#masterPassword
  }

  async lock() {
    return this.#locked(async () => {
      if (this.#mode !== 'passphrase') throw new Error('Lock requires passphrase protection.')
      this.#clear()
      await this.#onLock?.()
    })
  }

  async unlock(password) {
    return this.#locked(async () => {
      if (!this.locked || typeof password !== 'string' || !password) throw new Error('A locked passphrase vault and password are required.')
      this.#masterPassword = password
      try {
        await this.#loadHosts()
      } catch (error) {
        this.#clear()
        throw error
      }
    })
  }

  dispose() { this.#clear() }

  async changePassword(password, nextPassword) {
    return this.#locked(async () => {
      await this.#loadHosts()
      if (this.#mode !== 'passphrase' || typeof password !== 'string' || !password) throw new Error('Enter your current master password.')
      if (typeof nextPassword !== 'string' || nextPassword.length < 12 || nextPassword === password) {
        throw new Error('Choose a different master password of at least 12 characters.')
      }
      const check = unwrapKey(JSON.parse(this.#keyRecord), password)
      try {
        if (!timingSafeEqual(check, this.#key)) throw new Error(t('vault.decryptFailed'))
      } finally { check.fill(0) }
      // Only key.json changes. A crash cannot leave the data and key out of sync.
      const salt = randomBytes(SALT_BYTES)
      const iv = randomBytes(IV_BYTES)
      const kek = scryptSync(nextPassword, salt, KEY_BYTES, SCRYPT)
      try {
        const cipher = createCipheriv('aes-256-gcm', kek, iv)
        cipher.setAAD(WRAP_AAD)
        const wrapped = Buffer.concat([cipher.update(this.#key), cipher.final()])
        await this.#writeKey({ version: 2, mode: 'passphrase', salt: salt.toString('base64'),
          iv: iv.toString('base64'), wrapped: wrapped.toString('base64'), tag: cipher.getAuthTag().toString('base64') })
      } finally { kek.fill(0) }
    })
  }

  // The key material extension uses a separate authenticated format identifier.
  async backup(password, { includeSecrets = false } = {}) {
    return this.#locked(async () => {
      if (typeof password !== 'string' || password.length < 12) throw new Error('Use at least 12 characters for the backup password.')
      const data = structuredClone(await this.#loadHosts())
      // A restored vault may point at another machine's working tree.
      delete data.syncBases
      delete data.remoteFolders
      delete data.tasks
      for (const host of Object.values(data.hosts)) delete host.vmLink
      const format = includeSecrets === true ? 'dsh-ssh-vault:backup:v2' : 'dsh-ssh-vault:backup:v1'
      if (includeSecrets === true) await collectFiles(this.#dir, data)
      else for (const record of Object.values(data.hosts)) {
        delete record.tunnels
        delete record.managedKeys
        delete record.pendingRotation
      }
      const salt = randomBytes(SALT_BYTES)
      const iv = randomBytes(IV_BYTES)
      const key = scryptSync(password, salt, KEY_BYTES, SCRYPT)
      try {
        const cipher = createCipheriv('aes-256-gcm', key, iv)
        cipher.setAAD(Buffer.from(format))
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()])
        if (encrypted.length > 11 * 1024 * 1024) throw new Error('Backup exceeds the settings import size limit.')
        return { format, salt: salt.toString('base64'), iv: iv.toString('base64'),
          tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') }
      } finally { key.fill(0) }
    })
  }

  async restore(backup, password) {
    return this.#locked(async () => {
      if (!['dsh-ssh-vault:backup:v1', 'dsh-ssh-vault:backup:v2'].includes(backup?.format) || typeof password !== 'string' || !password) throw new Error('Invalid backup.')
      const salt = Buffer.from(backup.salt, 'base64')
      const iv = Buffer.from(backup.iv, 'base64')
      const tag = Buffer.from(backup.tag, 'base64')
      if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error('Invalid backup.')
      const key = scryptSync(password, salt, KEY_BYTES, SCRYPT)
      let restored
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES })
        decipher.setAAD(Buffer.from(backup.format))
        decipher.setAuthTag(tag)
        restored = JSON.parse(Buffer.concat([decipher.update(backup.data, 'base64'), decipher.final()]).toString('utf8'))
      } catch {
        throw new Error('Wrong password or damaged backup.')
      } finally { key.fill(0) }
      if (restored?.version !== VAULT_VERSION) throw new Error('Unsupported backup version.')
      return this.#merge(await this.#loadHosts(), restored, backup.format === 'dsh-ssh-vault:backup:v2')
    })
  }

  async importConfig(text, confirm) {
    const { hosts, skipped, ignored } = importConfig(text)
    const aliases = Object.keys(hosts)
    if (confirm !== true || !aliases.length) return { aliases, skipped, ignored }
    return this.#locked(async () => this.#merge(await this.#loadHosts(), { hosts, sites: {} }))
  }

  async #merge(current, restored, full = false) {
    const next = { ...current }
    const counts = {}
    for (const table of ['hosts', 'sites']) {
      const records = restored[table]
      if (!records || typeof records !== 'object' || Array.isArray(records)) throw new Error('Invalid backup table.')
      next[table] = { ...current[table] }
      counts[table] = Object.keys(records).length
      for (const [alias, record] of Object.entries(records)) {
        if (!alias || alias !== record?.alias || typeof record.host !== 'string' || typeof record.username !== 'string'
          || Object.hasOwn(Object.prototype, alias)) throw new Error('Invalid backup record.')
        if (Object.hasOwn(current[table], alias)) throw new Error(`Alias conflict in ${table}: ${alias}. No changes made.`)
        if (record.access !== undefined) record.access = policy(table === 'hosts' ? 'host' : 'site', record.access)
        if (table === 'hosts') {
          hostOptions(record)
          delete record.vmLink // links belong to this DSH installation only
          if (!full) {
            delete record.managedKeys
            delete record.pendingRotation
          }
          // Import never enables new auto-start listeners.
          if (full && Array.isArray(record.tunnels)) {
            record.tunnels = record.tunnels.map(({ forwards, shell, bindAddress }) => {
              if (!Array.isArray(forwards) || !forwards.length || forwards.some((f) => typeof f !== 'string')) throw new Error('Invalid tunnel definition.')
              return { id: randomUUID(), forwards, shell, bindAddress, paused: true }
            })
          } else delete record.tunnels
        }
        next[table][alias] = record
      }
    }
    const all = new Map(Object.entries(next.hosts))
    for (const record of all.values()) jumpChain(record, all)
    this.#hosts = next
    try {
      if (full) await installFiles(this.#dir, restored, () => this.#storeHosts())
      else await this.#storeHosts()
    } catch (error) { this.#hosts = current; throw error }
    return counts
  }

  /**
   * 列出全部主机记录（含明文，仅供插件内部使用，调用方负责脱敏）。
   * @returns 主机记录数组。
   */
  async list({ passive = false, signal } = {}) {
    if (passive && !existsSync(this.#file('vault.json'))) return []
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      return Object.values(data.hosts).sort((a, b) => a.alias.localeCompare(b.alias))
    }, signal, passive)
  }

  /**
   * 读取一台主机。
   * @param alias - 主机别名。
   * @returns 主机记录，不存在时为 `undefined`。
   */
  async get(alias) {
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      return Object.hasOwn(data.hosts, alias) ? data.hosts[alias] : undefined
    })
  }

  /**
   * 新增或整体替换一台主机。
   * @param record - 完整的主机记录，至少包含 `alias`。
   * @returns 写入后的记录。
   */
  async put(record, options = {}) {
    const { renameFrom } = options
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      const now = new Date().toISOString()
      if (Object.hasOwn(Object.prototype, record.alias)) throw new Error('Reserved host alias.')
      const hosts = { ...data.hosts }
      const previous = hosts[renameFrom ?? record.alias]
      if (Object.hasOwn(options, 'expected') && JSON.stringify(previous) !== JSON.stringify(options.expected)) {
        throw new Error('Host changed. Refresh and retry.')
      }
      if (options.vmImport && (previous?.vmLink || Object.values(hosts).some(host =>
        host.alias !== previous?.alias && host.alias.toLowerCase() === record.alias.toLowerCase()))) {
        throw new Error('Host is linked or its alias is already taken.')
      }
      if (renameFrom && renameFrom !== record.alias) {
        if (!previous || Object.hasOwn(hosts, record.alias)) throw new Error('Host changed during rename.')
        delete hosts[renameFrom]
        for (const [key, host] of Object.entries(hosts)) {
          if (host.jump === renameFrom) hosts[key] = { ...host, jump: record.alias, updatedAt: now }
        }
      }
      const next = {
        ...record,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      }
      // A normal edit can rename a linked host, never transplant its binding
      // into a replacement host or resurrect one from a stale form.
      delete next.vmLink
      preserveAccess(previous, next, options.access)
      if (previous?.vmLink && ['host', 'port', 'jump'].every(k => (previous[k] ?? '') === (next[k] ?? ''))) {
        next.vmLink = previous.vmLink
      }
      hosts[record.alias] = next
      const byAlias = new Map(Object.entries(hosts))
      for (const host of byAlias.values()) jumpChain(host, byAlias)
      if (previous?.tunnels) next.tunnels = previous.tunnels
      delete next.pendingRotation
      if (previous?.pendingRotation) {
        if (['host', 'port', 'username', 'jump', 'alias'].some((k) => (previous[k] ?? '') !== (next[k] ?? ''))
          || JSON.stringify(previous.auth) !== JSON.stringify(next.auth) || previous.credentialRef !== next.credentialRef) {
          throw new Error('Finish or dismiss pending key cleanup before changing the account or login.')
        }
        next.pendingRotation = previous.pendingRotation
      }
      delete next.managedKeys
      if (previous) {
        const sameTarget = ['host', 'port', 'username', 'jump'].every((field) => (previous[field] ?? '') === (next[field] ?? ''))
        if (sameTarget) {
          if (previous.managedKeys) next.managedKeys = previous.managedKeys
          if (previous.detectedOs) next.detectedOs = previous.detectedOs
        } else {
          // 同一别名可能已换机器。手动图标随配置保留，自动探测信息只属于原目标。
          delete next.detectedOs
          delete next.probe
        }
      }
      const original = data.hosts
      if (previous && ['alias', 'host', 'port', 'username', 'jump'].some((k) => (previous[k] ?? '') !== (next[k] ?? ''))) {
        this.#forgetSyncBases(data, previous.alias)
      }
      if (previous) this.#updateFolders(data, 'host', previous, next)
      data.hosts = hosts
      try { await this.#storeHosts() } catch (error) { data.hosts = original; throw error }
      return next
    })
  }

  /**
   * 删除一台主机。
   * @param alias - 主机别名。
   * @returns 是否确实删除了记录。
   */
  async remove(alias, expected) {
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      if (!Object.hasOwn(data.hosts, alias)) return false
      const dependent = Object.values(data.hosts).find((item) => item.jump === alias)
      if (dependent) throw new Error(`${alias} is the jump host for ${dependent.alias}.`)
      const previous = data.hosts[alias]
      if (expected && (previous.vmLink || JSON.stringify(previous) !== JSON.stringify(expected))) {
        throw new Error('Host changed. Refresh and retry.')
      }
      this.#updateFolders(data, 'host', previous)
      delete data.hosts[alias]
      this.#forgetSyncBases(data, alias)
      try { await this.#storeHosts() } catch (error) { data.hosts[alias] = previous; throw error }
      return true
    })
  }

  // Internal only. Validate the selection against the latest decrypted table
  // *inside* the cross-process vault lock. No network I/O while holding it.
  async changeVmLink(select, signal) {
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      signal?.throwIfAborted()
      const { previous, target, create, link, address } = select(Object.values(data.hosts))
      const now = new Date().toISOString()
      let next
      if (address) {
        if (!previous?.vmLink || previous.pendingRotation || previous.jump) throw new Error('Host cannot be moved.')
        next = { ...previous, host: address, updatedAt: now }
        delete next.probe
        delete next.detectedOs
        this.#forgetSyncBases(data, previous.alias)
        this.#updateFolders(data, 'host', previous, next)
      } else {
        if (previous) {
          delete previous.vmLink
          previous.updatedAt = now
        }
        if (create) {
          if (Object.hasOwn(data.hosts, create.alias) || Object.hasOwn(Object.prototype, create.alias)) throw new Error('Reserved host alias.')
          next = { ...create, vmLink: link, createdAt: now, updatedAt: now }
        } else if (target) {
          next = { ...target, vmLink: link, updatedAt: now }
        }
      }
      if (next) data.hosts[next.alias] = next
      await this.#storeHosts(signal)
      return next
    }, signal)
  }

  /**
   * 就地更新一台主机的部分字段（口令等敏感字段始终整体替换）。
   * @param alias - 主机别名。
   * @param patch - 需要覆盖的字段。
   * @returns 更新后的记录，主机不存在时为 `undefined`。
   */
  async patch(alias, patch, expected) {
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      if (!Object.hasOwn(data.hosts, alias)) return undefined
      const previous = data.hosts[alias]
      if (expected && JSON.stringify(previous) !== JSON.stringify(expected)) throw new Error('Host changed. Refresh and retry.')
      const next = { ...previous, ...patch, alias, updatedAt: new Date().toISOString() }
      preserveAccess(previous, next)
      if (next.jump !== previous.jump) jumpChain(next, new Map(Object.entries(data.hosts)))
      data.hosts[alias] = next
      try { await this.#storeHosts() } catch (error) { data.hosts[alias] = previous; throw error }
      return next
    })
  }

  #forgetSyncBases(data, alias) {
    for (const [id, base] of Object.entries(data.syncBases ?? {})) {
      if (base.alias === alias) delete data.syncBases[id]
    }
  }

  // Only the sync engine can access this table. Never expose inventories
  // through host listings, edits or connection exports.
  async syncBase(record, id, update, signal) {
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      signal?.throwIfAborted()
      const host = data.hosts[record.alias]
      if (!host || JSON.stringify(host) !== JSON.stringify(record)) throw new Error('Host changed. Preview the sync again.')
      const bases = data.syncBases ??= {}
      const current = bases[id]?.files ?? []
      if (!update) return current
      if (JSON.stringify(current) !== JSON.stringify(update.previous)) throw new Error('Sync history changed. Preview again.')
      const { historyGrowth } = update
      const old = bases[id]
      const files = update.files.map((row) => row.slice(0, 2))
      bases[id] = { alias: record.alias, files }
      // Reserve room for every digest first. Text is optional, so a full
      // history must not discard a verified sync just to keep more ancestors.
      const used = Buffer.byteLength(JSON.stringify(bases))
      let free = 16 * 1024 * 1024 - used
      if (historyGrowth) {
        // Each pair is checked against a fresh vault snapshot. Do not count
        // space freed by a different pair that may finish later or fail.
        historyGrowth.delete(id)
        for (const bytes of historyGrowth.values()) free -= bytes
        if (update.checkOnly) {
          const growth = old
            ? Buffer.byteLength(JSON.stringify(bases[id])) - Buffer.byteLength(JSON.stringify(old))
            : Buffer.byteLength(JSON.stringify({ [id]: bases[id] })) - 1
          historyGrowth.set(id, Math.max(0, growth))
        }
      }
      if (free < 0) throw new Error('Sync history exceeds 16 MiB. Narrow the sync scope.')
      // Leave headroom for hash inventories of other pairs in a large batch.
      free = Math.min(free, 8 * 1024 * 1024 - used)
      let saved = 0
      for (const [i, row] of update.files.entries()) {
        if (typeof row[2] !== 'string') continue
        const bytes = 1 + Buffer.byteLength(JSON.stringify(row[2]))
        if (bytes > free) continue
        free -= bytes
        files[i].push(row[2])
        saved++
      }
      if (!update.checkOnly) await this.#storeHosts(signal)
      return saved
    }, signal)
  }

  // A local placeholder must never follow a re-used alias to a different account.
  #updateFolders(data, source, previous, next) {
    const matches = row => row.source === source && row.alias === previous.alias
    if (!next || !sameEndpoint(previous, next)) {
      data.remoteFolders = data.remoteFolders?.filter(row => !matches(row))
    } else {
      for (const row of data.remoteFolders ?? []) if (matches(row)) row.alias = next.alias
    }
  }

  // Only run synchronous changes under the vault lock. Background transitions
  // and UI polls must not keep an otherwise idle passphrase vault unlocked.
  async taskRecords(change) {
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      const { changed, value } = change(data.tasks ??= [])
      if (changed) await this.#storeHosts()
      return value
    }, undefined, true)
  }

  // Internal only: one coherent read without refreshing the idle timer.
  async observationRows() {
    if (!existsSync(this.#file('vault.json'))) return { hosts: [], folders: [] }
    return this.#locked(async () => {
      const { hosts, remoteFolders = [] } = await this.#loadHosts()
      return { hosts: Object.values(hosts), folders: remoteFolders.filter(row => row.source === 'host') }
    }, undefined, true)
  }

  async remoteFolders(model = false) {
    if (!existsSync(this.#file('vault.json'))) return []
    return this.#locked(async () => {
      const { hosts, sites, remoteFolders = [] } = await this.#loadHosts()
      if (!model) return remoteFolders
      return remoteFolders.filter(({ source, alias }) => {
        const record = (source === 'host' ? hosts : sites)[alias]
        return record && !record.access?.denied.some(k => k === 'agent' || k === 'read')
      })
    })
  }

  async rememberFolder(source, record, remote, label, hooks = {}) {
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      const current = (source === 'host' ? data.hosts : data.sites)[record.alias]
      if (!current || !sameEndpoint(current, record) || current.createdAt !== record.createdAt) {
        throw new Error('Connection changed. Reconnect first.')
      }
      const rows = data.remoteFolders ??= []
      const existing = rows.find(row => row.source === source && row.alias === record.alias && row.remote === remote)
      if (existing) return existing
      const row = { source, alias: record.alias, remote, label, id: randomUUID() }
      let cleanup
      try {
        if (typeof hooks?.setup === 'function') cleanup = await hooks.setup(row)
        rows.push(row)
        await this.#storeHosts()
      } catch (error) {
        const index = rows.indexOf(row)
        if (index >= 0) rows.splice(index, 1)
        if (typeof cleanup === 'function') await cleanup().catch(() => {})
        throw error
      }
      return row
    })
  }

  async listTunnels({ paused = false } = {}) {
    if (!existsSync(this.#file('vault.json'))) return []
    return (await this.list()).flatMap((h) => (h.tunnels ?? []).filter((item) => (item.paused === true) === paused).map((item) => ({ ...item, alias: h.alias })))
  }

  async saveTunnel(definition, id) {
    return this.#locked(async () => {
      const { hosts } = await this.#loadHosts()
      const host = definition ? hosts[definition.alias] : Object.values(hosts).find((h) => h.tunnels?.some((t) => t.id === id))
      if (!host && definition) throw new Error('Cannot save tunnel for missing host.')
      if (!host) return
      const tunnels = (host.tunnels ?? []).filter((item) => item.id !== id)
      if (definition) tunnels.push({ id, forwards: definition.forwards, bindAddress: definition.bindAddress, shell: definition.shell })
      hosts[host.alias] = { ...host, tunnels }
      try { await this.#storeHosts() } catch (error) { hosts[host.alias] = host; throw error }
    })
  }

  /** 保险库中 `known_hosts` 文件的路径（OpenSSH 主机密钥记录）。 */
  get knownHostsPath() {
    return this.#file('known_hosts')
  }

  // —— FTP / FTPS / SFTP 站点 ——
  //
  // 站点与 SSH 主机放在同一份密文里，但**分表存放**：别名空间互不干扰，
  // 一台机器的 SFTP 端点和它的 SSH 记录可以有同一个名字，不会互相覆盖。

  /**
   * 列出全部 FTP 站点记录（含明文凭据，仅供插件内部使用）。
   * @returns 站点记录数组，按别名排序。
   */
  async listSites() {
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      return Object.values(data.sites ?? {}).sort((a, b) => a.alias.localeCompare(b.alias))
    })
  }

  /**
   * 读取一个 FTP 站点。
   * @param alias - 站点别名。
   * @returns 站点记录，不存在时为 `undefined`。
   */
  async getSite(alias) {
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      return Object.hasOwn(data.sites, alias) ? data.sites[alias] : undefined
    })
  }

  /**
   * 新增或整体替换一个 FTP 站点。
   * @param record - 完整站点记录，至少包含 `alias`。
   * @returns 写入后的记录。
   */
  async putSite(record, options = {}) {
    const { renameFrom } = options
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      if (Object.hasOwn(Object.prototype, record.alias)) throw new Error('Reserved site alias.')
      data.sites ??= {}
      const now = new Date().toISOString()
      const previous = data.sites[renameFrom ?? record.alias]
      if (Object.hasOwn(options, 'expected') && JSON.stringify(previous) !== JSON.stringify(options.expected)) throw new Error('Site changed.')
      if (renameFrom && renameFrom !== record.alias) {
        if (!previous || Object.hasOwn(data.sites, record.alias)) throw new Error('Site changed during rename.')
        delete data.sites[renameFrom]
      }
      const next = { ...record, createdAt: previous?.createdAt ?? now, updatedAt: now }
      preserveAccess(previous, next, options.access)
      if (previous) this.#updateFolders(data, 'site', previous, next)
      data.sites[record.alias] = next
      await this.#storeHosts()
      return next
    })
  }

  /**
   * 删除一个 FTP 站点。
   * @param alias - 站点别名。
   * @returns 是否确实删除了记录。
   */
  async removeSite(alias, expected) {
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      if (!Object.hasOwn(data.sites, alias)) return false
      if (expected && JSON.stringify(data.sites[alias]) !== JSON.stringify(expected)) throw new Error('Site changed.')
      this.#updateFolders(data, 'site', data.sites[alias])
      delete data.sites[alias]
      await this.#storeHosts()
      return true
    })
  }

  /**
   * 就地更新一个 FTP 站点的部分字段。
   * @param alias - 站点别名。
   * @param patch - 需要覆盖的字段。
   * @returns 更新后的记录，站点不存在时为 `undefined`。
   */
  async patchSite(alias, patch) {
    return this.#locked(async () => {
      const data = await this.#loadHosts()
      const previous = (data.sites ?? {})[alias]
      if (previous === undefined) return undefined
      const next = { ...previous, ...patch, alias, updatedAt: new Date().toISOString() }
      data.sites[alias] = next
      await this.#storeHosts()
      return next
    })
  }

  /** 等待目录就绪，供需要写入辅助脚本的调用方使用。 */
  async ensureDir() {
    await this.#ensureDir()
    return this.#dir
  }
}
