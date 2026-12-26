// Opt-in live verification for dsh-ssh-vault 2.8.0.
// Requires the two CentOS 7 VMs and win10 to be running and trusted by the user's vault.
// Only encrypted vault files/known_hosts are copied; OpenSSH reads key files in place.
// All remote changes are confined to one random /tmp directory and removed at the end.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Vault, defaultVaultDir } from '../lib/vault.js'
import { shellQuote } from '../lib/ssh.js'
import { apply } from '../index.js'

let passed = 0
const ok = (condition, name, detail = '') => {
  if (!condition) throw new Error(`FAIL ${name}${detail ? ': ' + String(detail).slice(-1800) : ''}`)
  passed += 1
  console.log('ok:', name)
}
const sha = (value) => createHash('sha256').update(value).digest('hex')
const codeOf = (text) => /confirm_sync="([0-9a-f-]{36})"/.exec(text)?.[1]
const copyLocal = async (root, name, value) => {
  const file = join(root, name)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, value)
}
const readLocal = (root, name) => readFile(join(root, name))

// Minimal Harness job registry contract used by registerSshJob. The plugin only
// receives ctx.jobs; the real host renders job_output/job_kill over this API.
function createJobs() {
  let sequence = 0
  const records = new Map()
  return {
    records,
    start(spec) {
      const id = `sync-job-${++sequence}`
      const record = { id, spec, status: 'running', lines: [], detail: '', progressSeen: false }
      records.set(id, record)
      const job = {
        append(text, { channel = 'stdout' } = {}) {
          if (record.status !== 'running' && record.status !== 'cancelling') return
          record.lines.push({ channel, text: String(text) })
        },
      }
      let hooks
      try {
        hooks = spec.run(job)
      } catch (error) {
        record.status = 'failed'
        record.detail = error.message
        return id
      }
      record.hooks = hooks
      Promise.resolve(hooks.done).then((result) => {
        record.detail = result?.detail ?? ''
        if (record.status === 'running' || record.status === 'cancelling') record.status = result?.status ?? 'completed'
      }, (error) => {
        record.status = 'failed'
        record.detail = error.message
      })
      return id
    },
    output(id) {
      const record = records.get(id)
      if (!record) throw new Error('Unknown background job: ' + id)
      const output = record.lines.map(({ text }) => text).join('')
      if (record.status === 'running' && output.length) record.progressSeen = true
      return { status: record.status, output, detail: record.detail }
    },
    async read(id) {
      let snapshot = this.output(id)
      while (snapshot.status === 'running' || snapshot.status === 'cancelling') {
        await delay(4)
        snapshot = this.output(id)
      }
      return snapshot
    },
    kill(id) {
      const record = records.get(id)
      if (!record || record.status !== 'running') return false
      record.status = 'cancelling'
      record.hooks?.cancel?.()
      return true
    },
  }
}

const startedAt = new Date()
const base = await mkdtemp(join(tmpdir(), 'dsh-280-'))
const tag = randomUUID()
const remoteParent = '/tmp/dsh-280-' + randomUUID()
const jobs = createJobs()
const tools = new Map()
const effects = []
const ctx = {
  tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  effect(setup) { const close = setup(); if (close) effects.push(close) },
  inject() {},
  get(name) { return name === 'jobs' ? jobs : undefined },
}
const call = (name, args) => tools.get(name).execute(args, { callId: randomUUID() })
const shutdown = async () => { while (effects.length) await effects.pop()() }
const activate = (vaultDir) => apply(ctx, { vaultDir, keyProtection: 'dpapi', sshConfigFile: 'none',
  vmControl: false, connectTimeoutSec: 10, defaultTimeoutMs: 30000, audit: true,
  rsyncExecutable: 'C:\\msys64\\usr\\bin\\rsync.exe', rsyncPathStyle: 'msys' })
const source = new Vault({ dir: join(base, 'source') })
const dir = join(base, 'work')
const work = new Vault({ dir })
let cleanupRemote = false
let activated = false

