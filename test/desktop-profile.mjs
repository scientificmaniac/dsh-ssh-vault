/**
 * Test-only Cordis plugin for desktop-loopback.mjs. Drive real DSH presets
 * and ToolExecutionPipeline without creating a model turn or using an API key.
 */
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'

export const inject = ['agents', 'agentPresets', 'permissionPresets', 'tools', 'workspaceRegistry', 'jobs']
export function apply(ctx, { folder, root }) {
  const handles = []
  const events = []
  const ready = name => readFile(join(root, name)).then(() => true, () => false)
  const report = async (name, data) => writeFile(join(root, name), JSON.stringify(data))
  const create = async (meta, parent) => {
    const handle = await ctx.agents.create({
      meta,
      setup: async scope => {
        if (parent) ctx.agentPresets.composeFrom(scope, parent.ctx)
        else await ctx.agentPresets.mount(scope, meta.agentPreset)
      },
    })
    handles.push(handle)
    return handle.agent
  }
  const call = async (agent, name, args) => {
    const batch = await ctx.tools.execute({
      calls: [{ type: 'tool_call', id: randomUUID(), name, arguments: JSON.stringify(args) }],
      agent, signal: AbortSignal.timeout(15000),
    })
    const { result } = batch.results[0]
    return { error: result.isError, code: result.error?.info?.code, text: result.content.map(row => row.text).join('') }
  }
  const run = async () => {
    const project = await ctx.workspaceRegistry.create(folder, 'Vault test')
    const parent = await create({ cwd: folder, agentPreset: 'standard' })
    await project.attachSession(parent.id)
    await ctx.get('sessionTitle').rename(parent.session, 'Linked test')
    const child = await create({ cwd: folder, parentSession: parent.id, origin: 'subagent', delegationDepth: 1, agentPreset: 'standard' }, parent)
    const other = await create({ cwd: root, agentPreset: 'standard' })
    const local = await ctx.workspaceRegistry.create(root, 'Local test')
    await local.attachSession(other.id)
    await ctx.get('sessionTitle').rename(other.session, 'Unlinked test')
    const names = ['ssh_hosts', 'ssh_run', 'ssh_probe', 'ssh_transfer', 'ssh_tunnel', 'ssh_workspace', 'ftp', 'ftp_sites']
    const exposed = agent => ctx.tools.getAll(agent).map(row => row.name).filter(name => names.includes(name) || name === 'run_code').sort()
    assert.deepEqual(exposed(parent), names.sort())
    assert.equal(ctx.permissionPresets.current(parent.session), 'workspace-write')
    const folders = agent => call(agent, 'ssh_workspace', { action: 'folders' })
    const initial = await folders(parent)
    assert.ok(!initial.error, initial.text)
    assert.equal(JSON.parse(initial.text)[0].alias, 'demo')
    assert.equal((await folders(other)).text, '[]')
    assert.equal((await folders(child)).text, '[]')
    await project.detachSession(parent.id)
    assert.equal((await folders(parent)).text, '[]')
    await project.attachSession(parent.id)
    assert.equal((await folders(parent)).text, initial.text)
    const denied = await call(child, 'ssh_workspace', { action: 'list', id: JSON.parse(initial.text)[0].id })
    assert.ok(denied.error && /unavailable/.test(denied.text))
    const lift = child.ctx.tools.restrict({ deny: ['ssh_workspace'] })
    assert.ok(!exposed(child).includes('ssh_workspace') && exposed(parent).includes('ssh_workspace'))
    await lift()
    assert.ok(exposed(child).includes('ssh_workspace'))
    events.push('bound parent, unbound child with inherited cwd, scoped restrictions and unrelated session')
    await ctx.agentPresets.select(other, 'chat')
    assert.deepEqual(exposed(other), [])
    assert.equal((await folders(other)).code, 'UNKNOWN_TOOL')
    await ctx.agentPresets.select(other, 'ptc')
    assert.deepEqual(exposed(other), ['run_code'])
    assert.equal((await folders(other)).code, 'UNKNOWN_TOOL')
    const code = "inspect(await tools.ssh_hosts({action:'list'}))"
    const program = await call(other, 'run_code', { code, description: 'List test aliases' })
    assert.ok(!program.error && program.text.includes('demo'), program.text)
    const command = { host: 'demo', command: 'fixture-check' }
    const inner = { code: 'inspect(await tools.ssh_run(' + JSON.stringify(command) + '))', description: 'Test permission' }
    ctx.permissionPresets.set(other.session, 'read-only')
    const nested = await call(other, 'run_code', inner)
    assert.match(nested.text, /read-only|仅可查看/, nested.text)
    ctx.permissionPresets.set(other.session, 'auto')
    const outer = await call(other, 'run_code', inner)
    assert.equal(outer.code, 'AUTO_REVIEW_FAILED', outer.text)
    await ctx.agentPresets.select(other, 'standard')
    assert.deepEqual(exposed(other), names)
    events.push('standard, chat, ptc SDK, standard')
    ctx.permissionPresets.set(other.session, 'read-only')
    const restricted = await call(other, 'ssh_run', command)
    assert.ok(restricted.error && /read-only|仅可查看/.test(restricted.text), restricted.text)
    assert.equal((await folders(other)).text, '[]')
    ctx.permissionPresets.set(other.session, 'auto')
    const auto = await call(other, 'ssh_run', command)
    assert.equal(auto.code, 'AUTO_REVIEW_FAILED', auto.text)
    events.push('PTC + native read-only, Auto rejected missing conversation')
    // Exercise the built-in ApprovalService with a scripted answerer for
    // these fixture agents. Never submit a model prompt.
    const ptc = await create({ cwd: root, agentPreset: 'ptc' })
    let asks = 0, ptcAsks = 0
    ctx.on('approval/request', (req, next) => {
      if (req.agent === ptc && req.toolName === 'ssh_run') { ptcAsks++; return 'rejected' }
      if (req.agent !== parent || req.toolName !== 'ssh_run') return next()
      return ++asks === 2 ? 'allowed-once' : 'rejected'
    }, { prepend: true })
    ptc.session.append('turn/start', { turn: 1 })
    try {
      const refused = await call(ptc, 'run_code', inner)
      assert.equal(ptcAsks, 1, refused.text)
      assert.match(refused.text, /rejected|APPROVAL_REJECTED/i)
    } finally {
      ptc.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    }
    parent.session.append('turn/start', { turn: 1 })
    try {
      assert.equal((await call(parent, 'ssh_run', command)).code, 'APPROVAL_REJECTED')
      const one = await call(parent, 'ssh_run', { host: 'demo', command: 'fixture-approved' })
      assert.ok(!one.error && one.text.includes('demo@fixture'), one.text)
      assert.equal((await call(parent, 'ssh_run', command)).code, 'APPROVAL_REJECTED')
      assert.equal(asks, 3)
    } finally {
      parent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    }
    events.push('workspace-write reject, allow once, reject')
    ctx.permissionPresets.set(parent.session, 'danger-full-access')
    const started = await call(parent, 'ssh_run', { host: 'demo', command: 'fixture-pending', run_in_background: true })
    assert.ok(!started.error, started.text)
    const id = /started background job (\S+)/.exec(started.text)?.[1]
    assert.ok(id, started.text)
    assert.equal(ctx.jobs.get(id, parent.id).owner, parent.id)
    for (const viewer of [child, other]) {
      assert.ok(!ctx.jobs.list(viewer.id).some(row => row.id === id))
      assert.throws(() => ctx.jobs.read(id, viewer.id), { code: 'JOB_FOREIGN_SESSION' })
      assert.throws(() => ctx.jobs.kill(id, viewer.id), { code: 'JOB_FOREIGN_SESSION' })
    }
    events.push('owned job, foreign list/read/kill')
    await report('host-done', { events, id })
  }
  const controller = new AbortController()
  void (async () => {
    while (!controller.signal.aborted && !await ready('start')) await delay(100)
    if (!controller.signal.aborted) await run()
  })().catch(error => report('host-done', { events, failure: error.stack?.slice(0, 1000) }))
  ctx.effect(() => async () => {
    controller.abort()
    for (const handle of handles.reverse()) await handle.dispose()
  })
}
