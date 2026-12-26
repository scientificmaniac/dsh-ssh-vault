import { lstat, mkdir, open, readFile, readdir, rmdir, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createPrivateFile } from './key-acl.js'

const MAX_FILES = 512
const MAX_BYTES = 8 * 1024 * 1024

async function info(file) {
  return lstat(file).catch((err) => {
    if (err.code !== 'ENOENT') throw err
  })
}

async function keyDirectory(dir) {
  const keys = join(dir, 'keys')
  const stat = await info(keys)
  if (stat && !stat.isDirectory()) throw new Error('Expected an ordinary vault keys directory.')
  return stat ? keys : null
}

function validateName(name) {
  if (typeof name !== 'string' || !/^[a-z0-9_.-]{1,200}$/i.test(name) || name.endsWith('.')
    || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)) throw new Error('Invalid vault key filename.')
}

function validateKey(name, bytes) {
  const head = bytes.toString('utf8', 0, 8192)
  const valid = name.endsWith('.pub') ? /^(?:ssh-|ecdsa-|sk-)\S+ [a-z0-9+/]+=*/i.test(head)
    : /^-----BEGIN (?:OPENSSH |RSA |DSA |EC |ENCRYPTED )?PRIVATE KEY-----/m.test(head)
  if (!valid) throw new Error('Unexpected file in keys/. Only SSH keys can be migrated.')
}

function records(data) {
  return [...Object.values(data.hosts), ...Object.values(data.sites)]
}

// Read only regular files directly in the vault. Never follow record paths.
export async function collectFiles(dir, data) {
  const keys = await keyDirectory(dir)
  const names = keys ? await readdir(keys) : []
  if (names.length > MAX_FILES) throw new Error('Too many keys for a full backup.')
  let remaining = MAX_BYTES
  async function read(file) {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > remaining) throw new Error('Invalid link or full backup over 8 MiB.')
    const bytes = await readFile(file)
    remaining -= bytes.length
    return bytes
  }
  data.files = []
  const paths = new Map()
  for (const name of names) {
    validateName(name)
    const bytes = await read(join(keys, name))
    validateKey(name, bytes)
    data.files.push({ name, data: bytes.toString('base64') })
    paths.set(resolve(keys, name).toLowerCase(), name)
  }
  for (const { auth } of records(data)) {
    if (auth?.type !== 'key') continue
    const cert = auth.certificatePath && paths.get(resolve(auth.certificatePath).toLowerCase())
    if (cert) {
      auth.managedCert = cert
      delete auth.certificatePath
    }
    const name = paths.get(resolve(auth.privateKeyPath).toLowerCase())
    if (name) {
      auth.managedKey = name
      delete auth.privateKeyPath
    }
  }
  const known = join(dir, 'known_hosts')
  if (await info(known)) data.knownHosts = (await read(known)).toString('base64')
}

// Build and validate the entire plan before making changes. Conflicts never
// overwrite keys or trust decisions, even when another writer wins a race.
export async function installFiles(dir, data, commit) {
  if (!Array.isArray(data.files) || data.files.length > MAX_FILES) throw new Error('Invalid key list.')
  const keys = join(dir, 'keys')
  await keyDirectory(dir)
  const plan = []
  const names = new Set()
  let remaining = MAX_BYTES
  const decode = (encoded) => {
    const bytes = Buffer.from(encoded, 'base64')
    remaining -= bytes.length
    if (remaining < 0 || bytes.toString('base64') !== encoded) throw new Error('Invalid backup file.')
    return bytes
  }
  for (const entry of data.files) {
    validateName(entry.name)
    const file = join(keys, entry.name)
    if (names.has(entry.name) || await info(file)) throw new Error('Key file conflict. Restore to an empty vault.')
    const bytes = decode(entry.data)
    validateKey(entry.name, bytes)
    names.add(entry.name)
    plan.push({ file, bytes, protect: !entry.name.endsWith('.pub') })
  }
  for (const { auth } of records(data)) {
    if (auth?.managedCert !== undefined) {
      if (auth.type !== 'key' || !names.has(auth.managedCert) || !auth.managedCert.endsWith('.pub')) throw new Error('Invalid certificate reference.')
      auth.certificatePath = resolve(keys, auth.managedCert)
      delete auth.managedCert
    }
    if (auth?.managedKey === undefined) continue
    if (auth.type !== 'key' || !names.has(auth.managedKey) || auth.managedKey.endsWith('.pub')) throw new Error('Invalid key reference.')
    auth.privateKeyPath = resolve(keys, auth.managedKey)
    delete auth.managedKey
  }
  if (data.knownHosts !== undefined) {
    const bytes = decode(data.knownHosts)
    const file = join(dir, 'known_hosts')
    const stat = await info(file)
    if (!stat && bytes.length) plan.push({ file, bytes })
    else if (stat && bytes.length && (!stat.isFile() || !(await readFile(file)).equals(bytes))) {
      throw new Error('Conflicting known_hosts. Restore to an empty vault.')
    }
  }
  const created = []
  const madeDir = names.size && await mkdir(keys, { recursive: true })
  try {
    for (const item of plan) {
      let handle
      if (item.protect) {
        await createPrivateFile(item.file)
        created.push(item)
        handle = await open(item.file, 'r+')
      } else {
        handle = await open(item.file, 'wx', 0o600)
        created.push(item)
      }
      try {
        await handle.writeFile(item.bytes)
      } finally { await handle.close() }
    }
    await commit()
  } catch (error) {
    for (const { file } of created.reverse()) await unlink(file)
    if (madeDir) await rmdir(keys).catch(() => {})
    throw error
  }
}
