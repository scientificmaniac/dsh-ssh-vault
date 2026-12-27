// Opt-in live verification for dsh-ssh-vault 2.9.0.
// Requires the saved CentOS 7.9 (stock rsync 3.1.2) and win10 VMs to be running.
// Only encrypted vault files and known_hosts are copied; OpenSSH reads keys in place.
// Remote writes are confined to one random /tmp directory and removed at the end.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Vault, defaultVaultDir } from '../lib/vault.js'
import { shellQuote } from '../lib/ssh.js'
import { t } from '../lib/i18n.js'
import { apply } from '../index.js'

let passed = 0
const ok = (condition, name, detail = '') => {
  if (!condition) throw new Error(`FAIL ${name}${detail ? ': ' + String(detail).slice(-2400) : ''}`)
  passed += 1
  console.log('ok:', name)
}
const sha = (value) => createHash('sha256').update(value).digest('hex')
const copyLocal = async (root, name, value) => {
  const file = join(root, name)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, value)
}
const readLocal = (root, name) => readFile(join(root, name))
const codeOf = (text) => /confirm_sync="([0-9a-f-]{36})"/.exec(text)?.[1]
const jobOf = (text) => /started background job ([\w-]+)/i.exec(text)?.[1]

// Minimal Harness job registry contract used by registerSshJob. The real host
// supplies job_output/job_kill over this API; this adapter only records results.
function createJobs() {
  let sequence = 0
  const records = new Map()
  return {
    records,
    start(spec) {
      const id = `live-job-${++sequence}`
      const record = { id, spec, status: 'running', lines: [], detail: '' }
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
        record.detail = error instanceof Error ? error.message : String(error)
      })
      return id
    },
    output(id) {
      const record = records.get(id)
      if (!record) throw new Error('Unknown background job: ' + id)
      return { status: record.status, output: record.lines.map(({ text }) => text).join(''), detail: record.detail }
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
const base = await mkdtemp(join(tmpdir(), 'dsh-290-'))
const remoteParent = '/tmp/dsh-290-' + randomUUID()
const jobs = createJobs()
const harnesses = []
const source = new Vault({ dir: join(base, 'source') })
const dir = join(base, 'work')
const work = new Vault({ dir })
const rsyncBase = { rsyncExecutable: 'C:\\msys64\\usr\\bin\\rsync.exe', rsyncPathStyle: 'msys' }
let cleanupRemote = false

// Each configuration gets an independent plugin instance/tool registry. All
// instances point at the same disposable test vault on this Windows test host.
async function getHarness(name, extra = {}) {
  const tools = new Map()
  const effects = []
  const ctx = {
    tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    effect(setup) { const close = setup(); if (close) effects.push(close) },
    inject() {},
    get(key) { return key === 'jobs' ? jobs : undefined },
  }
  await apply(ctx, { vaultDir: dir, keyProtection: 'dpapi', sshConfigFile: 'none',
    vmControl: false, connectTimeoutSec: 10, defaultTimeoutMs: 30000, audit: true, ...rsyncBase, ...extra })
  const harness = {
    call: (tool, args) => tools.get(tool).execute(args, { callId: randomUUID() }),
    async shutdown() { while (effects.length) await effects.pop()() },
  }
  harnesses.push(harness)
  console.log('harness ready:', name)
  return harness
}

const auto = await getHarness('rsyncMkpath=undefined (automatic compatibility)')
const rawRun = (args) => auto.call('ssh_run', { sudo: false, ...args })
const remoteRun = (host, command) => rawRun({ host, command })
const remoteRead = async (host, file) => {
  const result = await remoteRun(host, `printf DSHREAD_BEGIN; base64 -w0 -- ${shellQuote(file)}; printf DSHREAD_END`)
  const match = /DSHREAD_BEGIN([A-Za-z0-9+/=]*)DSHREAD_END/.exec(result)
  if (!match) throw new Error('Cannot decode remote test file from ' + host)
  return Buffer.from(match[1], 'base64')
}
const remoteWrite = async (host, file, data) => {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')
  const result = await remoteRun(host, `mkdir -p -- ${shellQuote(posix.dirname(file))} && printf '%s' ${shellQuote(bytes.toString('base64'))} | base64 -d > ${shellQuote(file)}`)
  if (result.startsWith('[exit code:')) throw new Error('Cannot write remote fixture: ' + result.slice(0, 300))
}
const remoteAbsent = async (host, file) => {
  const result = await remoteRun(host, `test ! -e ${shellQuote(file)} && echo DSH_ABSENT`)
  return result.includes('DSH_ABSENT')
}
const waitFor = async (task, label, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await task()) return true
    if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + label)
    await delay(15)
  }
}
const waitJob = async (id, timeoutMs = 30000) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const snapshot = jobs.output(id)
    if (snapshot.status !== 'running' && snapshot.status !== 'cancelling') return snapshot
    if (Date.now() >= deadline) throw new Error('Timed out waiting for job ' + id + ': ' + JSON.stringify(snapshot).slice(0, 1200))
    await delay(15)
  }
}
async function pairId(alias, localRoot, remoteRoot) {
  const record = await work.get(alias)
  const workingDir = await realpath(localRoot)
  const root = posix.normalize(remoteRoot).replace(/\/+$/, '')
  return sha(JSON.stringify([record.alias, record.host, record.port, record.username, record.jump || '', workingDir, root, []]))
}
async function baseline(alias, localRoot, remoteRoot) {
  return work.syncBase(await work.get(alias), await pairId(alias, localRoot, remoteRoot))
}