async function mustError(task, pattern, name) {
  let message = ''
  try { await task() } catch (error) { message = error instanceof Error ? error.message : String(error) }
  ok(message !== '' && pattern.test(message), name, message)
  return message
}
async function remoteRun(host, command) {
  return call('ssh_run', { host, command, sudo: false })
}
async function remoteRead(host, file) {
  const result = await remoteRun(host, `printf DSHREAD_BEGIN; base64 -w0 -- ${shellQuote(file)}; printf DSHREAD_END`)
  const match = /DSHREAD_BEGIN([A-Za-z0-9+/=]*)DSHREAD_END/.exec(result)
  if (!match) throw new Error('Cannot decode remote test file from ' + host)
  return Buffer.from(match[1], 'base64')
}
async function remoteWrite(host, file, data) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')
  const payload = bytes.toString('base64')
  await remoteRun(host, `mkdir -p -- ${shellQuote(posix.dirname(file))} && printf '%s' ${shellQuote(payload)} | base64 -d > ${shellQuote(file)}`)
}
async function remoteAbsent(host, file) {
  const result = await remoteRun(host, `test ! -e ${shellQuote(file)} && echo DSH_ABSENT`)
  return result.includes('DSH_ABSENT')
}
async function pairId(alias, localRoot, remoteRoot, exclude = []) {
  const record = await work.get(alias)
  const workingDir = await realpath(localRoot)
  const root = posix.normalize(remoteRoot).replace(/\/+$/, '')
  const rules = [...new Set(exclude.map((rule) => rule.replace(/\/$/, '')))].sort()
  return sha(JSON.stringify([record.alias, record.host, record.port, record.username, record.jump || '', workingDir, root, rules]))
}
async function baseline(alias, localRoot, remoteRoot, exclude = []) {
  return work.syncBase(await work.get(alias), await pairId(alias, localRoot, remoteRoot, exclude))
}
const sharedBase = [
  'batch title', 'alpha original', 'beta original', 'gamma original', 'delta original', 'batch tail', '',
].join('\n')

