import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { askpassEnvironment, runProcess } from './ssh.js'

function hostName(record) {
  const name = record.host.toLowerCase()
  if (!/^[a-z0-9_:][a-z0-9._:-]*$/.test(name) || !Number.isInteger(record.port) || record.port < 1 || record.port > 65535) {
    throw new Error('Expected a single hostname or IP address and a valid SSH port.')
  }
  return record.port === 22 ? name : `[${name}]:${record.port}`
}

function hashedName(name, salt = randomBytes(20)) {
  // Match OpenSSH's |1|salt|HMAC format for hashed known_hosts entries.
  return `|1|${salt.toString('base64')}|${createHmac('sha1', salt).update(name).digest('base64')}`
}

function matches(name, token) {
  if (!token.startsWith('|1|')) return token.toLowerCase() === name
  const salt = Buffer.from(token.split('|')[2], 'base64')
  return salt.length === 20 && hashedName(name, salt) === token
}

function parseKey(type, encoded) {
  if (!/^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521))$/.test(type)
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length < 4 + type.length + 16 || bytes.readUInt32BE(0) !== type.length
    || bytes.toString('utf8', 4, type.length + 4) !== type) return
  const fingerprint = 'SHA256:' + createHash('sha256').update(bytes).digest('base64').replace(/=+$/, '')
  return { type, fingerprint }
}

export async function scanHost(record, signal) {
  hostName(record)
  if (record.jump) throw new Error('ssh-keyscan requires a direct connection. Verify the host key via a trusted channel.')
  const result = await runProcess('ssh-keyscan', ['-T', '5', '-p', String(record.port), '-t', 'ed25519,ecdsa,rsa', record.host],
    { timeoutMs: 12000, signal, maxOutputBytes: 65536, env: process.env })
  if (result.exitCode !== 0 || !result.stdout.trim()) throw new Error('Host key scan failed. Check connectivity and ssh-keyscan.')
  return result.stdout
}

async function load(file) {
  try { return await readFile(file, 'utf8') } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return ''
  }
}

function keysFor(raw, name) {
  const keys = []
  for (const line of raw.split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (!fields[0] || fields[0].startsWith('#')) continue
    const marked = fields[0].startsWith('@')
    const [token, type, data] = marked ? fields.slice(1) : fields
    if (!token) continue
    // Let OpenSSH handle complex policies. Never treat a revoked, CA-managed
    // or unsupported key as a first visit and offer an alternate trust path.
    if (token.includes('*') || token.includes('?') || token.includes('!')) {
      throw Object.assign(new Error('Host policy requires review.'), { vmCode: 'policy' })
    }
    if (!token.split(',').some(entry => matches(name, entry))) continue
    const key = parseKey(type, data)
    if (marked || !key) throw Object.assign(new Error('Host policy requires review.'), { vmCode: 'policy' })
    keys.push(key)
  }
  return keys
}

async function replaceKnownHosts(file, raw, updated, signal) {
  await mkdir(dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, updated, { mode: 0o600, flag: 'wx' })
    if (raw !== await load(file)) throw new Error('known_hosts changed. Refresh before retrying.')
    signal?.throwIfAborted()
    await rename(temp, file)
  } finally { await rm(temp, { force: true }) }
}

