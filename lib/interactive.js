import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { terminalArgs } from './terminal.js'
import { sshEnvironment } from './ssh.js'

const maxPending = 512 * 1024
const maxFrame = 32768
const maxInput = 32768
const limit = 6
const dimensions = ({ cols, rows }) => {
  if (![cols, rows].every(Number.isInteger) || cols < 2 || cols > 500 || rows < 1 || rows > 250) {
    throw new Error('Invalid terminal size.')
  }
  return { cols, rows }
}

export function interactiveSpec(connection, size, signal) {
  const { record, askpassPath, interactiveAuth, secret } = connection
  const env = sshEnvironment(record, askpassPath, interactiveAuth ? undefined : secret)
  if (interactiveAuth) env.SSH_ASKPASS_REQUIRE = 'never'
  // ConPTY's executable lookup need not resolve extensionless names on Windows.
  const systemSsh = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
  const executable = connection.sshExecutable === 'ssh' && process.platform === 'win32'
    ? existsSync(systemSsh) ? systemSsh : 'ssh.exe' : connection.sshExecutable
  // Start ssh itself. No local command interpreter and no access to the
  // OpenSSH escape-command prompt through terminal input.
  return {
    argv: [executable, '-e', 'none', '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no',
      '-o', 'ControlPath=none', ...terminalArgs(connection)],
    ...dimensions(size), cwd: process.cwd(), env, terminalType: 'xterm-256color', graceMs: 1500, signal,
  }
}

// One random capability per open tab, sent only in POST bodies. The task
// journal and the DSH job registry never receive the capability or the I/O.
export function interactiveTerminals({ provider, connect, tasks, vault, audit }) {
  const sessions = new Map()
  const available = peer => !!provider(peer)?.spawnTerminal
  const stop = async session => {
    if (session.closed) return
    session.closed = true
    sessions.delete(session.token)
    session.peerSignal?.removeEventListener('abort', session.onDisconnect)
    clearTimeout(session.timeout)
    session.abort.abort()
    session.pending = ''
    session.wake?.()
    session.drain?.()
    await session.handle?.terminate().catch(() => {})
  }
  const touch = session => {
    clearTimeout(session.timeout)
    session.timeout = setTimeout(() => { void stop(session) }, 90000)
    session.timeout.unref?.()
  }
  const stream = async session => {
    const { handle, task } = session
    const decoder = new StringDecoder('utf8')
    const outcome = handle.done.catch(() => ({}))
    let exitCode
    try {
      for await (const chunk of handle.output) {
        if (session.closed) break
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        for (let offset = 0; offset < bytes.length; offset += maxFrame) {
          if (session.pending.length >= maxPending) await new Promise(resolve => { session.drain = resolve })
          if (session.closed) break
          session.pending += decoder.write(bytes.subarray(offset, offset + maxFrame))
          if (session.pending.length) session.wake?.()
        }
      }
      if (!session.closed) session.pending += decoder.end()
      exitCode = (await outcome).exitCode
    } catch {
      await handle.terminate().catch(() => {})
    } finally {
      session.ended = true
      session.exitCode = exitCode
      session.wake?.()
      await task.finish(session.closed ? 'cancelled' : exitCode === 0 ? 'completed' : 'failed', { exitCode })
    }
  }
  const open = async (body, signal, peer) => {
    const { alias, confirm, interactiveAuth } = body
    const service = provider(peer)
    if (!service?.spawnTerminal || confirm !== true || typeof alias !== 'string' || !/^[\w.-]+$/.test(alias)
      || sessions.size >= limit || vault.locked) throw new Error('Terminal not available.')
    const size = dimensions(body)
    const session = { token: randomBytes(32).toString('base64url'), alias, abort: new AbortController(),
      pending: '', cursor: 0, sent: 0, input: 0, closed: false }
    sessions.set(session.token, session)
    const cancel = () => { void stop(session) }
    session.peerId = peer?.id
    session.peerSignal = peer?.signal
    session.onDisconnect = cancel
    session.peerSignal?.addEventListener('abort', cancel, { once: true })
    signal.addEventListener('abort', cancel, { once: true })
    try {
      signal.throwIfAborted()
      const connection = await connect(alias, interactiveAuth === true)
      session.abort.signal.throwIfAborted()
      session.task = await tasks.begin({ kind: 'terminal', alias }, cancel)
      const spec = interactiveSpec(connection, size, session.abort.signal)
      await session.task.running()
      session.abort.signal.throwIfAborted()
      const handle = await service.spawnTerminal(spec)
      if (session.closed || vault.locked) {
        await handle.terminate()
        throw new Error('Terminal closed.')
      }
      session.handle = handle
      touch(session)
      void stream(session)
      return { token: session.token }
    } catch (error) {
      await stop(session)
      await session.task?.finish('failed')
      throw error
    } finally { signal.removeEventListener('abort', cancel) }
  }
  const poll = async (session, cursor, signal) => {
    if (session.polling || !Number.isSafeInteger(cursor) || cursor < session.cursor || cursor > session.sent) {
      throw new Error('Invalid terminal cursor.')
    }
    session.polling = true
    try {
      session.pending = session.pending.slice(cursor - session.cursor)
      session.cursor = cursor
      if (session.pending.length < maxPending) { session.drain?.(); session.drain = null }
      if (!session.pending.length && !session.ended) {
        await new Promise(resolve => {
          const finish = () => {
            clearTimeout(timeout)
            session.wake = null
            signal.removeEventListener('abort', finish)
            resolve()
          }
          const timeout = setTimeout(finish, 12000)
          session.wake = finish
          signal.addEventListener('abort', finish, { once: true })
          if (signal.aborted) finish()
        })
      }
      signal.throwIfAborted()
      if (session.closed || vault.locked) throw new Error('Terminal closed.')
      let data = session.pending.slice(0, maxFrame)
      if (/[\ud800-\udbff]$/.test(data)) data = data.slice(0, -1)
      session.sent = cursor + data.length
      return { data, cursor: session.sent, ended: session.ended && data.length === session.pending.length, exitCode: session.exitCode }
    } finally { session.polling = false }
  }
  const request = async (body, signal, peer) => {
    if (body.action === 'open') {
      return (await audit.track('terminal', typeof body.alias === 'string' && /^[\w.-]+$/.test(body.alias) ? body.alias : undefined,
        'open', 'settings', async () => ({ value: await open(body, signal, peer), exitCode: 0 }))).value
    }
    const session = sessions.get(body.token)
    if (!session || session.peerId !== peer?.id || !session.handle || vault.locked) throw new Error('Terminal unavailable.')
    touch(session)
    if (body.action === 'close') {
      await stop(session)
      return { closed: true }
    }
    if (body.action === 'poll') return poll(session, body.cursor, signal)
    if (session.ended || session.writing || body.sequence !== session.input + 1) throw new Error('Invalid terminal input sequence.')
    session.writing = true
    try {
      if (body.action === 'resize') {
        const { cols, rows } = dimensions(body)
        await session.handle.resize(cols, rows)
      } else if (body.action === 'input' && typeof body.data === 'string' && body.data.length <= maxInput) {
        await session.handle.write(body.data)
      } else throw new Error('Invalid terminal input.')
      return { sequence: ++session.input }
    } finally { session.writing = false }
  }
  return {
    request, available,
    counts() {
      const result = new Map()
      for (const session of sessions.values()) {
        if (session.handle && !session.closed && !session.ended) result.set(session.alias, (result.get(session.alias) ?? 0) + 1)
      }
      return result
    },
    closeAll: alias => Promise.all([...sessions.values()].filter(session => !alias || session.alias === alias).map(stop)),
  }
}
