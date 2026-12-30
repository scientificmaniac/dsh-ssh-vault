import { randomUUID } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import { win32 as path, posix } from 'node:path'
import { startBackgroundJob } from './background.js'
import { selectHosts } from './hosts.js'
import { runBatch } from './operations.js'
import { validateSync } from './rsync.js'
import { batchDestinations, validateTransfer } from './transfer.js'
import { withVaultLock } from './vault-lock.js'

const lifetime = 300000

// Hold one lock for the entire application, before taking individual host
// locks. Independent pairs inside that application may run concurrently.
async function applyLocked(vault, signal, task) {
  const dir = path.join(await vault.ensureDir(), 'sync-lock')
  await mkdir(dir, { recursive: true })
  return withVaultLock(dir, task, undefined, signal)
}

async function selectPairs(vault, args, cwd) {
  if ([args.host, args.hosts, args.tag].filter((v) => v !== undefined).length !== 1) {
    throw new Error('Choose exactly one of host, hosts or tag.')
  }
  if (args.host !== undefined) {
    validateSync(args)
    return [{ ...args, local: path.resolve(cwd, args.local) }]
  }
  if (args.tag !== undefined && (typeof args.tag !== 'string' || !args.tag.trim())) throw new Error('An empty tag cannot select hosts.')
  const records = await vault.list()
  const aliases = args.tag !== undefined ? selectHosts(records, { tag: args.tag }).map((h) => h.alias) : args.hosts
  if (typeof args.local !== 'string' || !args.local.split(/[\\/]/).includes('{host}')) {
    throw new Error('Batch bidirectional sync needs a separate {host} directory, e.g. work/{host}.')
  }
  const destinations = batchDestinations({ ...args, direction: 'download' }, aliases)
  if (args.resolutions !== undefined && (!Array.isArray(args.resolutions) || args.resolutions.length > 1000
    || args.resolutions.some((item) => !destinations.has(item?.host)))) {
    throw new Error('Give every batch resolution a host from this selection.')
  }
  const pairs = []
  const roots = [], targets = new Set()
  for (const [host, { local }] of destinations) {
    const record = records.find((item) => item.alias === host)
    if (!record) throw new Error(`Unknown SSH host: ${host}`)
    const pair = { ...args, host, hosts: undefined, tag: undefined, local: path.resolve(cwd, local),
      resolutions: args.resolutions?.filter((choice) => choice.host === host) }
    validateSync(pair)
    const root = (await realpath(pair.local)).normalize('NFC').toUpperCase()
    if (roots.some((other) => root === other || root.startsWith(other + '\\') || other.startsWith(root + '\\'))) {
      throw new Error('Batch working directories must not overlap.')
    }
    roots.push(root)
    const target = JSON.stringify([record.jump || '', record.host.toLowerCase(), record.port, posix.normalize(args.remote)])
    if (targets.has(target)) throw new Error('Two selected aliases target the same remote directory.')
    targets.add(target)
    pairs.push(pair)
  }
  return pairs
}

export function createSyncDispatcher({ vault, transferOne, jobs, maxOutputBytes, tasks }) {
  const approvals = new Map()
  return async function dispatch(args, exec) {
    exec.signal?.throwIfAborted()
    if (args.run_in_background !== undefined && typeof args.run_in_background !== 'boolean') throw new Error('Invalid run_in_background.')
    const background = args.run_in_background === true
    const owner = exec.agent?.id
    const cwd = exec.agent?.session?.header?.cwd ?? process.cwd()
    const batch = args.host === undefined
    validateTransfer({ retries: args.retries, limit_kbps: args.limit_kbps })
    const pairs = await selectPairs(vault, { ...args, run_in_background: false }, cwd)
    exec.signal?.throwIfAborted()
    const byHost = new Map(pairs.map((pair) => [pair.host, pair]))
    const aliases = [...byHost.keys()]
    const selection = JSON.stringify([owner, [...aliases].sort()])
    for (const [code, entry] of approvals) if (entry.expires <= Date.now()) approvals.delete(code)

    const group = async (context) => {
      const prior = approvals.get(args.confirm_sync)
      if (!args.dry_run) {
        if (!prior || prior.selection !== selection || prior.expires <= Date.now()) {
          throw new Error('Expired batch approval or changed host selection. Preview the whole batch again.')
        }
        approvals.delete(args.confirm_sync)
      }
      const plans = prior?.plans ?? new Map()
      // Keep the preflight reservations until each pair commits. A later
      // pair must still fit even if an earlier one saves optional text.
      const historyGrowth = new Map()
      const phase = async (name) => {
        let success = 0
        const text = await runBatch(aliases, args.concurrency, context.signal, async (host) => {
          const result = await transferOne(byHost.get(host), {
            ...context, syncBatch: { plans, phase: name, historyGrowth },
            preview: (chunk, channel) => context.preview?.(`[${host}] ${chunk}`, channel),
          })
          if (result.ok) success++
          context.preview?.(`[${host}] ${name} ${result.ok ? 'complete' : 'failed'}\n`, result.ok ? 'stdout' : 'stderr')
          return result
        })
        return { ok: success === aliases.length, text }
      }
      if (!args.dry_run) {
        context.preview?.('Rechecking every host before applying the batch…\n', 'stdout')
        const checked = await phase('preflight')
        if (!checked.ok) return { ok: false, text: checked.text + '\nBatch blocked. No changes applied. Preview again.' }
        if (prior.expires <= Date.now()) throw new Error('Batch confirmation expired during preflight. No changes applied.')
        const applied = await phase('apply')
        if (!applied.ok) applied.text += '\nSome pairs may already have synced. Inspect the per-host results and preview again.'
        return applied
      }
      const preview = await phase('preview')
      if (!preview.ok || plans.size !== aliases.length) {
        preview.text += '\nNo batch code issued. Resolve all errors and conflicts, then preview again.'
        return preview
      }
      if (maxOutputBytes > 0 && Buffer.byteLength(preview.text) > maxOutputBytes) {
        throw new Error('Batch preview exceeds the output limit. Select fewer hosts or narrow the directory scope.')
      }
      const code = randomUUID()
      if (approvals.size >= 32) approvals.delete(approvals.keys().next().value)
      approvals.set(code, { selection, plans, expires: Date.now() + lifetime })
      preview.text += `\nAfter user approval, repeat the batch with dry_run=false and confirm_sync="${code}" within 5 minutes.`
      return preview
    }

    const perform = async (signal, preview) => {
      const context = { signal, preview, agent: { id: owner }, syncJob: background }
      const run = () => batch ? group(context) : transferOne(pairs[0], context)
      signal?.throwIfAborted()
      return args.dry_run ? run() : applyLocked(vault, signal, run)
    }
    if (!background) return (await perform(exec.signal, exec.preview)).text
    const registry = jobs()
    if (!registry) throw new Error('Background jobs are unavailable.')
    const label = batch ? `${aliases.length} hosts` : aliases[0]
    const id = await startBackgroundJob(registry, { record: { alias: label }, command: `rsync bidirectional ${args.dry_run ? 'preview' : 'apply'}` }, {
      tasks, kind: args.dry_run ? 'syncPreview' : 'syncApply', count: batch ? aliases.length : undefined,
      owner, runner: async ({ signal, onData }) => {
        const result = await perform(signal, onData)
        signal.throwIfAborted()
        onData(result.text + '\n', 'stdout')
        return { exitCode: result.ok ? 0 : 1, notes: [] }
      },
    })
    return `Started bidirectional sync job ${id}. Read the plan or result with job_output and stop with job_kill.`
  }
}