export function createIdentityManager(file, scan = scanHost) {
  let queue = Promise.resolve()
  const serialize = fn => {
    const task = queue.then(fn)
    queue = task.catch(() => {})
    return task
  }
  async function readScan(record, signal) {
    signal?.throwIfAborted()
    const keys = []
    for (const line of (await scan(record, signal)).split(/\r?\n/)) {
      const [, type, data] = line.trim().split(/\s+/)
      const key = parseKey(type, data)
      if (key) keys.push({ ...key, data })
    }
    if (!keys.length) throw new Error('No supported host keys found.')
    return keys
  }
  async function manage(record, { action, fingerprint, confirm }, signal) {
    const name = hostName(record)
    const writes = action === 'trust' || action === 'forget'
    if (!['known', 'scan', 'trust', 'forget'].includes(action)) throw new Error('Invalid host key action.')
    if (writes && (confirm !== true || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint))) {
      throw new Error('Require confirm=true and the exact SHA256 fingerprint verified out of band.')
    }
    const scanned = action === 'scan' || action === 'trust' ? await readScan(record, signal) : []
    const raw = await load(file)
    const lines = raw.split('\n')
    const known = []
    const updated = []
    let removed = false
    for (const line of lines) {
      const [token, type, data] = line.trim().split(/\s+/)
      const key = parseKey(type, data)
      if (key && token.split(',').some((entry) => matches(name, entry))) {
        if (action === 'forget' && key.fingerprint === fingerprint) {
          const other = token.split(',').filter((entry) => !matches(name, entry))
          if (other.length) updated.push(line.replace(token, other.join(',')))
          removed = true
          continue
        }
        known.push(key)
      }
      updated.push(line)
    }
    if (action === 'forget' && !removed) throw new Error('That key is no longer stored for this endpoint.')
    if (action === 'trust') {
      const key = scanned.find((item) => item.fingerprint === fingerprint)
      if (!key) throw new Error('Fingerprint mismatch. No key was added.')
      if (known.some((item) => item.type === key.type && item.fingerprint !== fingerprint)) {
        throw new Error('A different key of this type is stored. Verify the change before forgetting the old fingerprint.')
      }
      if (!known.some((item) => item.fingerprint === fingerprint)) {
        updated.push(`${hashedName(name)} ${key.type} ${key.data}`, '')
        known.push({ type: key.type, fingerprint })
      }
    }
    if (writes && updated.join('\n') !== raw) await replaceKnownHosts(file, raw, updated.join('\n'), signal)
    return { known, scanned: scanned.map(({ type, fingerprint }) => ({
      type, fingerprint, trusted: known.some((k) => k.fingerprint === fingerprint),
    })) }
  }
  const identity = (...args) => serialize(() => manage(...args))

  // Read the old trust anchor locally. Only the VM's current endpoint is
  // contacted. The caller can commit exactly one reviewed key with its CAS.
  identity.withVmKeys = async (previous, candidate, signal, review) => {
    const from = hostName(previous)
    const to = hostName(candidate)
    let live
    try { live = await readScan(candidate, signal) } catch {
      signal?.throwIfAborted()
      return undefined
    }
    return serialize(async () => {
      signal?.throwIfAborted()
      const raw = await load(file)
      const known = keysFor(raw, from)
      const atTarget = keysFor(raw, to)
      const scanned = live.map(({ type, fingerprint }) => ({ type, fingerprint }))
      const pin = async (fingerprint, commit) => {
        const key = live.find(item => item.fingerprint === fingerprint)
        if (!key || (from !== to && !known.some(item => item.fingerprint === fingerprint))
          || atTarget.some(item => item.type === key.type && item.fingerprint !== fingerprint)) {
          throw new Error('Host key changed.')
        }
        signal?.throwIfAborted()
        if (atTarget.some(item => item.fingerprint === fingerprint)) {
          if (await load(file) !== raw) throw new Error('Host keys changed.')
          return commit()
        }
        const updated = [raw, hashedName(to) + ' ' + key.type + ' ' + key.data, ''].join('\n')
        await replaceKnownHosts(file, raw, updated, signal)
        try {
          signal?.throwIfAborted()
          return await commit()
        } catch (error) {
          // Never undo someone else's edit after a concurrent vault change.
          try { await replaceKnownHosts(file, updated, raw) }
          catch { throw Object.assign(new Error('Check trusted host keys.'), { vmCode: 'pin-uncertain' }) }
          throw error
        }
      }
      return review({ known, atTarget, scanned }, pin)
    })
  }
  return identity
}

export async function verifyLocalKey(key, passphrase, askpass) {
  const env = { ...process.env, ...askpassEnvironment(askpass, passphrase) }
  const unlocked = await runProcess('ssh-keygen', ['-y', '-f', key.privateKeyPath], { env, timeoutMs: 15000 })
  if (unlocked.exitCode !== 0 || unlocked.stdout.trim().split(' ')[1] !== key.publicKey.split(' ')[1]) {
    throw new Error('Cannot unlock the generated key with this passphrase.')
  }
}

