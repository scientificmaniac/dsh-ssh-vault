import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { interactiveSpec, interactiveTerminals } from '../lib/interactive.js'

const connection = {
  sshExecutable: 'ssh', askpassPath: 'helper.cmd', secret: 'fixture-password',
  record: { alias: 'demo', host: 'example.test', port: 22, username: 'user', auth: { type: 'password' } },
}
const size = { rows: 32, cols: 100 }
test('embedded shell uses the native PTY provider, disables local escapes and does not pass credentials as arguments', () => {
  const spec = interactiveSpec(connection, size)
  assert.match(spec.argv[0], /ssh(?:\.exe)?$/)
  assert.deepEqual(spec.argv.slice(1, 3), ['-e', 'none'])
  assert.equal(spec.argv.at(-1), 'user@example.test')
  assert.ok(spec.argv.includes('-tt') && spec.argv.includes('PermitLocalCommand=no'))
  assert.ok(!JSON.stringify(spec.argv).includes(connection.secret))
  assert.equal(spec.env.DSH_SSH_ASKPASS_SECRET, connection.secret)
  const manual = interactiveSpec({ ...connection, interactiveAuth: true }, size)
  assert.equal(manual.env.SSH_ASKPASS_REQUIRE, 'never')
  assert.ok(!JSON.stringify(manual).includes(connection.secret))
  assert.throws(() => interactiveSpec(connection, { ...size, cols: 0 }))
})

function fixture() {
  const output = new PassThrough()
  const keys = [], events = [], sizes = []
  let ended, stopped = false
  const done = new Promise(resolve => { ended = resolve })
  const peerAbort = new AbortController()
  const peer = { id: 'fixture', signal: peerAbort.signal }
  const service = interactiveTerminals({
    provider: () => ({ spawnTerminal: async () => ({
      output, done, write: async text => keys.push(text), resize: async (...pair) => sizes.push(pair),
      terminate: async () => { stopped = true; output.end(); ended({ exitCode: 1 }) },
    }) }),
    connect: async () => connection, vault: {},
    tasks: { begin: async meta => {
      events.push(meta)
      return { running() {}, finish(status) { events.push(status) } }
    } },
    audit: { track: (...args) => { const task = args.pop(); events.push(args); return task() } },
  })
  const call = (body, who = peer) => service.request(body, new AbortController().signal, who)
  return { service, output, keys, events, sizes, peerAbort, call, stopped: () => stopped,
    exit: () => { output.end(); ended({ exitCode: 0 }) } }
}

test('sequenced I/O, bounded replay until acknowledgement, resize and natural exit', async () => {
  const f = fixture()
  const open = { action: 'open', alias: 'demo', ...size }
  await assert.rejects(f.call(open))
  const { token } = await f.call({ ...open, confirm: true })
  const input = { token, action: 'input', sequence: 1, data: 'private-input\r' }
  await assert.rejects(f.call(input, { id: 'other' }))
  await f.call(input)
  await assert.rejects(f.call(input))
  assert.deepEqual(f.keys, ['private-input\r'])
  await f.call({ token, action: 'resize', sequence: 2, cols: 90, rows: 24 })
  assert.deepEqual(f.sizes, [[90, 24]])
  const bytes = Buffer.from('测试🔑')
  f.output.write(bytes.subarray(0, 1))
  f.output.write(bytes.subarray(1))
  const read = cursor => f.call({ action: 'poll', token, cursor })
  const frame = await read(0)
  assert.equal(frame.data, '测试🔑')
  assert.deepEqual(await read(0), frame)
  f.output.write('xyz')
  assert.equal((await read(frame.cursor)).data, 'xyz')
  f.exit()
  const final = await read(frame.cursor + 3)
  assert.ok(final.ended && final.exitCode === 0)
  assert.ok(f.events.includes('completed'))
  for (const secret of ['private-input', '测试', token, connection.secret]) assert.ok(!JSON.stringify(f.events).includes(secret))
  await f.service.closeAll()
})

test('peer disconnect and vault cleanup close the shell and unblock pending reads', async () => {
  for (const byPeer of [true, false]) {
    const f = fixture()
    const { token } = await f.call({ action: 'open', alias: 'demo', confirm: true, ...size })
    const poll = assert.rejects(f.call({ action: 'poll', token, cursor: 0 }))
    if (byPeer) f.peerAbort.abort()
    else await f.service.closeAll()
    await poll
    assert.ok(f.stopped())
    await assert.rejects(f.call({ action: 'input', token, sequence: 1, data: 'x' }))
  }
})
