import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rmdir } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Publish an already populated directory in one rename. Never remove a lock
// recursively: another waiter could already own it when cleanup runs.
async function release(dir, marker) {
  if (marker) await rmdir(join(dir, marker)).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  await rmdir(dir).catch((error) => {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
  })
}

async function recover(dir) {
  const entries = await readdir(dir)
  if (!entries.length) return release(dir)
  const [owner, pid, id] = entries[0].split('_')
  if (entries.length !== 1 || owner !== machine || !/^[1-9]\d{0,9}$/.test(pid) || !id) return
  try { process.kill(Number(pid), 0) } catch (error) {
    // Never expire a live process merely because it was paused.
    if (error.code === 'ESRCH') await release(dir, entries[0])
  }
}

const machine = Buffer.from(hostname().toLowerCase()).toString('hex')
export async function withVaultLock(dir, fn, timeoutMs = 15000) {
  const lock = join(dir, 'vault.lock')
  const id = randomUUID()
  const marker = `${machine}_${process.pid}_${id}`
  const pending = join(dir, '.lock-' + id)
  await mkdir(pending, { mode: 0o700 })
  let acquired = false
  try {
    // An empty child directory is the unique ownership token.
    await mkdir(join(pending, marker), { mode: 0o700 })
    const deadline = Date.now() + timeoutMs
    while (!acquired) {
      try {
        await rename(pending, lock)
        acquired = true
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) throw error
        if (Date.now() >= deadline) throw new Error('Vault busy. Another process holds vault.lock. Retry shortly.')
        try { await recover(lock) } catch (err) {
          if (!['ENOENT', 'EPERM', 'EACCES'].includes(err.code)) throw err
        }
        await delay(12 + Math.floor(Math.random() * 32))
      }
    }
    return await fn()
  } finally {
    await release(acquired ? lock : pending, marker)
  }
}
