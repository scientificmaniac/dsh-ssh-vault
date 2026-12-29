import { userInfo } from 'node:os'

export const externalAuth = ['keyboard-interactive', 'fido', 'gssapi']

export function manualProbe(record, hosts) {
  // Keep broken routes editable without initiating background logins.
  try {
    return [record, ...jumpChain(record, hosts)].some((h) => h.vmLink || externalAuth.includes(h.auth?.type))
  } catch {
    return true
  }
}

// Shared validation for model tools, settings and stored jump chains.
export function hostOptions(input) {
  const options = {}
  for (const [field, min, max] of [
    ['port', 1, 65535], ['connectTimeoutSec', 1, 600],
    ['serverAliveInterval', 0, 3600], ['serverAliveCountMax', 1, 100],
  ]) {
    const value = input[field]
    if (value === undefined) continue
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${field} must be ${min}–${max}.`)
    options[field] = value
  }
  if (input.jump !== undefined) {
    if (typeof input.jump !== 'string') throw new Error('jump must be a host alias.')
    options.jump = input.jump.trim()
  }
  if (input.hostKeyPolicy !== undefined) {
    if (!['strict', 'accept-new'].includes(input.hostKeyPolicy)) throw new Error('Invalid hostKeyPolicy.')
    options.hostKeyPolicy = input.hostKeyPolicy
  }
  if (input.compression !== undefined) {
    if (typeof input.compression !== 'boolean') throw new Error('compression must be a boolean.')
    options.compression = input.compression
  }
  return options
}

export function jumpChain(target, hosts) {
  const seen = new Set([target.alias])
  const chain = []
  let next = target.jump
  while (next) {
    if (seen.has(next)) throw new Error(`Jump cycle: ${[...seen, next].join(' → ')}`)
    if (chain.length >= 8) throw new Error('At most 8 jump hosts are allowed.')
    const hop = hosts.get(next)
    if (!hop) throw new Error(`Unknown jump host: ${next}`)
    chain.push(hop)
    seen.add(next)
    next = hop.jump
  }
  return chain // nearest target first, like nested ssh -W
}

export function selectHosts(records, { tag, query }) {
  const needle = String(query ?? '').trim().toLowerCase()
  return records.filter(({ alias, description, tags = [] }) =>
    (tag === undefined || tags.includes(tag))
    && [alias, description, ...tags].some((value) => String(value ?? '').toLowerCase().includes(needle)))
}

export function certificateOption(value) {
  if (value == null || value === '') return {}
  if (typeof value !== 'string' || !/^[a-z]:[\\/][^":%$\x00-\x1f]+\.pub$/i.test(value)) {
    throw new Error('certificatePath must be an absolute Windows path to an OpenSSH user certificate (.pub).')
  }
  return { certificatePath: value }
}

export function changeAuth(next, args) {
  const { authType, privateKeyPath, password, credentialRef, passphrase } = args
  const key = privateKeyPath != null || passphrase != null || args.certificatePath != null
  const login = password != null || credentialRef != null
  const type = authType ?? (key ? 'key' : login ? 'password' : undefined)
  if (type === undefined) return
  if (!['agent', 'key', 'password'].includes(type) || (key && type !== 'key') || (login && type !== 'password')) {
    throw new Error('Conflicting or unknown authType and credentials.')
  }
  if (type === 'agent') {
    next.auth = { type }
    delete next.credentialRef
  } else if (type === 'key') {
    const path = privateKeyPath ?? next.auth?.privateKeyPath
    if (!path) throw new Error('privateKeyPath is required for key authentication.')
    const phrase = passphrase ?? (path === next.auth?.privateKeyPath ? next.auth.passphrase : undefined)
    const certificate = args.certificatePath ?? (path === next.auth?.privateKeyPath ? next.auth.certificatePath : undefined)
    next.auth = { type, privateKeyPath: path, ...certificateOption(certificate), ...(phrase ? { passphrase: phrase } : {}) }
    delete next.credentialRef
  } else if (credentialRef?.trim()) {
    next.credentialRef = credentialRef.trim()
    next.auth = { type }
  } else if (password) {
    next.auth = { type, password }
    delete next.credentialRef
  } else if (login || next.auth?.type !== type) {
    throw new Error('password or credentialRef is required for password authentication.')
  }
}

// Deliberately parse data only. Never evaluate Match exec, Include, ProxyCommand or token expansion.
export function importConfig(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 256 * 1024) throw new Error('Expected an SSH config up to 256 KiB.')
  const blocks = []
  const skipped = []
  const ignored = new Set()
  let block
  const whitelist = ['hostname', 'user', 'port', 'proxyjump', 'connecttimeout', 'serveraliveinterval', 'serveralivecountmax', 'compression']
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^([a-z]+)(?:\s*=\s*|\s+)(.*)$/i.exec(line)
    if (!match) throw new Error('Invalid SSH config line.')
    const key = match[1].toLowerCase()
    const value = match[2].replace(/\s+#.*$/, '').trim().replace(/^"(.*)"$/, '$1')
    if (key === 'host' || key === 'match') {
      block = undefined
      if (key === 'host' && /^[a-z0-9_][a-z0-9_.-]*$/i.test(value) && !Object.hasOwn(Object.prototype, value)) {
        block = { alias: value }
        blocks.push(block)
      } else skipped.push(key === 'host' ? value : 'Match')
    } else if (block && whitelist.includes(key)) {
      block[key] ??= value
    } else {
      ignored.add(key)
      if (block && ['proxycommand', 'include'].includes(key)) block.skip = true
    }
  }
  const hosts = {}
  for (const b of blocks) {
    const host = b.hostname ?? b.alias
    const username = b.user ?? userInfo().username
    const jump = b.proxyjump === 'none' ? '' : b.proxyjump
    if (b.skip || !/^[a-z0-9_:][a-z0-9_.:-]*$/i.test(host) || !/^[a-z0-9_.\\-]+$/i.test(username)
      || (jump && !/^[a-z0-9_.-]+$/i.test(jump))) { skipped.push(b.alias); continue }
    if (Object.hasOwn(hosts, b.alias)) throw new Error(`Duplicate alias: ${b.alias}`)
    const now = new Date().toISOString()
    hosts[b.alias] = {
      alias: b.alias, host, username, shell: 'bash', auth: { type: 'agent' }, hostKeyPolicy: 'strict',
      createdAt: now, updatedAt: now,
      ...hostOptions({
        port: Number(b.port ?? 22), jump,
        ...(b.compression ? { compression: b.compression === 'yes' } : {}),
        ...(b.connecttimeout ? { connectTimeoutSec: Number(b.connecttimeout) } : {}),
        ...(b.serveraliveinterval ? { serverAliveInterval: Number(b.serveraliveinterval) } : {}),
        ...(b.serveralivecountmax ? { serverAliveCountMax: Number(b.serveralivecountmax) } : {}),
      }),
    }
  }
  if (Object.keys(hosts).length > 100) throw new Error('Import up to 100 hosts at once.')
  return { hosts, skipped, ignored: [...ignored] }
}

// Export only literal directives that we can also import. No credentials,
// key locations, commands, arbitrary option names or environment expansion.
export function exportConfig(records) {
  const seen = new Set()
  const blocks = records.map((record) => {
    const { alias, host, username, jump } = record
    if (!/^[a-z0-9_][a-z0-9_.-]*$/i.test(alias) || !/^[a-z0-9_:][a-z0-9_.:-]*$/i.test(host)
      || !/^[a-z0-9_.\\-]+$/i.test(username) || (jump && (!/^[a-z0-9_][a-z0-9_.-]*$/i.test(jump) || /^none$/i.test(jump)))
      || seen.has(alias.toLowerCase())) throw new Error('Cannot export unsafe or case-conflicting SSH config entries.')
    seen.add(alias.toLowerCase())
    const options = hostOptions(record)
    const lines = [`Host ${alias}`, `  HostName ${host}`, `  User ${username}`, `  Port ${options.port ?? 22}`]
    if (jump) lines.push(`  ProxyJump ${jump}`)
    for (const field of ['connectTimeoutSec', 'serverAliveInterval', 'serverAliveCountMax', 'compression']) {
      if (options[field] === undefined) continue
      const directive = field === 'connectTimeoutSec' ? 'ConnectTimeout' : field[0].toUpperCase() + field.slice(1)
      lines.push(`  ${directive} ${field === 'compression' ? options[field] ? 'yes' : 'no' : options[field]}`)
    }
    if (record.hostKeyPolicy === 'strict') lines.push('  StrictHostKeyChecking yes')
    return lines.join('\n')
  })
  return blocks.join('\n\n') + '\n'
}