try {
  await source.ensureDir()
  for (const file of ['vault.json', 'key.json', 'known_hosts']) {
    await copyFile(join(defaultVaultDir(), file), join(source.dir, file))
  }
  await work.ensureDir()
  await copyFile(source.knownHostsPath, work.knownHostsPath)
  for (const alias of ['centos', 'win10']) {
    const h = await source.get(alias)
    if (!h || h.jump) throw new Error('Expected a direct saved VM for ' + alias)
    await work.put({ alias, host: h.host, username: h.username, auth: h.auth, port: h.port,
      tags: [], hostKeyPolicy: 'strict', shell: alias === 'win10' ? 'powershell,cmd' : 'bash' })
  }
  source.dispose()
  cleanupRemote = true

  // ---------- A. Environment and stock rsync compatibility ----------
  console.log('\n-- A. Real CentOS rsync 3.1.2: auto fallback, explicit modes, mirror plan')
  const posixProbe = await remoteRun('centos', 'printf DSH_VM; test -x /usr/bin/rsync && /usr/bin/rsync --version | head -1')
  ok(posixProbe.includes('DSH_VM') && posixProbe.includes('version 3.1.2'), 'CentOS endpoint is ready with stock rsync 3.1.2', posixProbe)
  const winProbe = await rawRun({ host: 'win10', shell: 'cmd', command: 'echo DSH_WIN10_READY' })
  ok(winProbe.includes('DSH_WIN10_READY'), 'real Windows endpoint answers through cmd', winProbe)

  const uploadSrc = join(base, 'oneway', 'upload-src')
  const uploadBytes = Buffer.from('第一行：中文内容\nsecond line / 2.9.0\n', 'utf8')
  await copyLocal(uploadSrc, 'nested/报告.txt', uploadBytes)
  const autoTarget = `${remoteParent}/oneway/auto/missing/deep/tree`
  ok(await remoteAbsent('centos', posix.dirname(posix.dirname(autoTarget))), 'setup: automatic upload destination does not exist')
  const autoUpload = await auto.call('ssh_transfer', { host: 'centos', method: 'rsync', direction: 'upload',
    recursive: true, local: uploadSrc, remote: autoTarget })
  ok(autoUpload.includes('rsync upload sync completed on centos') && autoUpload.includes('rsync compatibility mode without --mkpath.'),
    'automatic compatibility: stock CentOS rejects --mkpath and the upload succeeds on retry', autoUpload)
  ok((await remoteRead('centos', `${autoTarget}/nested/报告.txt`)).equals(uploadBytes),
    'automatic upload created the whole nested tree and delivered byte-identical UTF-8 content')

  const downloadName = '下载报告.txt'
  const downloadBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('远端原样下载\r\n二进制尾字节：', 'utf8'), Buffer.from([0x00, 0xff, 0x0a])])
  const downloadSource = `${remoteParent}/oneway/download-source`
  const downloadTarget = join(base, 'oneway', 'download', 'absent-parent', 'deep', 'tree')
  await remoteWrite('centos', `${downloadSource}/${downloadName}`, downloadBytes)
  const autoDownload = await auto.call('ssh_transfer', { host: 'centos', method: 'rsync', direction: 'download',
    recursive: true, local: downloadTarget, remote: downloadSource })
  ok(autoDownload.includes('rsync download sync completed on centos') && !autoDownload.includes('rsync compatibility mode without --mkpath.')
    && /created \d+ directories/.test(autoDownload),
  'automatic download from stock CentOS uses the local rsync mkpath capability and needs no compatibility retry', autoDownload)
  ok((await readLocal(downloadTarget, downloadName)).equals(downloadBytes),
    'automatic download created missing local parents and preserved BOM, CRLF and non-text trailing bytes')

  const strict = await getHarness('rsyncMkpath=true', { rsyncMkpath: true })
  const strictTarget = `${remoteParent}/oneway/strict/missing/parent/tree`
  const strictUpload = await strict.call('ssh_transfer', { host: 'centos', method: 'rsync', direction: 'upload',
    recursive: true, local: uploadSrc, remote: strictTarget })
  ok(strictUpload.includes('rsync upload sync failed on centos') && /--mkpath: (?:unknown|unrecognized) option/i.test(strictUpload)
    && !strictUpload.includes('rsync compatibility mode without --mkpath.'),
  'explicit rsyncMkpath=true does not retry or silently switch compatibility mode', strictUpload)
  ok(await remoteAbsent('centos', strictTarget), 'strict-mode failure created no destination tree')

  const legacy = await getHarness('rsyncMkpath=false', { rsyncMkpath: false })
  const legacyTarget = `${remoteParent}/oneway/legacy/missing/parent/tree`
  const legacyUpload = await legacy.call('ssh_transfer', { host: 'centos', method: 'rsync', direction: 'upload',
    recursive: true, local: uploadSrc, remote: legacyTarget })
  ok(legacyUpload.includes('rsync upload sync completed on centos') && legacyUpload.includes('rsync compatibility mode without --mkpath.')
    && !legacyUpload.includes('Retrying without it'), 'explicit rsyncMkpath=false selects compatibility mode from the start', legacyUpload)
  ok((await remoteRead('centos', `${legacyTarget}/nested/报告.txt`)).equals(uploadBytes),
    'explicit legacy mode also creates the missing remote parent and transfers exact bytes')
  const legacyDownloadTarget = join(base, 'oneway', 'legacy-download', 'missing', 'parent', 'tree')
  const legacyDownload = await legacy.call('ssh_transfer', { host: 'centos', method: 'rsync', direction: 'download',
    recursive: true, local: legacyDownloadTarget, remote: downloadSource })
  ok(legacyDownload.includes('rsync download sync completed on centos') && legacyDownload.includes('rsync compatibility mode without --mkpath.'),
    'explicit rsyncMkpath=false download also succeeds through the real compatibility path', legacyDownload)
  ok((await readLocal(legacyDownloadTarget, downloadName)).equals(downloadBytes),
    'explicit compatibility download creates local parents and preserves the exact mixed byte contents')

  const mirrorLocal = join(base, 'mirror', 'source')
  const mirrorRemote = `${remoteParent}/mirror/tree`
  const mirrorFiles = { 'keep.txt': 'unchanged on both sides\n', 'added.txt': 'new from local mirror 2.9.0\n', 'nested/深.txt': '嵌套目录内容\n' }
  for (const [name, text] of Object.entries(mirrorFiles)) await copyLocal(mirrorLocal, name, text)
  await remoteWrite('centos', `${mirrorRemote}/keep.txt`, mirrorFiles['keep.txt'])
  await remoteWrite('centos', `${mirrorRemote}/stale.txt`, 'must be deleted after confirmation\n')
  const mirrorArgs = { host: 'centos', method: 'rsync', direction: 'upload', recursive: true, local: mirrorLocal, remote: mirrorRemote, delete_extra: true }
  const mirrorPreview = await auto.call('ssh_transfer', { ...mirrorArgs, dry_run: true })
  const mirrorCode = /confirm_delete="([0-9a-f-]{36})"/.exec(mirrorPreview)?.[1]
  ok(mirrorCode && mirrorPreview.includes('rsync upload preview completed on centos')
    && mirrorPreview.includes('rsync compatibility mode without --mkpath.') && /^\*deleting\s+stale\.txt\b/m.test(mirrorPreview),
  'mirror preview on stock rsync automatically retries, reports the deletion and issues a one-use code', mirrorPreview)
  const mirrorApply = await auto.call('ssh_transfer', { ...mirrorArgs, dry_run: false, confirm_delete: mirrorCode })
  ok(mirrorApply.includes('rsync upload mirror completed on centos') && mirrorApply.includes('rsync compatibility mode without --mkpath.'),
    'confirmed mirror apply preserves the preview fallback mode and completes', mirrorApply)
  ok((await remoteRead('centos', `${mirrorRemote}/added.txt`)).toString() === mirrorFiles['added.txt']
    && (await remoteRead('centos', `${mirrorRemote}/nested/深.txt`)).toString() === mirrorFiles['nested/深.txt']
    && (await remoteRead('centos', `${mirrorRemote}/keep.txt`)).toString() === mirrorFiles['keep.txt']
    && await remoteAbsent('centos', `${mirrorRemote}/stale.txt`),
  'confirmed mirror delivered additions verbatim, kept the common file and deleted only the stale extra file')

  // ---------- B. Background jobs on both real operating systems ----------
  console.log('\n-- B. Real background ssh_run outcomes and same-host rsync cancellation')
  const bgOk = await rawRun({ host: 'centos', run_in_background: true, command: "printf 'DSH_BG_OK\\n'; printf 'DSH_BG_ERR\\n' >&2" })
  const bgOkId = jobOf(bgOk)
  const bgOkDone = bgOkId ? await waitJob(bgOkId) : undefined
  ok(bgOkDone?.status === 'completed' && bgOkDone.output.includes('DSH_BG_OK') && bgOkDone.output.includes('DSH_BG_ERR'),
    'CentOS background ssh_run completes with both stdout and stderr collected', bgOkDone ?? bgOk)
  const bgFail = await rawRun({ host: 'centos', run_in_background: true, command: "printf 'DSH_BG_BEFORE_EXIT\\n'; exit 7" })
  const bgFailId = jobOf(bgFail)
  const bgFailDone = bgFailId ? await waitJob(bgFailId) : undefined
  ok(bgFailDone?.status === 'failed' && bgFailDone.detail === t('bg.remoteExit', { code: 7 }) && bgFailDone.output.includes('DSH_BG_BEFORE_EXIT'),
    'CentOS background ssh_run with remote exit 7 is failed, not completed, and retains prior output', bgFailDone ?? bgFail)

  const winOk = await rawRun({ host: 'win10', shell: 'cmd', run_in_background: true, command: 'echo DSH_WIN_BG_OK' })
  const winOkId = jobOf(winOk)
  const winOkDone = winOkId ? await waitJob(winOkId) : undefined
  ok(winOkDone?.status === 'completed' && winOkDone.output.includes('DSH_WIN_BG_OK'),
    'real Windows cmd background ssh_run is collected as completed', winOkDone ?? winOk)
  const winFail = await rawRun({ host: 'win10', shell: 'cmd', run_in_background: true, command: 'echo DSH_WIN_BG_BEFORE_EXIT & exit /b 7' })
  const winFailId = jobOf(winFail)
  const winFailDone = winFailId ? await waitJob(winFailId) : undefined
  ok(winFailDone?.status === 'failed' && winFailDone.detail === t('bg.remoteExit', { code: 7 }) && winFailDone.output.includes('DSH_WIN_BG_BEFORE_EXIT'),
    'real Windows cmd background ssh_run with exit /b 7 is failed with remote-exit detail', winFailDone ?? winFail)

  const bgCancel = await rawRun({ host: 'centos', run_in_background: true,
    command: "printf 'DSH_BG_CANCEL_STARTED\\n'; sleep 30; printf 'DSH_BG_CANCEL_FINISHED\\n'" })
  const bgCancelId = jobOf(bgCancel)
  if (!bgCancelId) throw new Error('Background cancellation job was not registered: ' + bgCancel)
  await waitFor(() => jobs.output(bgCancelId).output.includes('DSH_BG_CANCEL_STARTED'), 'remote cancellation marker')
  const killedRequest = jobs.kill(bgCancelId)
  const bgCancelDone = await waitJob(bgCancelId, 10000)
  ok(killedRequest && bgCancelDone.status === 'killed' && bgCancelDone.detail === t('bg.cancelled')
    && bgCancelDone.output.includes('DSH_BG_CANCEL_STARTED') && !bgCancelDone.output.includes('DSH_BG_CANCEL_FINISHED'),
  'cancelling a live CentOS ssh_run reports killed with the explicit local/remote uncertainty detail', bgCancelDone)

  // The first throttled upload holds the per-host lock. The second background
  // rsync is registered behind it and cancelled before it can ever start.
  const slowBytes = randomBytes(512 * 1024)
  const slowSource = join(base, 'queue', 'slow.bin')
  await copyLocal(join(base, 'queue'), 'slow.bin', slowBytes)
  const firstJob = await auto.call('ssh_transfer', { host: 'centos', method: 'rsync', direction: 'upload',
    local: slowSource, remote: `${remoteParent}/queue/slow.bin`, limit_kbps: 9, run_in_background: true })
  const firstId = jobOf(firstJob)
  if (!firstId) throw new Error('Throttled rsync job was not registered: ' + firstJob)
  await waitFor(() => {
    const snap = jobs.output(firstId)
    if (snap.status !== 'running') throw new Error('Throttled rsync ended before queue test: ' + JSON.stringify(snap).slice(0, 1000))
    return snap.output.length > 0
  }, 'throttled rsync to acquire host lock and emit output', 15000)
  ok(true, 'first throttled real upload has acquired the CentOS host lock and emitted output', JSON.stringify(jobs.output(firstId)).slice(0, 500))

  const secondSource = join(base, 'queue', 'second.txt')
  const secondBytes = Buffer.from('must never be delivered by the cancelled queued job\n')
  await copyLocal(join(base, 'queue'), 'second.txt', secondBytes)
  const secondJob = await auto.call('ssh_transfer', { host: 'centos', method: 'rsync', direction: 'upload',
    local: secondSource, remote: `${remoteParent}/queue/second.txt`, run_in_background: true })
  const secondId = jobOf(secondJob)
  if (!secondId) throw new Error('Queued rsync job was not registered: ' + secondJob)
  await delay(250)
  const secondWaiting = jobs.output(secondId)
  ok(secondWaiting.status === 'running' && secondWaiting.output === '',
    'second same-host rsync is registered but waiting behind the active holder', secondWaiting)
  const queuedKilled = jobs.kill(secondId)
  const secondDone = await waitJob(secondId, 5000)
  ok(queuedKilled && secondDone.status === 'killed' && secondDone.output === '',
    'cancelling the queued rsync settles as killed without ever starting its runner', secondDone)
  ok(jobs.kill(firstId), 'cancelling the active throttled upload is accepted')
  const firstDone = await waitJob(firstId, 10000)
  ok(firstDone.status === 'killed', 'active throttled rsync reports killed rather than success or failure', JSON.stringify(firstDone).slice(0, 1000))
  await delay(350)
  ok(await remoteAbsent('centos', `${remoteParent}/queue/second.txt`),
    'cancelled queued job delivered no file even after the active holder exited')

  const recoveredSource = join(base, 'queue', 'recovered.txt')
  const recoveredBytes = Buffer.from('queue recovered after two cancellations\n')
  await copyLocal(join(base, 'queue'), 'recovered.txt', recoveredBytes)
  const recoveredJob = await auto.call('ssh_transfer', { host: 'centos', method: 'rsync', direction: 'upload',
    local: recoveredSource, remote: `${remoteParent}/recovered/deep/recovered.txt`, run_in_background: true })
  const recoveredId = jobOf(recoveredJob)
  const recoveredDone = recoveredId ? await waitJob(recoveredId, 20000) : undefined
  ok(recoveredDone?.status === 'completed' && recoveredDone.detail === '',
    'a fresh background rsync completes after both holder and waiter were cancelled', recoveredDone ?? recoveredJob)
  ok((await remoteRead('centos', `${remoteParent}/recovered/deep/recovered.txt`)).equals(recoveredBytes),
    'post-cancellation recovery job delivered byte-identical content through a newly created remote path')

  // ---------- C. Text merge on real filesystems ----------
  console.log('\n-- C. Real CentOS bidirectional merge_text: stable positive and ambiguous negative')
  const textPreview = (local, remote, extra = {}) => auto.call('ssh_transfer', { host: 'centos', method: 'rsync',
    direction: 'bidirectional', recursive: true, local, remote, conflict: 'merge_text', ...extra })
  const rows = ['标题：发布计划', 'A 第一行', '重复锚点', 'B 中间行', '重复锚点', 'C 末尾行', '']
  const textBase = rows.join('\n')
  const localEdited = rows.map((line) => line === 'A 第一行' ? '本地：A 已更新' : line).join('\n')
  const remoteEdited = rows.map((line) => line === 'C 末尾行' ? '远端：C 已更新' : line).join('\n')
  const expectedMerge = rows.map((line) => line === 'A 第一行' ? '本地：A 已更新' : line === 'C 末尾行' ? '远端：C 已更新' : line).join('\n')
  const mergeLocal = join(base, 'text', 'positive', 'centos')
  const mergeRemote = `${remoteParent}/text/positive`
  await mkdir(mergeLocal, { recursive: true })
  await remoteRun('centos', `mkdir -p -- ${shellQuote(mergeRemote)}`)
  await copyLocal(mergeLocal, 'release.txt', textBase)
  await remoteWrite('centos', `${mergeRemote}/release.txt`, textBase)
  const posBasePreview = await textPreview(mergeLocal, mergeRemote, { dry_run: true })
  const posBaseCode = codeOf(posBasePreview)
  const posBaseApply = posBaseCode ? await textPreview(mergeLocal, mergeRemote, { dry_run: false, confirm_sync: posBaseCode }) : ''
  ok(posBaseCode && posBaseApply.includes('Stored 1 text ancestors for 1 tracked files.') && posBaseApply.includes('Both directories verified. Common baseline saved.'),
    'positive setup: real baseline apply captures the repeated-anchor UTF-8 text ancestor', posBaseApply || posBasePreview)
  ok((await baseline('centos', mergeLocal, mergeRemote)).find(([name]) => name === 'release.txt')?.[2] === textBase,
    'positive setup: encrypted local ancestor equals the original repeated-anchor text')
  await copyLocal(mergeLocal, 'release.txt', localEdited)
  await remoteWrite('centos', `${mergeRemote}/release.txt`, remoteEdited)
  const posPreview = await textPreview(mergeLocal, mergeRemote, { dry_run: true })
  const posCode = codeOf(posPreview)
  ok(posCode && posPreview.includes('merge "release.txt"') && posPreview.includes('Text merge enabled.'),
    'stable repeated anchors: real preview offers an automatic merge of disjoint local and remote edits', posPreview)
  const posApply = posCode ? await textPreview(mergeLocal, mergeRemote, { dry_run: false, confirm_sync: posCode }) : ''
  ok(posApply.includes('rsync bidirectional sync completed on centos') && posApply.includes('Both directories verified.'),
    'stable repeated anchors: confirmed merge completes on stock rsync and verifies both endpoints', posApply)
  ok((await readLocal(mergeLocal, 'release.txt')).toString('utf8') === expectedMerge,
    'stable repeated anchors: local file is byte-exact UTF-8 merged text with both edits and both anchors intact')
  ok((await remoteRead('centos', `${mergeRemote}/release.txt`)).toString('utf8') === expectedMerge,
    'stable repeated anchors: remote CentOS file is byte-exact merged text')
  ok((await baseline('centos', mergeLocal, mergeRemote)).find(([name]) => name === 'release.txt')?.[2] === expectedMerge,
    'stable repeated anchors: accepted merge advances the persisted encrypted ancestor to the merged text')

  const ambBase = 'A\nB\n'
  const ambLocal = 'C\nA\nA\n'
  const ambRemote = 'A\nB\nD\n'
  const ambLocalRoot = join(base, 'text', 'ambiguous', 'centos')
  const ambRemoteRoot = `${remoteParent}/text/ambiguous`
  await mkdir(ambLocalRoot, { recursive: true })
  await remoteRun('centos', `mkdir -p -- ${shellQuote(ambRemoteRoot)}`)
  await copyLocal(ambLocalRoot, 'ambiguous.txt', ambBase)
  await remoteWrite('centos', `${ambRemoteRoot}/ambiguous.txt`, ambBase)
  const ambBasePreview = await textPreview(ambLocalRoot, ambRemoteRoot, { dry_run: true })
  const ambBaseCode = codeOf(ambBasePreview)
  const ambBaseApply = ambBaseCode ? await textPreview(ambLocalRoot, ambRemoteRoot, { dry_run: false, confirm_sync: ambBaseCode }) : ''
  ok(ambBaseCode && ambBaseApply.includes('Stored 1 text ancestors for 1 tracked files.') && ambBaseApply.includes('Both directories verified.'),
    'ambiguous setup: real baseline apply captures the small repeated-line ancestor', ambBaseApply || ambBasePreview)
  await copyLocal(ambLocalRoot, 'ambiguous.txt', ambLocal)
  await remoteWrite('centos', `${ambRemoteRoot}/ambiguous.txt`, ambRemote)
  const ambPreview = await textPreview(ambLocalRoot, ambRemoteRoot, { dry_run: true })
  ok(!codeOf(ambPreview) && ambPreview.includes('conflict=1')
    && /conflict "ambiguous\.txt".*overlapping or ambiguous edits/.test(ambPreview) && ambPreview.includes('No changes made.'),
  'multiple optimal repeated-line alignments: real preview marks a manual conflict and issues no code', ambPreview)
  ok((await readLocal(ambLocalRoot, 'ambiguous.txt')).toString() === ambLocal
    && (await remoteRead('centos', `${ambRemoteRoot}/ambiguous.txt`)).toString() === ambRemote,
  'ambiguous auto-merge is refused: both real working copies remain exactly as the user edited them')
  ok((await baseline('centos', ambLocalRoot, ambRemoteRoot)).find(([name]) => name === 'ambiguous.txt')?.[2] === ambBase,
    'ambiguous refusal does not advance the encrypted ancestor')

  console.log(`\nSUMMARY ${passed} passed, 0 failed · ${new Date(startedAt).toISOString()} · ${new Date().toISOString()}`)
} finally {
  for (const record of jobs.records.values()) {
    if (record.status === 'running') {
      try { jobs.kill(record.id) } catch { /* 仅尽力取消，随后给出清理结果 */ }
    }
  }
  if (jobs.records.size > 0) await delay(250)
  if (cleanupRemote) {
    const script = `rm -rf -- ${shellQuote(remoteParent)} && test ! -e ${shellQuote(remoteParent)} && echo DSH_REMOVED`
    try {
      const result = await remoteRun('centos', script)
      if (result.includes('DSH_REMOVED')) console.log('cleanup ok: centos temporary remote tree removed')
      else { console.error('cleanup FAILED on centos'); process.exitCode = 1 }
    } catch { console.error('cleanup FAILED on centos'); process.exitCode = 1 }
  }
  while (harnesses.length) {
    try { await harnesses.pop().shutdown() } catch (error) { console.error('shutdown warning:', error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  }
  work.dispose()
  source.dispose()
  await rm(base, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
}
