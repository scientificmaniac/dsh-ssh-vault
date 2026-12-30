import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createRemoteFiles } from '../lib/remote-files.js'
import { createWorkspaceFiles } from '../lib/workspace-files.js'

function fixture() {
  const link = { source: 'host', id: 'test', alias: 'demo', remote: '/project', path: 'local-staging' }
  const state = { linked: true }
  const workspaces = {
    list: async () => [link],
    bound: async session => session?.id === 'bound' && state.linked ? [link] : [],
  }
  const contents = new Map([['/project/a.txt', 'a\nb\n'], ['/project/code/test.js', 'ok']])
  const auditEvents = []
  const run = async ({ operation, remotePath, targetPath, localPath }) => {
    assert.ok(remotePath === '/project' || remotePath.startsWith('/project/'))
    const ok = { exitCode: 0 }
    if (operation === 'list') {
      const rows = ['Remote working directory: ' + remotePath]
      if (remotePath === '/project') rows.push('drwxr-xr-x 1 user group 0 Jun  2 01:02 code', 'lrwxrwxrwx 1 user group 5 Jun  2 01:02 alias -> /else')
      for (const [path, text] of contents) if (path.slice(0, path.lastIndexOf('/')) === remotePath) {
        rows.push('-rw-r--r-- 1 user group ' + Buffer.byteLength(text) + ' Jun  2 01:02 ' + path.slice(remotePath.length + 1))
      }
      return { ...ok, stdout: rows.join('\n') }
    }
    if (operation === 'download') await writeFile(localPath, contents.get(remotePath))
    else if (operation === 'upload') contents.set(remotePath, await readFile(localPath, 'utf8'))
    else if (operation === 'rename') { contents.set(targetPath, contents.get(remotePath)); contents.delete(remotePath) }
    else if (operation === 'delete') contents.delete(remotePath)
    else assert.fail(operation)
    return ok
  }
  const remote = createRemoteFiles({ connect: async () => ({ run, record: {}, sftp: true }), lock: (_, run) => run(),
    audit: { track: async (...args) => { const run = args.pop(); auditEvents.push(args); return run() } } })
  const { request, tool } = createWorkspaceFiles(workspaces, remote)
  const call = async (args, id = 'bound') => JSON.parse(await tool.execute({ id: link.id, ...args }, {
    agent: { id: 'session-owner', session: { id } },
  }))
  return { state, request, call, contents, auditEvents }
}

test('workspace tool resolves only current session folders and never follows a child link outside the root', async () => {
  const { call, state } = fixture()
  assert.deepEqual(await call({ action: 'folders' }, 'other'), [])
  assert.equal((await call({ action: 'folders' }))[0].remote, '/project')
  assert.ok(!JSON.stringify(await call({ action: 'folders' })).includes('local-staging'))
  for (const path of ['../secret', '/file', 'a/../b', 'C:\\dir', 'code//test.js', 'alias/file']) {
    await assert.rejects(call({ action: 'read', path }))
  }
  const rows = await call({ action: 'list', path: 'code' })
  assert.equal(rows.entries[0].name, 'test.js')
  const found = await call({ action: 'search', query: 'TEST' })
  assert.equal(found.scanned, 2)
  assert.equal(found.results[0].path, 'code/test.js')
  state.linked = false
  await assert.rejects(call({ action: 'read', path: 'a.txt' }))
})

test('direct workspace editing enforces revisions, explicit confirmation and create-only semantics', async () => {
  const { call, contents, auditEvents } = fixture()
  const read = await call({ action: 'read', path: 'a.txt' })
  assert.equal(read.text, 'a\nb\n')
  const write = { action: 'write', revision: read.revision, text: 'new content', path: 'a.txt' }
  await assert.rejects(call(write))
  assert.equal((await call({ ...write, confirm: true })).saved, true)
  assert.equal(contents.get('/project/a.txt'), 'new content')
  await assert.rejects(call({ ...write, confirm: true, text: 'stale' }), { code: 'editConflict' })
  const create = { action: 'create', path: 'code/new.txt', text: 'from workspace', confirm: true }
  await call(create)
  assert.equal(contents.get('/project/code/new.txt'), create.text)
  await assert.rejects(call(create))
  await assert.rejects(call({ ...create, text: 'stale', path: 'code/newer.txt' }, 'other'))
  assert.ok(auditEvents.every(([tool, alias, , owner]) => tool === 'ssh_workspace' && alias === 'demo' && owner === 'session-owner'))
})

test('workspace HTTP operations ignore supplied host and path, and stop when a link disappears', async () => {
  const { request, contents } = fixture()
  const root = await request({ operation: 'list', id: 'test', alias: 'elsewhere', path: '/other' })
  assert.equal(root.relative, '')
  const file = root.entries.find(row => row.name === 'a.txt')
  await request({ operation: 'rename', id: 'test', ...file, endpoint: root.endpoint, to: 'b.txt', confirm: true })
  assert.ok(contents.has('/project/b.txt'))
  await assert.rejects(request({ operation: 'delete', id: 'absent', name: 'b.txt', confirm: true }))
})