try {
  await source.ensureDir()
  for (const file of ['vault.json', 'key.json', 'known_hosts']) {
    await copyFile(join(defaultVaultDir(), file), join(source.dir, file))
  }
  await work.ensureDir()
  await copyFile(source.knownHostsPath, work.knownHostsPath)
  const records = {}
  for (const alias of ['centos', 'centos_desktop', 'win10']) {
    const h = await source.get(alias)
    if (!h || h.jump) throw new Error('Expected a direct saved VM for ' + alias)
    records[alias] = h
    await work.put({ alias, host: h.host, username: h.username, auth: h.auth, port: h.port,
      tags: alias === 'win10' ? ['mixed280'] : ['bidir280', 'mixed280'],
      hostKeyPolicy: 'strict', shell: alias === 'win10' ? 'powershell,cmd' : 'bash' })
  }
  source.dispose()
  activate(dir)
  activated = true
  for (const host of ['centos', 'centos_desktop']) {
    const probe = await remoteRun(host, `printf DSH_VM; test -x /usr/bin/rsync && /usr/bin/rsync --version | head -1`)
    ok(probe.includes('DSH_VM') && probe.includes('version 3.1.2'), `POSIX test endpoint ${host} ready`)
  }
  cleanupRemote = true

  // ---------- A. Single-host foreground: encrypted baseline -> automatic merge -> reload -> manual conflict ----------
  const single = join(base, 'single', 'centos')
  const singleRemote = `${remoteParent}/single`
  await mkdir(single, { recursive: true })
  await remoteRun('centos', `mkdir -p -- ${shellQuote(singleRemote + '/docs')}`)
  const basePlan = ['title', 'baseline-secret-marker-2f9a', 'line2 original', 'line3 original', 'line4 original', 'tail', ''].join('\n')
  const localPlan = basePlan
  const notes = '中文基线\n第二行\n第三行\n'
  const binaryBase = Buffer.from(Array.from({ length: 48 }, (_, i) => i))
  const largeSize = 48 * 1024 * 1024
  const large = Buffer.alloc(largeSize, 0x41)
  await copyLocal(single, 'docs/plan.txt', basePlan)
  await copyLocal(single, 'notes.txt', notes)
  await copyLocal(single, 'blob.bin', binaryBase)
  await copyLocal(single, 'large.bin', large)
  await remoteWrite('centos', singleRemote + '/docs/plan.txt', basePlan)
  await remoteWrite('centos', singleRemote + '/notes.txt', notes)
  await remoteWrite('centos', singleRemote + '/blob.bin', binaryBase)
  const largeCommand = `mkdir -p -- ${shellQuote(singleRemote)} && head -c ${largeSize} /dev/zero | tr '\\000' 'A' > ${shellQuote(singleRemote + '/large.bin')}`
  await remoteRun('centos', largeCommand)
  ok((await remoteRun('centos', `sha256sum -- ${shellQuote(singleRemote + '/large.bin')}`)).includes(sha(large)),
    'setup: large baseline is identical on both endpoints')

  const singleArgs = (extra = {}) => ({ method: 'rsync', direction: 'bidirectional', recursive: true,
    host: 'centos', local: single, remote: singleRemote, conflict: 'merge_text', ...extra })
  ok((await baseline('centos', single, singleRemote)).length === 0, 'preview starts without a sync baseline')
  const baselinePreview = await call('ssh_transfer', singleArgs({ dry_run: true }))
  const baselineCode = codeOf(baselinePreview)
  ok(baselinePreview.includes('Directories match.') && baselinePreview.includes('Text merge enabled.') && baselineCode,
    'foreground preview: identical directories, opt-in merge_text and one-use code', baselinePreview)
  ok((await baseline('centos', single, singleRemote)).length === 0, 'preview does not save a baseline before approval')
  const baselineApply = await call('ssh_transfer', singleArgs({ dry_run: false, confirm_sync: baselineCode }))
  ok(baselineApply.includes('Stored 2 text ancestors for 4 tracked files.') && baselineApply.includes('Both directories verified. Common baseline saved.'),
    'foreground apply: baseline saved and text ancestors captured', baselineApply)
  let rows = await baseline('centos', single, singleRemote)
  ok(rows.some(([name, , text]) => name === 'docs/plan.txt' && text === basePlan)
    && rows.some(([name, , text]) => name === 'notes.txt' && text === notes)
    && rows.some(([name, , text]) => name === 'blob.bin' && text === undefined)
    && rows.some(([name, , text]) => name === 'large.bin' && text === undefined),
  'encrypted baseline: only eligible small UTF-8 files carry text ancestors')
  const rawVault = await readFile(join(dir, 'vault.json'), 'utf8')
  ok(!rawVault.includes('baseline-secret-marker-2f9a') && !rawVault.includes('中文基线') && !rawVault.includes('docs/plan.txt'),
    'vault at rest does not expose text ancestors, UTF-8 content or relative paths')
  await mustError(() => call('ssh_transfer', singleArgs({ dry_run: false, confirm_sync: baselineCode })),
    /Invalid, mismatched or expired confirm_sync/, 'single-host confirmation is one-use')
  ok((await readLocal(single, 'docs/plan.txt')).toString() === basePlan, 'rejected replay did not alter files')

  // Non-overlapping edits on both sides.
  await copyLocal(single, 'docs/plan.txt', localPlan.replace('baseline-secret-marker-2f9a', 'line1 LOCAL'))
  await remoteWrite('centos', singleRemote + '/docs/plan.txt', basePlan.replace('line3 original', 'line3 REMOTE'))
  const mergePreview = await call('ssh_transfer', singleArgs({ dry_run: true }))
  const mergeCode = codeOf(mergePreview)
  ok(mergeCode && /merge "docs\/plan\.txt" \(both edited,.+merged=[a-f0-9]{12}\)/.test(mergePreview),
    'foreground merge preview: non-overlapping edits planned as merge with digest', mergePreview)
  ok((await readLocal(single, 'docs/plan.txt')).toString() !== (await remoteRead('centos', singleRemote + '/docs/plan.txt')).toString()
    && !(await readdir(single)).includes('.dsh-sync-backups'), 'merge preview leaves both versions untouched and creates no backup')
  rows = await baseline('centos', single, singleRemote)
  ok(rows.find(([name]) => name === 'docs/plan.txt')?.[2] === basePlan, 'merge preview leaves the previous ancestor unchanged')
  const mergeApply = await call('ssh_transfer', singleArgs({ dry_run: false, confirm_sync: mergeCode }))
  const expectedMerge = ['title', 'line1 LOCAL', 'line2 original', 'line3 REMOTE', 'line4 original', 'tail', ''].join('\n')
  ok(mergeApply.includes('Stored') && mergeApply.includes('Backup on each affected receiver:') && mergeApply.includes('Both directories verified.'),
    'foreground merge apply reports verified trees and backups', mergeApply)
  ok((await readLocal(single, 'docs/plan.txt')).toString() === expectedMerge
    && (await remoteRead('centos', singleRemote + '/docs/plan.txt')).toString() === expectedMerge, 'merged UTF-8/LF text equals on local and remote')
  const localBackupRoot = join(single, '.dsh-sync-backups')
  const [backupId] = await readdir(localBackupRoot)
  ok((await readLocal(localBackupRoot, join(backupId, 'replaced', 'docs', 'plan.txt'))).toString()
    === localPlan.replace('baseline-secret-marker-2f9a', 'line1 LOCAL'),
    'merge preserves the pre-merge local original as the receiver-side backup')
  ok((await remoteRead('centos', `${singleRemote}/.dsh-sync-backups/${backupId}/replaced/docs/plan.txt`)).toString()
    === basePlan.replace('line3 original', 'line3 REMOTE'), 'merge preserves the pre-merge remote original in the same backup batch')
  rows = await baseline('centos', single, singleRemote)
  ok(rows.find(([name]) => name === 'docs/plan.txt')?.[2] === expectedMerge, 'confirmed merge advances the encrypted text ancestor')
  ok(!(await readFile(join(dir, 'vault.json'), 'utf8')).includes('line3 REMOTE'), 'new merged text is encrypted at rest')

  // Reload the plugin against the same vault: history must survive, not just process memory.
  await shutdown()
  tools.clear()
  activate(dir)
  ok((await baseline('centos', single, singleRemote)).find(([name]) => name === 'docs/plan.txt')?.[2] === expectedMerge,
    'reload: encrypted baseline remains readable by a fresh plugin instance')
  await copyLocal(single, 'docs/plan.txt', expectedMerge.replace('line2 original', 'line2 LOCAL_RELOAD'))
  await remoteWrite('centos', singleRemote + '/docs/plan.txt', expectedMerge.replace('line4 original', 'line4 REMOTE_RELOAD'))
  const reloadPreview = await call('ssh_transfer', singleArgs({ dry_run: true }))
  const reloadCode = codeOf(reloadPreview)
  ok(reloadCode && reloadPreview.includes('merge "docs/plan.txt"'), 'reload: second divergent edit is still auto-merged against the persisted ancestor', reloadPreview)
  const reloadApply = await call('ssh_transfer', singleArgs({ dry_run: false, confirm_sync: reloadCode }))
  const expectedReload = ['title', 'line1 LOCAL', 'line2 LOCAL_RELOAD', 'line3 REMOTE', 'line4 REMOTE_RELOAD', 'tail', ''].join('\n')
  ok(reloadApply.includes('Both directories verified.') && (await readLocal(single, 'docs/plan.txt')).toString() === expectedReload
    && (await remoteRead('centos', singleRemote + '/docs/plan.txt')).toString() === expectedReload,
  'reload: second merge is byte-identical on both endpoints')
  const backupsBeforeManual = (await readdir(localBackupRoot)).sort()
  ok(backupsBeforeManual.length === 2 && backupsBeforeManual.includes(backupId),
    'each accepted merge retains its own local backup batch', backupsBeforeManual)

  // Overlapping text and a binary both remain manual, then explicit per-path resolutions finish them.
  const localVariant = expectedReload.replace('tail', 'tail LOCAL_CHOICE')
  const remoteVariant = expectedReload.replace('tail', 'tail REMOTE_CHOICE')
  const blobLocal = Buffer.from(binaryBase); blobLocal[10] = 0x6c
  const blobRemote = Buffer.from(binaryBase); blobRemote[20] = 0x72
  await copyLocal(single, 'docs/plan.txt', localVariant)
  await copyLocal(single, 'blob.bin', blobLocal)
  await remoteWrite('centos', singleRemote + '/docs/plan.txt', remoteVariant)
  await remoteWrite('centos', singleRemote + '/blob.bin', blobRemote)
  const conflictPreview = await call('ssh_transfer', singleArgs({ dry_run: true }))
  ok(!codeOf(conflictPreview) && conflictPreview.includes('conflict=2')
    && /conflict "docs\/plan\.txt".*overlapping or ambiguous edits/.test(conflictPreview)
    && /conflict "blob\.bin".*(?:no text baseline|unsupported text)/.test(conflictPreview) && conflictPreview.includes('No changes made.'),
  'merge_text refuses overlapping edits and NUL/binary data, issuing no code', conflictPreview)
  ok((await readLocal(single, 'docs/plan.txt')).toString() === localVariant
    && (await remoteRead('centos', singleRemote + '/docs/plan.txt')).toString() === remoteVariant
    && (await readLocal(single, 'blob.bin')).equals(blobLocal) && (await remoteRead('centos', singleRemote + '/blob.bin')).equals(blobRemote),
  'conflicted working copies remain intact on both sides')
  rows = await baseline('centos', single, singleRemote)
  ok(rows.find(([name]) => name === 'docs/plan.txt')?.[2] === expectedReload, 'unresolved conflict does not advance the ancestor')
  const choices = [{ path: 'docs/plan.txt', keep: 'remote' }, { path: 'blob.bin', keep: 'local' }]
  const resolvedPreview = await call('ssh_transfer', singleArgs({ dry_run: true, resolutions: choices }))
  const resolvedCode = codeOf(resolvedPreview)
  ok(resolvedCode && resolvedPreview.includes('conflict="0"') === false
    && /download "docs\/plan\.txt" \(both edited/.test(resolvedPreview) && /upload "blob\.bin" \(both edited/.test(resolvedPreview),
  'manual per-file resolutions take precedence over merge_text and allow preview', resolvedPreview)
  const resolvedApply = await call('ssh_transfer', singleArgs({ dry_run: false, confirm_sync: resolvedCode, resolutions: choices }))
  ok(resolvedApply.includes('Both directories verified.')
    && (await readLocal(single, 'docs/plan.txt')).toString() === remoteVariant
    && (await remoteRead('centos', singleRemote + '/docs/plan.txt')).toString() === remoteVariant
    && (await readLocal(single, 'blob.bin')).equals(blobLocal) && (await remoteRead('centos', singleRemote + '/blob.bin')).equals(blobLocal),
  'explicit unresolved choices are applied consistently: text=remote, binary=local')
  const backupDirs = (await readdir(localBackupRoot)).sort()
  ok(backupDirs.length === backupsBeforeManual.length + 1, 'manual resolution created a separate backup batch', backupDirs)
  const manualBackup = backupDirs.find((name) => !backupsBeforeManual.includes(name))
  ok((await readLocal(localBackupRoot, join(manualBackup, 'replaced', 'docs', 'plan.txt'))).toString() === localVariant
    && (await remoteRead('centos', `${singleRemote}/.dsh-sync-backups/${manualBackup}/replaced/blob.bin`)).equals(blobRemote),
  'manual overrides also preserve each receiver-side original')
  rows = await baseline('centos', single, singleRemote)
  ok(rows.find(([name]) => name === 'docs/plan.txt')?.[2] === remoteVariant && rows.find(([name]) => name === 'blob.bin')?.[2] === undefined,
    'manual resolution advances hashes and stores only eligible final text as ancestor')

  // ---------- B. Background preview -> job_output progress -> background apply ----------
  const backgroundFile = 'from-local-bg.txt'
  const backgroundBytes = Buffer.from('created for background sync 2.8.0\n')
  await copyLocal(single, backgroundFile, backgroundBytes)
  const bgPreview = await call('ssh_transfer', singleArgs({ dry_run: true, run_in_background: true }))
  const bgPreviewId = /Started bidirectional sync job ([\w-]+)\./.exec(bgPreview)?.[1]
  ok(bgPreviewId && jobs.records.has(bgPreviewId), 'background preview returns a registered job id', bgPreview)
  const previewSnapshots = []
  while (jobs.output(bgPreviewId).status === 'running') {
    previewSnapshots.push(jobs.output(bgPreviewId))
    await delay(5)
  }
  const bgPreviewDone = await jobs.read(bgPreviewId)
  previewSnapshots.push(bgPreviewDone)
  const previewProgress = previewSnapshots.filter((s) => s.status === 'running' && s.output.length > 0)
  ok(bgPreviewDone.status === 'completed' && previewProgress.some((s) => s.output.includes('Reading local SHA-256 inventory')),
    'job_output observed live inventory progress while the preview was running',
    previewSnapshots.map((s) => s.status + ':' + s.output.length).join(','))
  const bgPreviewCode = codeOf(bgPreviewDone.output)
  ok(bgPreviewCode && bgPreviewDone.output.includes('upload "from-local-bg.txt"'), 'completed background preview exposes plan and one-use code through job_output', bgPreviewDone.output)
  ok(await remoteAbsent('centos', singleRemote + '/' + backgroundFile), 'background preview did not write the new file')
  const bgApply = await call('ssh_transfer', singleArgs({ dry_run: false, confirm_sync: bgPreviewCode, run_in_background: true }))
  const bgApplyId = /Started bidirectional sync job ([\w-]+)\./.exec(bgApply)?.[1]
  ok(bgApplyId && bgApplyId !== bgPreviewId, 'background execution registers a separate job', bgApply)
  const bgApplyDone = await jobs.read(bgApplyId)
  ok(bgApplyDone.status === 'completed' && bgApplyDone.output.includes('Both directories verified. Common baseline saved.') && bgApplyDone.output.includes('upload "from-local-bg.txt"'),
    'background apply completes and its final output is read with job_output', bgApplyDone)
  ok((await remoteRead('centos', singleRemote + '/' + backgroundFile)).equals(backgroundBytes), 'background apply produced the real remote file')
  ok((await baseline('centos', single, singleRemote)).some(([name]) => name === backgroundFile), 'background apply advanced the common baseline')
  // Cancel a background execution immediately after it starts: the controller must abort, not report success.
  const cancelFile = 'cancel-not-delivered.bin'
  await copyLocal(single, cancelFile, Buffer.alloc(1024 * 1024, 0x5a))
  const cancelPreview = await call('ssh_transfer', singleArgs({ dry_run: true, run_in_background: true }))
  const cancelPreviewId = /Started bidirectional sync job ([\w-]+)\./.exec(cancelPreview)?.[1]
  const cancelPreviewDone = await jobs.read(cancelPreviewId)
  const cancelCode = codeOf(cancelPreviewDone.output)
  ok(cancelPreviewDone.status === 'completed' && cancelCode && cancelPreviewDone.output.includes(`upload "${cancelFile}"`),
    'background preview planned the cancellable upload', cancelPreviewDone.output)
  const cancelJob = await call('ssh_transfer', singleArgs({ dry_run: false, confirm_sync: cancelCode, run_in_background: true }))
  const cancelId = /Started bidirectional sync job ([\w-]+)\./.exec(cancelJob)?.[1]
  const killed = await (async () => {
    for (let i = 0; i < 100; i++) {
      if (jobs.kill(cancelId)) return true
      if (jobs.output(cancelId).status === 'completed') return false
      await delay(1)
    }
    return false
  })()
  const cancelDone = await jobs.read(cancelId)
  ok(killed && cancelDone.status === 'killed', 'job_kill aborts the approved background execution', JSON.stringify(cancelDone))
  await delay(300)
  ok(await remoteAbsent('centos', singleRemote + '/' + cancelFile), 'cancelled background execution did not write the approved new file')
  ok(!(await baseline('centos', single, singleRemote)).some(([name]) => name === cancelFile), 'cancelled execution did not advance the baseline')
  ok((await readLocal(single, cancelFile)).length === 1024 * 1024, 'cancelled execution leaves the local source intact')

  // ---------- C. Windows: fail closed for POSIX-only rsync capabilities ----------
  const winLocal = join(base, 'native', 'win10')
  await mkdir(winLocal, { recursive: true })
  await copyLocal(winLocal, 'win-only.txt', 'windows local content\n')
  const winArgs = { method: 'rsync', direction: 'bidirectional', recursive: true, host: 'win10', local: winLocal,
    remote: `${remoteParent}/win-only`, conflict: 'merge_text' }
  await mustError(() => call('ssh_transfer', { ...winArgs, dry_run: true }), /rsync requires a POSIX SSH server with rsync installed/,
    'Windows native: bidirectional merge_text preview rejected explicitly')
  const jobCount = jobs.records.size
  const winBg = await call('ssh_transfer', { ...winArgs, dry_run: true, run_in_background: true })
  const winBgId = /job ([\w-]+)/i.exec(winBg)?.[1]
  ok(winBgId && jobs.records.size === jobCount + 1, 'Windows native: background request is registered for explicit terminal failure', winBg)
  const winBgDone = await jobs.read(winBgId)
  ok(winBgDone.status !== 'completed' && /rsync requires a POSIX SSH server with rsync installed/.test(winBgDone.output + winBgDone.detail),
    'Windows native: background job fails closed with the same explicit POSIX/rsync requirement', JSON.stringify(winBgDone))

  // ---------- D. Real two-host batch: tag selection, independent baselines, concurrent text merges ----------
  const batchRoot = `${remoteParent}/batch/tree`
  const batchLocalTemplate = join(base, 'batch', '{host}')
  const batchHosts = ['centos', 'centos_desktop']
  for (const alias of batchHosts) {
    const localRoot = join(base, 'batch', alias)
    await mkdir(localRoot, { recursive: true })
    await remoteRun(alias, `mkdir -p -- ${shellQuote(batchRoot)}`)
    await copyLocal(localRoot, 'shared.txt', sharedBase)
    await copyLocal(localRoot, 'notes.txt', `notes from ${alias}\n`)
    await copyLocal(localRoot, `only-local-${alias}.txt`, `local side ${alias}\n`)
    await remoteWrite(alias, `${batchRoot}/shared.txt`, sharedBase)
    await remoteWrite(alias, `${batchRoot}/notes.txt`, `notes from ${alias}\n`)
    await remoteWrite(alias, `${batchRoot}/only-remote-${alias}.txt`, `remote side ${alias}\n`)
  }
  const batchArgs = (extra = {}) => {
    const args = { method: 'rsync', direction: 'bidirectional', recursive: true,
      tag: 'bidir280', concurrency: 2, local: batchLocalTemplate, remote: batchRoot, conflict: 'merge_text', ...extra }
    if (extra.hosts !== undefined) delete args.tag
    return args
  }

  // One unresolved pair must prevent a whole-batch code and any preview write.
  await copyLocal(join(base, 'batch', 'centos_desktop'), 'gate.bin', Buffer.from([0, 1, 2]))
  await remoteWrite('centos_desktop', `${batchRoot}/gate.bin`, Buffer.from([9, 8, 0, 7]))
  const blockedBatch = await call('ssh_transfer', batchArgs({ dry_run: true }))
  ok(!codeOf(blockedBatch) && blockedBatch.includes('conflict "gate.bin"') && blockedBatch.includes('No batch code issued'),
    'whole-batch gate: one unresolved host conflict blocks code issuance for the batch', blockedBatch)
  await rm(join(base, 'batch', 'centos_desktop', 'gate.bin'))
  await remoteRun('centos_desktop', `rm -f -- ${shellQuote(batchRoot + '/gate.bin')}`)
  for (const alias of batchHosts) {
    const localRoot = join(base, 'batch', alias)
    const remoteOnly = await remoteRead(alias, `${batchRoot}/only-remote-${alias}.txt`)
    ok(remoteOnly.toString() === `remote side ${alias}\n` && !(await readdir(localRoot)).includes(`only-remote-${alias}.txt`),
      `blocked batch made no changes on ${alias}`)
  }

  const batchPreview = await call('ssh_transfer', batchArgs({ dry_run: true }))
  const batchCode = codeOf(batchPreview)
  ok(batchCode && batchPreview.includes('Text merge enabled.') && batchPreview.includes('── centos [ok] ──') && batchPreview.includes('── centos_desktop [ok] ──'),
    'tag-selected two-host preview covers both real hosts and issues one batch code', batchPreview)
  for (const alias of batchHosts) {
    ok(/upload "only-local-[^"]+"/.test(batchPreview) && /download "only-remote-[^"]+"/.test(batchPreview), `batch preview has both transfer directions on ${alias}`)
  }
  ok((await baseline('centos', join(base, 'batch', 'centos'), batchRoot)).length === 0
    && (await baseline('centos_desktop', join(base, 'batch', 'centos_desktop'), batchRoot)).length === 0,
  'batch preview saved no host baseline before approval')
  const batchApply = await call('ssh_transfer', batchArgs({ dry_run: false, confirm_sync: batchCode, hosts: batchHosts }))
  ok((batchApply.match(/Both directories verified\. Common baseline saved\./g) ?? []).length === 2
    && batchApply.includes('── centos [ok] ──') && batchApply.includes('── centos_desktop [ok] ──'),
  'host-list confirmation applies both pairs and reports each verified tree', batchApply)
  for (const alias of batchHosts) {
    const localRoot = join(base, 'batch', alias)
    const localOnly = `local side ${alias}\n`
    const remoteOnly = `remote side ${alias}\n`
    ok((await readLocal(localRoot, `only-remote-${alias}.txt`)).toString() === remoteOnly
      && (await remoteRead(alias, `${batchRoot}/only-local-${alias}.txt`)).toString() === localOnly,
    `batch apply transferred both directions on ${alias}`)
    const rowsHost = await baseline(alias, localRoot, batchRoot)
    const names = rowsHost.map(([name]) => name).sort()
    ok(names.includes(`only-local-${alias}.txt`) && names.includes(`only-remote-${alias}.txt`) && names.includes('shared.txt')
      && !names.some((name) => name.includes('only-local-centos_desktop') && alias === 'centos'),
    `baseline for ${alias} contains only its own pair's inventory`)
    ok(rowsHost.find(([name]) => name === 'shared.txt')?.[2] === sharedBase, `independent encrypted text ancestor saved for ${alias}`)
  }
  const rowsA = await baseline('centos', join(base, 'batch', 'centos'), batchRoot)
  const rowsB = await baseline('centos_desktop', join(base, 'batch', 'centos_desktop'), batchRoot)
  ok(rowsA.some(([name]) => name === 'only-local-centos.txt') && !rowsA.some(([name]) => name === 'only-local-centos_desktop.txt')
    && rowsB.some(([name]) => name === 'only-local-centos_desktop.txt') && !rowsB.some(([name]) => name === 'only-local-centos.txt'),
  'two host-pair records are stored independently with no cross-host file leakage')
  await mustError(() => call('ssh_transfer', batchArgs({ dry_run: false, confirm_sync: batchCode, hosts: batchHosts })),
    /Expired batch approval|Invalid, mismatched or expired confirm_sync/, 'batch confirmation is consumed exactly once')
  const rawBatchVault = await readFile(join(dir, 'vault.json'), 'utf8')
  ok(!rawBatchVault.includes('remote side centos_desktop') && !rawBatchVault.includes('shared.txt'),
    'independent batch histories are encrypted at rest')

  // Divergent edits on both real hosts, merged concurrently in one approved batch.
  const batchEdits = {
    centos: {
      local: sharedBase.replace('alpha original', 'alpha centos-local'),
      remote: sharedBase.replace('gamma original', 'gamma centos-remote'),
      expected: sharedBase.replace('alpha original', 'alpha centos-local').replace('gamma original', 'gamma centos-remote'),
    },
    centos_desktop: {
      local: sharedBase.replace('delta original', 'delta desktop-local'),
      remote: sharedBase.replace('beta original', 'beta desktop-remote'),
      expected: sharedBase.replace('delta original', 'delta desktop-local').replace('beta original', 'beta desktop-remote'),
    },
  }
  for (const alias of batchHosts) {
    await copyLocal(join(base, 'batch', alias), 'shared.txt', batchEdits[alias].local)
    await remoteWrite(alias, `${batchRoot}/shared.txt`, batchEdits[alias].remote)
  }
  const batchMergePreview = await call('ssh_transfer', batchArgs({ dry_run: true }))
  const batchMergeCode = codeOf(batchMergePreview)
  ok(batchMergeCode && (batchMergePreview.match(/merge "shared\.txt" \(both edited,.+merged=[a-f0-9]{12}\)/g) ?? []).length === 2,
    'two-host merge preview resolves each host independently against its own ancestor', batchMergePreview)
  const batchMergeApply = await call('ssh_transfer', batchArgs({ dry_run: false, confirm_sync: batchMergeCode, hosts: batchHosts }))
  ok((batchMergeApply.match(/Both directories verified\./g) ?? []).length === 2,
    'concurrent batch apply verifies both merged pairs', batchMergeApply)
  for (const alias of batchHosts) {
    const localRoot = join(base, 'batch', alias)
    const expected = batchEdits[alias].expected
    ok((await readLocal(localRoot, 'shared.txt')).toString() === expected && (await remoteRead(alias, `${batchRoot}/shared.txt`)).toString() === expected,
      `real host ${alias} ends with its own distinct merged shared.txt`)
    const [hostBackup] = await readdir(join(localRoot, '.dsh-sync-backups'))
    ok((await readLocal(localRoot, join('.dsh-sync-backups', hostBackup, 'replaced', 'shared.txt'))).toString() === batchEdits[alias].local
      && (await remoteRead(alias, `${batchRoot}/.dsh-sync-backups/${hostBackup}/replaced/shared.txt`)).toString() === batchEdits[alias].remote,
    `real host ${alias} kept both pre-merge originals in its own backup batch`)
    const finalRows = await baseline(alias, localRoot, batchRoot)
    ok(finalRows.find(([name]) => name === 'shared.txt')?.[2] === expected, `batch merge advances ${alias}'s encrypted ancestor`)
  }

  // Mixed batch: centos can preview, Windows cannot; still no whole-batch code or centos write.
  const mixedRoot = `${remoteParent}/mixed/tree`
  for (const alias of ['centos', 'centos_desktop']) await remoteRun(alias, `mkdir -p -- ${shellQuote(mixedRoot)}`)
  for (const alias of ['centos', 'centos_desktop', 'win10']) {
    const localRoot = join(base, 'mixed', alias)
    await mkdir(localRoot, { recursive: true })
    await copyLocal(localRoot, `mixed-only-${alias}.txt`, `mixed batch local ${alias}\n`)
  }
  const mixed = await call('ssh_transfer', { method: 'rsync', direction: 'bidirectional', recursive: true, tag: 'mixed280',
    concurrency: 2, local: join(base, 'mixed', '{host}'), remote: mixedRoot, conflict: 'merge_text', dry_run: true })
  ok(!codeOf(mixed) && mixed.includes('win10') && mixed.includes('rsync requires a POSIX SSH server with rsync installed.')
    && mixed.includes('No batch code issued'), 'mixed CentOS + Windows batch fails closed without a batch code', mixed)
  ok(await remoteAbsent('centos', `${mixedRoot}/mixed-only-centos.txt`)
    && await remoteAbsent('centos_desktop', `${mixedRoot}/mixed-only-centos_desktop.txt`),
  'mixed batch made no change on either rsync-capable host')

  console.log(`\nSUMMARY ${passed} passed, 0 failed · ${new Date(startedAt).toISOString()} · ${new Date().toISOString()}`)
} finally {
  if (cleanupRemote) {
    for (const host of ['centos', 'centos_desktop']) {
      const script = `rm -rf -- ${shellQuote(remoteParent)} && test ! -e ${shellQuote(remoteParent)} && echo DSH_REMOVED`
      try {
        const result = await remoteRun(host, script)
        if (result.includes('DSH_REMOVED')) console.log('cleanup ok:', host, 'temporary remote tree removed')
        else { console.error('cleanup FAILED on', host); process.exitCode = 1 }
      } catch { console.error('cleanup FAILED on', host); process.exitCode = 1 }
    }
  }
  if (activated) await shutdown()
  work.dispose()
  source.dispose()
  await rm(base, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
}