export async function generateKey(dir, type, passphrase, askpass, harden) {
  if (!['ed25519', 'rsa'].includes(type)) throw new Error('Choose ed25519 or rsa.')
  if (typeof passphrase !== 'string' || !passphrase || /[\0\r\n]/.test(passphrase)) throw new Error('A single-line passphrase is required.')
  const keys = join(dir, 'keys')
  await mkdir(keys, { recursive: true, mode: 0o700 })
  const privateKeyPath = join(keys, 'generated-' + randomUUID())
  const env = { ...process.env, ...askpassEnvironment(askpass, passphrase) }
  try {
    const result = await runProcess('ssh-keygen', ['-q', '-t', type, ...(type === 'rsa' ? ['-b', '3072'] : []),
      '-f', privateKeyPath, '-C', 'dsh-ssh-vault'], { env, timeoutMs: 30000 })
    if (result.exitCode !== 0 || /askpass|CreateProcessW/i.test(result.stderr)) throw new Error('ssh-keygen or askpass failed.')
    // OpenSSH for Windows may silently generate an unprotected key when askpass cannot start.
    const empty = await runProcess('ssh-keygen', ['-y', '-P', '', '-f', privateKeyPath], { env, timeoutMs: 15000 })
    if (empty.exitCode === 0 || empty.timedOut) throw new Error('Private key is not protected. Generation cancelled.')
    const publicKey = (await readFile(privateKeyPath + '.pub', 'utf8')).trim()
    const info = parseKey(...publicKey.split(' '))
    await verifyLocalKey({ privateKeyPath, publicKey }, passphrase, askpass)
    if (!info || !(await harden(privateKeyPath))) throw new Error('Could not validate or protect the generated key.')
    return { privateKeyPath, publicKey, ...info }
  } catch (error) {
    await Promise.all([privateKeyPath, privateKeyPath + '.pub'].map((p) => rm(p, { force: true })))
    throw error
  }
}

// Resolve only generated key names recorded for this account in the encrypted vault.
export function managedKeys(dir, host) {
  return (host.managedKeys ?? []).map(({ name, publicKey }) => {
    const info = typeof publicKey === 'string' && parseKey(...publicKey.split(' '))
    if (!info || !/^generated-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(name)) throw new Error('Invalid managed key.')
    return { ...info, privateKeyPath: join(dir, 'keys', name), publicKey }
  })
}

export async function checkManagedKey(key, passphrase, askpass) {
  if (typeof passphrase !== 'string' || !passphrase || /[\r\n\0]/.test(passphrase)) throw new Error('Key passphrase required.')
  const directory = await lstat(dirname(key.privateKeyPath))
  const file = await lstat(key.privateKeyPath)
  if (!directory.isDirectory() || !file.isFile() || file.nlink !== 1) throw new Error('Expected an ordinary managed key file.')
  await verifyLocalKey(key, passphrase, askpass)
}

const keyFile = `set -eu
umask 077
cd "$HOME"
test ! -L .ssh
mkdir -p .ssh
chmod 700 .ssh
cd .ssh
test ! -L authorized_keys
test ! -e authorized_keys || test -f authorized_keys
if command -v flock >/dev/null 2>&1; then
  exec 9<.
  flock -n 9
  work=$(mktemp -d .dsh-key-lock.XXXXXXXX)
else
  work=.dsh-key-lock
  mkdir "$work"
fi
trap 'rm -f "$work/new" "$work/original"; rmdir "$work"' EXIT
trap 'exit 1' HUP INT TERM`

export function deployScript(publicKey) {
  const [type, data] = publicKey.split(' ')
  if (!parseKey(type, data)) throw new Error('Invalid public key.')
  return `${keyFile}
touch authorized_keys
chmod 600 authorized_keys
if ! grep -Fq ' ${data}' authorized_keys; then
  printf '\\n%s\\n' '${type} ${data} dsh-ssh-vault' >> authorized_keys
fi`
}

// Remove one exact, unmodified plugin entry. Never match an option-bearing line,
// user-managed comment, duplicate, or a different key with the same comment.
export function revokeScript(publicKey, replacement, retry = false) {
  const [type, data] = publicKey.split(' ')
  if (!parseKey(type, data)) throw new Error('Invalid public key.')
  const [nextType, nextData] = replacement?.split(' ') ?? []
  if (replacement && (!parseKey(nextType, nextData) || nextData === data)) throw new Error('Invalid replacement key.')
  const keep = replacement ? `${nextType} ${nextData} dsh-ssh-vault` : ''
  return `${keyFile}
test -f authorized_keys
cp authorized_keys "$work/original"
awk -v target='${type} ${data} dsh-ssh-vault' -v blob='${data}' -v keep='${keep}' -v nextBlob='${nextData ?? ''}' '
  $0 == target { found++; next }
  keep != "" && $0 == keep { retained++; print; next }
  nextBlob != "" && index($0, nextBlob) { conflict=1 }
  index($0, blob) { conflict=1 }
  { print }
  END {
    if (conflict || found > 1 || (keep != "" && retained != 1)) exit 1
    if (!found) exit ${retry && replacement ? 42 : 1}
  }
' "$work/original" > "$work/new" || {
  status=$?
  if [ "$status" = 42 ]; then exit 0; fi
  exit "$status"
}
chmod 600 "$work/new"
test ! -L authorized_keys
cmp -s authorized_keys "$work/original"
mv -f "$work/new" authorized_keys`
}
