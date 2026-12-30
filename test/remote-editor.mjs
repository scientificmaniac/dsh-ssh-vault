import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createRemoteFiles } from '../lib/remote-files.js'
import { MAX_EDIT_BYTES } from '../lib/remote-editor.js'

function fixture(text, change, mode = '-rw-r-----') {
  const contents = new Map([['/test', Buffer.from(text)]])
  const modes = new Map([['/test', mode]])
  const operations = []
  const audit = []
  const signal = new AbortController().signal
  const run = async ({ operation, remotePath, localPath, targetPath, mode }) => {
    operations.push(operation)
    const result = { exitCode: 0 }
    if (operation === 'list') result.stdout = [...contents]
      .map(([name, data]) => (modes.get(name) || '-rw-r--r--') + ' 1 owner group ' + data.length + ' Oct 17 12:03 ' + name.slice(1)).join('\n')
    if (operation === 'download') await writeFile(localPath, contents.get(remotePath))
    if (operation === 'upload') contents.set(remotePath, await readFile(localPath))
    if (operation === 'chmod') {
      assert.equal(mode, '640')
      modes.set(remotePath, '-rw-r-----')
    }
    if (operation === 'delete') contents.delete(remotePath)
    if (operation === 'rename') {
      contents.set(targetPath, contents.get(remotePath))
      modes.set(targetPath, modes.get(remotePath))
      contents.delete(remotePath)
    }
    change?.({ operation, contents, remotePath, result })
    return result
  }
  const api = createRemoteFiles({ lock: (_, task) => task(), connect: () => ({ record: {}, run, sftp: false }),
    audit: { track: (...args) => { const next = args.pop(); audit.push(args); return next() } } })
  const call = body => api({ source: 'site', alias: 'demo', path: '/', ...body }, { signal })
  const open = async () => {
    const { endpoint, entries } = await call({ operation: 'list' })
    const base = { name: 'test', endpoint, stamp: entries[0].stamp }
    const original = await call({ operation: 'readText', ...base })
    const save = (text, extra) => call({ ...base, operation: 'saveText', confirm: true, revision: original.revision, text, ...extra })
    return { original, save }
  }
  return { operations, contents, audit, open }
}

test('text snapshots preserve BOM, line endings, trailing LF and mode without logging text', async () => {
  for (const raw of ['', 'no final LF', '中文\n', '\ufeffa\r\nb\r\n']) {
    const { open, operations, contents, audit } = fixture(raw)
    const { original, save } = await open()
    assert.equal(original.text, raw.replace(/^\ufeff/, '').replaceAll('\r\n', '\n'))
    assert.deepEqual(await save(original.text), original)
    assert.ok(!operations.includes('upload'))
    const saved = await save('draft-内容\n.')
    assert.equal(saved.text, 'draft-内容\n.')
    assert.notEqual(original.revision, saved.revision)
    assert.ok(operations.includes('chmod'))
    assert.equal(contents.get('/test').toString(), raw.startsWith('\ufeff') ? '\ufeffdraft-内容\r\n.' : 'draft-内容\n.')
    assert.equal(contents.size, 1)
    assert.ok(!JSON.stringify(audit).includes('draft-内容'))
  }
})

test('same-length and same-stamp content changes before and during staging reject the write', async () => {
  for (const during of [false, true]) {
    const { open, operations, contents } = fixture('before', ({ operation, contents }) => {
      if (during && operation === 'upload') contents.set('/test', Buffer.from('remote'))
    })
    const { save } = await open()
    if (!during) contents.set('/test', Buffer.from('remote'))
    await assert.rejects(save('draft'), error => error.code === 'editConflict' && error.details.text === 'remote')
    assert.equal(contents.get('/test').toString(), 'remote')
    assert.equal(contents.size, 1)
    assert.equal(operations.includes('upload'), during)
    assert.ok(!operations.includes('rename'))
  }
})

test('binary, malformed UTF-8, mixed endings, special entries and oversized documents cannot be edited', async () => {
  for (const invalid of [Buffer.from([0xff, 0xfe]), 'a\0b', '\rc', 'a\nb\r\n', '\n'.repeat(8000), 'x'.repeat(MAX_EDIT_BYTES + 1)]) {
    await assert.rejects(fixture(invalid).open(), error => ['editUnsupported', 'editTooLarge'].includes(error.code))
  }
  await assert.rejects(fixture('data', null, 'lrwxrwxrwx').open(), { code: 'editUnavailable' })
  const { operations, open } = fixture('original')
  const { save } = await open()
  for (const invalid of [null, 1, 'a\0b', '\ud800', 'x'.repeat(MAX_EDIT_BYTES + 1)]) await assert.rejects(save(invalid))
  await assert.rejects(save('draft', { confirm: false }))
  await assert.rejects(save('draft', { revision: undefined }))
  await assert.rejects(save('draft', { stamp: undefined }))
  assert.ok(!operations.includes('upload'))
})

test('a corrupt staged copy is discarded without replacing the target', async () => {
  const { contents, open } = fixture('original', ({ operation, contents, remotePath }) => {
    if (operation === 'upload') contents.set(remotePath, Buffer.from('other'))
  })
  await assert.rejects((await open()).save('draft'), { code: 'editStage' })
  assert.equal(contents.size, 1)
  assert.equal(contents.get('/test').toString(), 'original')
})

test('client diff preserves line numbers, final LF and common gaps, and bounds large changes', async () => {
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const diff = new Function(client.slice(client.indexOf('function textDiff('), client.indexOf('function DiffPreview(')) + '\nreturn textDiff')()
  const patch = diff('a\nb\nc\n', 'a\nx\nc')
  assert.equal(patch.added, 2)
  assert.equal(patch.removed, 2)
  assert.deepEqual(patch.rows.at(-1), { text: 'c', right: 3, sign: '+' })
  assert.equal(diff('a\n'.repeat(100), 'a\n'.repeat(100) + 'b').rows[3].gap, 94)
  assert.equal(diff('a\n'.repeat(8000), 'b\n'.repeat(8000)).removed, 8000)
  for (const before of ['', '\n', 'a\nx\nb', '1\n2\n1\n2\n']) {
    for (const after of ['', 'a', 'a\nb\n', '\n\n', '2\n1\n2\n1\n']) {
      const { rows } = diff(before, after)
      assert.equal(rows.filter(row => row.left).map(row => row.text).join(''), before)
      assert.equal(rows.filter(row => row.right).map(row => row.text).join(''), after)
    }
  }
})
