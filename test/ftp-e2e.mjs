/**
 * 端到端回归：用一个极小但真实的 FTP 服务器验证生成的 curl 配置文本。
 *
 * 为什么需要它：`test/ftp-unit.mjs` 只断言「我们生成了什么文本」，而 curl 到底认不认
 * 这份配置、`--quote` 的指令是否真的被服务器接受、`ftp-create-dirs` 会不会建目录，
 * 只有真跑一次才能证明。这里不去装任何 FTP 服务端软件，而是用 100 行被动模式实现
 * 提供 LIST / RETR / STOR / DELE / MKD / RMD / RNFR+RNTO / SIZE 这些用得到的命令。
 *
 * 用法（需要能 spawn 子进程的环境）：
 *   node test/ftp-e2e.mjs
 * 受限沙箱下子进程 spawn 会被拒，脚本会明确跳过而不是假装通过。
 */

import { createRemoteFiles } from '../lib/remote-files.js'
import { Readable } from 'node:stream'
import { spawn } from 'node:child_process'
import { openSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { mkdtemp, rm, writeFile, readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { runCurl as invokeCurl, buildCurlConfigText, buildCurlQuoteConfigText, classifyFtpCategory } from '../lib/ftp.js'

const USER = 'alice'
const PASS = 'p@ss"wo\\rd'

let passed = 0
const failures = []
const skipped = []

function check(name, condition, detail) {
  if (condition) {
    passed += 1
    return
  }
  failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

/** 极小 FTP 服务端：只实现本插件会发出的命令，全部走被动模式。 */
function createFtpServer({ root, port }) {
  const commands = new Set()

  return createServer((socket) => {
    let buffer = ''
    let loggedIn = false
    let passive = null
    let renameFrom = null
    let restartAt = 0
    // 每个连接有自己的当前目录：FTP 的 CWD 是会话状态，多个 curl 并发时共用一份会互相踩。
    const state = { cwd: '/' }

    const send = (line) => {
      if (process.env.FTP_E2E_DEBUG === '1') console.log('  ->', line)
      socket.write(`${line}\r\n`)
    }
    send('220 test ftp ready')

    const closePassive = () => {
      if (passive !== null) {
        try { passive.server.close() } catch { /* 已关闭 */ }
        passive = null
      }
    }

    socket.on('close', closePassive)
    socket.on('error', () => closePassive())

    socket.on('data', async (chunk) => {
      buffer += chunk.toString('utf8')
      let index
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const space = line.indexOf(' ')
        const verb = (space < 0 ? line : line.slice(0, space)).toUpperCase()
        const arg = space < 0 ? '' : line.slice(space + 1)
        commands.add(verb)
        if (process.env.FTP_E2E_DEBUG === '1') console.log('  <-', verb, JSON.stringify(arg))
        await handle(verb, arg)
      }
    })

    const resolve = (target) => {
      const raw = target.length === 0 ? state.cwd : (target.startsWith('/') ? target : path.posix.join(state.cwd, target))
      const normalized = path.posix.normalize(raw)
      return path.join(root, normalized)
    }

    async function handle(verb, arg) {
      try {
        if (verb === 'USER') {
          send('331 need password')
          return
        }
        if (verb === 'PASS') {
          if (arg === PASS) {
            loggedIn = true
            send('230 logged in')
          } else send('530 Login denied')
          return
        }
        if (!loggedIn) {
          send('530 Not logged in')
          return
        }
        if (verb === 'PWD') {
          send(`257 "${state.cwd}"`)
          return
        }
        if (verb === 'CWD') {
          const target = resolve(arg)
          if (existsSync(target)) {
            state.cwd = path.posix.normalize(arg.startsWith('/') ? arg : path.posix.join(state.cwd, arg))
            send('250 ok')
          } else send('550 No such file or directory')
          return
        }
        if (verb === 'TYPE' || verb === 'MODE' || verb === 'OPTS' || verb === 'NOOP' || verb === 'STRU') {
          send('200 ok')
          return
        }
        if (verb === 'SIZE') {
          try {
            const info = await readFile(resolve(arg))
            send(`213 ${info.length}`)
          } catch {
            send('550 No such file or directory')
          }
          return
        }
        if (verb === 'MDTM') {
          try {
            const info = await readdir(path.dirname(resolve(arg)))
            void info
            send('213 20260101000000')
          } catch {
            send('550 No such file or directory')
          }
          return
        }
        if (verb === 'PASV') {
          closePassive()
          const server = createServer((dataSocket) => {
            dataSocket.on('error', () => undefined)
            passive = { ...passive, socket: dataSocket }
            passive.ready?.()
          })
          await new Promise((done) => server.listen(0, '127.0.0.1', done))
          const actual = server.address().port
          passive = { server, socket: null, ready: null, waitFor: null }
          passive.waitFor = () => new Promise((done) => {
            if (passive.socket !== null) return done(passive.socket)
            passive.ready = () => done(passive.socket)
          })
          send(`227 Entering Passive Mode (127,0,0,1,${actual >> 8},${actual & 255})`)
          return
        }
        if (verb === 'LIST' || verb === 'NLST') {
          const target = resolve(arg)
          let entries
          try {
            entries = await readdir(target, { withFileTypes: true })
          } catch {
            send('550 No such file or directory')
            return
          }
          send('150 opening data connection')
          const dataSocket = await passive.waitFor()
          const lines = entries.map((entry) => (entry.isDirectory()
            ? `drwxr-xr-x 1 owner group 0 Jan 01 00:00 ${entry.name}`
            : `-rw-r--r-- 1 owner group 5 Jan 01 00:00 ${entry.name}`))
          dataSocket.end(`${lines.join('\r\n')}\r\n`)
          send('226 transfer complete')
          closePassive()
          return
        }
        if (verb === 'REST') {
          restartAt = Number(arg)
          send('350 Restart accepted')
          return
        }
        if (verb === 'RETR') {
          let content
          try {
            content = await readFile(resolve(arg))
          } catch {
            send('550 No such file or directory')
            return
          }
          send('150 opening data connection')
          const dataSocket = await passive.waitFor()
          dataSocket.end(content.subarray(restartAt))
          send('226 transfer complete')
          closePassive()
          return
        }
        if (verb === 'STOR' || verb === 'APPE') {
          const target = resolve(arg)
          send('150 ok to send data')
          const dataSocket = await passive.waitFor()
          const chunks = []
          dataSocket.on('data', (chunk) => chunks.push(chunk))
          await new Promise((done) => dataSocket.on('close', done).on('error', done))
          await writeFile(target, Buffer.concat(chunks), { flag: verb === 'APPE' ? 'a' : 'w' })
          send('226 transfer complete')
          closePassive()
          return
        }
        if (verb === 'DELE') {
          try {
            await rm(resolve(arg))
            send('250 deleted')
          } catch {
            send('550 No such file or directory')
          }
          return
        }
        if (verb === 'MKD') {
          try {
            const { mkdir } = await import('node:fs/promises')
            await mkdir(resolve(arg), { recursive: true })
            send(`257 "${arg}" created`)
          } catch {
            send('550 File exists')
          }
          return
        }
        if (verb === 'RMD') {
          try {
            const { rmdir } = await import('node:fs/promises')
            await rmdir(resolve(arg))
            send('250 removed')
          } catch {
            send('550 No such file or directory')
          }
          return
        }
        if (verb === 'RNFR') {
          renameFrom = resolve(arg)
          send(existsSync(renameFrom) ? '350 ready' : '550 No such file or directory')
          return
        }
        if (verb === 'RNTO') {
          if (renameFrom === null) {
            send('503 bad sequence')
            return
          }
          const { rename } = await import('node:fs/promises')
          await rename(renameFrom, resolve(arg))
          renameFrom = null
          send('250 renamed')
          return
        }
        if (verb === 'SITE') {
          send(arg.toUpperCase().startsWith('CHMOD') ? '200 ok' : '500 unknown')
          return
        }
        if (verb === 'FEAT') {
          send('211 End')
          return
        }
        if (verb === 'QUIT') {
          send('221 bye')
          socket.end()
          return
        }
        send('502 not implemented')
      } catch (error) {
        send(`451 ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }).listen(port, '127.0.0.1')
}

/**
 * 用给定配置文本跑一次 curl，返回退出码与输出。
 *
 * 这里刻意用临时**文件**而不是管道来接输出：受限沙箱禁止在父子进程之间开命名管道
 * （spawn 的 `stdio: 'pipe'` 会直接 EPERM），而把 stdio 指向已打开的 fd 不受这条限制。
 * 这样一来，这个用例在受限环境里也仍然能真跑一遍 curl，而不是被迫跳过。
 */
/** 当前用例的临时目录，用来接 curl 的 stdout/stderr。 */
let scratch = undefined

function runCurl(configText) {
  const scratchDir = scratch
  return new Promise((resolve, reject) => {
    const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const outPath = path.join(scratchDir, `curl-${stamp}.out`)
    const errPath = path.join(scratchDir, `curl-${stamp}.err`)
    const inPath = path.join(scratchDir, `curl-${stamp}.in`)
    writeFile(inPath, configText, 'utf8').then(() => {
      let child
      try {
        child = spawn('curl', ['-K', '-'], {
          stdio: [openSync(inPath, 'r'), openSync(outPath, 'w'), openSync(errPath, 'w')],
          windowsHide: true,
        })
      } catch (error) {
        reject(error)
        return
      }
      child.on('error', reject)
      child.on('close', (code) => {
        const read = (file) => {
          try { return readFileSync(file, 'utf8') } catch { return '' }
        }
        resolve({ code, stdout: read(outPath), stderr: read(errPath) })
      })
    }, reject)
  })
}

const root = await mkdtemp(path.join(tmpdir(), 'dsh-ftp-e2e-'))
const local = await mkdtemp(path.join(tmpdir(), 'dsh-ftp-e2e-local-'))
const port = 21210
const site = {
  alias: 'e2e', host: '127.0.0.1', port, username: USER, protocol: 'ftp', auth: { type: 'password' },
}

const server = createFtpServer({ root, port })
await new Promise((done, fail) => {
  server.once('error', fail)
  server.once('listening', done)
})

try {
  await writeFile(path.join(root, 'hello.txt'), 'hello ftp')

  const outDir = await mkdtemp(path.join(tmpdir(), 'dsh-ftp-e2e-out-'))
  scratch = outDir

  if (process.platform === 'win32') {
    const curlExecutable = process.env.TEST_CURL_EXE || path.join(process.env.SystemRoot, 'System32', 'curl.exe')
    const result = await invokeCurl({ site, password: PASS, remotePath: '/', operation: 'list', curlExecutable, timeoutSec: 10 })
    check('指定 curl.exe 经 stdin 完成 LIST', result.exitCode === 0 && result.stdout.includes('hello.txt'), result.stderr)
  }

  // —— 1. LIST ——
  const list = await runCurl(buildCurlConfigText({ site, password: PASS, remotePath: '/', operation: 'list' }))
  check('LIST 成功', list.code === 0, `code=${list.code} stderr=${list.stderr}`)
  check('LIST 看到已有文件', list.stdout.includes('hello.txt'), list.stdout)

  // The same curl path used by the dual-pane file manager. This fixture reports 5-byte files.
  const browse = createRemoteFiles({
    lock: (_, run) => run(), audit: { track: (...args) => args.at(-1)() }, timeoutMs: 10000,
    connect: async () => ({ record: site, sftp: false, run: options =>
      invokeCurl({ site, password: PASS, timeoutSec: 10, maxOutputBytes: 200000, ...options }) }),
  })
  const base = { source: 'site', alias: site.alias, path: '/', confirm: true }
  const options = { signal: new AbortController().signal }
  const first = await browse({ ...base, operation: 'list' }, options)
  check('文件管理器列出 FTP 文件', first.entries.some(row => row.name === 'hello.txt'))
  const name = 'transfer.bin'
  const req = Object.assign(Readable.from([Buffer.from('bytes')]), { headers: { 'content-length': '5' } })
  await browse({ ...base, operation: 'upload', endpoint: first.endpoint, name }, { ...options, req })
  check('文件管理器经暂存文件上传', await readFile(path.join(root, name), 'utf8') === 'bytes')
  const again = await browse({ ...base, operation: 'list' }, options)
  const readText = { ...base, operation: 'readText', endpoint: again.endpoint, name, stamp: again.entries.find(row => row.name === name).stamp }
  const original = await browse(readText, options)
  const save = { ...readText, operation: 'saveText', revision: original.revision, text: 'hello' }
  const saved = await browse(save, options)
  check('FTP 在线编辑回读校验', saved.text === 'hello' && saved.revision !== original.revision)
  await writeFile(path.join(root, name), 'other')
  const conflict = await browse({ ...save, revision: saved.revision }, options).catch(error => error)
  check('FTP 同大小同时间修改触发冲突', conflict.code === 'editConflict' && conflict.details.text === 'other'
    && await readFile(path.join(root, name), 'utf8') === 'other')
  await browse({ ...base, operation: 'delete', endpoint: again.endpoint, name,
    stamp: again.entries.find(row => row.name === name).stamp }, options)
  check('文件管理器删除 FTP 文件', !existsSync(path.join(root, name)))

  // —— 2. 上传（含中文与空格文件名 + 自动建目录）——
  const uploadName = '/sub dir/中文 文件.txt'
  await writeFile(path.join(local, 'upload.txt'), 'uploaded payload')
  const upload = await runCurl(buildCurlConfigText({
    site,
    password: PASS,
    remotePath: uploadName,
    operation: 'upload',
    localPath: path.join(local, 'upload.txt'),
    createDirs: true,
  }))
  check('上传成功', upload.code === 0, `code=${upload.code} stderr=${upload.stderr}`)
  const uploaded = await readFile(path.join(root, 'sub dir', '中文 文件.txt'), 'utf8').catch(() => '')
  check('上传内容正确', uploaded === 'uploaded payload', uploaded)
  check('ftp-create-dirs 建了目录', existsSync(path.join(root, 'sub dir')))

  // —— 3. 下载 ——
  const downloadPath = path.join(local, 'down.txt')
  const download = await runCurl(buildCurlConfigText({
    site, password: PASS, remotePath: '/sub dir/中文 文件.txt', operation: 'download', localPath: downloadPath,
  }))
  check('下载成功', download.code === 0, `code=${download.code} stderr=${download.stderr}`)
  check('下载内容一致', await readFile(downloadPath, 'utf8').catch(() => '') === 'uploaded payload')

  await writeFile(downloadPath, 'uploa')
  const resumed = await runCurl(buildCurlConfigText({
    site, password: PASS, remotePath: uploadName, operation: 'download', localPath: downloadPath, resume: true, limitKbps: 800,
  }))
  check('curl 从现有文件大小继续下载', resumed.code === 0 && await readFile(downloadPath, 'utf8') === 'uploaded payload', resumed.stderr)
  await writeFile(path.join(root, 'partial.txt'), 'uploa')
  const appended = await runCurl(buildCurlConfigText({
    site, password: PASS, remotePath: '/partial.txt', operation: 'upload', localPath: downloadPath, resume: true, limitKbps: 800,
  }))
  check('curl 续传上传不会重复追加前缀', appended.code === 0 && await readFile(path.join(root, 'partial.txt'), 'utf8') === 'uploaded payload', appended.stderr)

  // —— 4. SIZE（stat）——
  const stat = await runCurl(buildCurlConfigText({ site, password: PASS, remotePath: '/hello.txt', operation: 'stat' }))
  check('SIZE 成功', stat.code === 0, `code=${stat.code} stderr=${stat.stderr}`)
  check('SIZE 报告字节数', /Content-Length: 9|213 9/.test(stat.stdout), stat.stdout)

  // —— 5. 改名 ——
  const rename = await runCurl(buildCurlQuoteConfigText({
    site, password: PASS, operation: 'rename', remotePath: '/hello.txt', targetPath: '/hello2.txt',
  }))
  check('RNFR/RNTO 成功', rename.code === 0, `code=${rename.code} stderr=${rename.stderr}`)
  check('改名后旧名消失', !existsSync(path.join(root, 'hello.txt')))
  check('改名后新名存在', existsSync(path.join(root, 'hello2.txt')))

  // —— 6. 建目录 / 删文件 / 删目录 ——
  const mkdirResult = await runCurl(buildCurlQuoteConfigText({
    site, password: PASS, operation: 'mkdir', remotePath: '/made',
  }))
  check('MKD 成功', mkdirResult.code === 0, `code=${mkdirResult.code} stderr=${mkdirResult.stderr}`)
  check('MKD 真的建了目录', existsSync(path.join(root, 'made')))

  const remove = await runCurl(buildCurlQuoteConfigText({
    site, password: PASS, operation: 'delete', remotePath: '/hello2.txt',
  }))
  check('DELE 成功', remove.code === 0, `code=${remove.code} stderr=${remove.stderr}`)
  check('DELE 真的删了文件', !existsSync(path.join(root, 'hello2.txt')))

  const rmdirResult = await runCurl(buildCurlQuoteConfigText({
    site, password: PASS, operation: 'rmdir', remotePath: '/made',
  }))
  check('RMD 成功', rmdirResult.code === 0, `code=${rmdirResult.code} stderr=${rmdirResult.stderr}`)

  // —— 7. 错误：口令错误应归到 auth 层 ——
  const badLogin = await runCurl(buildCurlConfigText({
    site: { ...site, username: USER }, password: 'wrong', remotePath: '/', operation: 'list',
  }))
  check('口令错误时非零退出', badLogin.code !== 0, `code=${badLogin.code}`)
  check('口令错误是 530', /530|Login denied|Access denied/i.test(badLogin.stderr), badLogin.stderr)

  // —— 8. 错误：不存在的路径应归到 path 层 ——
  // curl 对这个场景不给 550 原文，只给 `(78) The file does not exist`：
  // 先试 SIZE，失败再试 RETR，两次都被服务器拒后归纳成 78。分类器对 78 已有专门处理。
  const missing = await runCurl(buildCurlConfigText({
    site, password: PASS, remotePath: '/nope.txt', operation: 'download', localPath: path.join(local, 'nope.txt'),
  }))
  check('不存在路径时非零退出', missing.code !== 0, `code=${missing.code}`)
  check('不存在路径是 78 或缺文件', /curl: \(78\)|550|No such file/i.test(missing.stderr), missing.stderr)
  check('不存在路径归到 path 层', classifyFtpCategory({ stderr: missing.stderr, exitCode: missing.code }) === 'path', missing.stderr)
  check('口令错误归到 auth 层', classifyFtpCategory({ stderr: badLogin.stderr, exitCode: badLogin.code }) === 'auth', badLogin.stderr)
} finally {
  await new Promise((done) => server.close(done))
  await rm(root, { recursive: true, force: true }).catch(() => undefined)
  await rm(local, { recursive: true, force: true }).catch(() => undefined)
}

if (skipped.length > 0) for (const item of skipped) console.log(`SKIP: ${item}`)
if (failures.length > 0) {
  console.error(`\n✖ ${failures.length} 项失败 / ${passed + failures.length} 项`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`✔ ftp-e2e: ${passed} 项全部通过`)
