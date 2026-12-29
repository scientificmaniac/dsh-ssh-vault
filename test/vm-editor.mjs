// Drive the actual optional Cordis editor registered by SSH Vault. No browser,
// guest, local keys, or real network. Capture both serialization input and wire data.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const vm = {
  key: 'a'.repeat(64), instance: 'b'.repeat(64), name: 'lab',
  seed: { alias: 'lab', host: '192.0.2.1', port: 2202, username: 'guest', shell: 'bash', tags: ['vm'], description: '' },
}

function find(node, match) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, match)
      if (found) return found
    }
  } else if (node?.props) return match(node) ? node : find(node.props.children, match)
}

function editor(entries = []) {
  const hooks = [], requests = [], effects = [], done = [], guard = {}
  let cursor, definition, service, tree, source, expire
  const window = { __ModuleLoader__: { load(def) { definition = def } }, confirm: () => true }
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    createContext: () => ({ Provider: {} }), useContext: () => k => k, useCallback: fn => fn,
    useState(init) {
      const i = cursor++
      if (!(i in hooks)) hooks[i] = typeof init === 'function' ? init() : init
      return [hooks[i], value => { hooks[i] = typeof value === 'function' ? value(hooks[i]) : value }]
    },
    useRef: value => hooks[cursor++] ??= { current: value },
    useEffect(fn) { effects.push(fn()) },
  }
  runInNewContext(client, {
    window, AbortController,
    setTimeout(fn) { expire = fn; return 1 }, clearTimeout() { expire = null },
    JSON: { ...JSON, stringify(payload) { source = payload; return JSON.stringify(payload) }, parse: JSON.parse },
    fetch(url, opts) {
      return new Promise((resolve, reject) => {
        requests.push({ url, source, payload: JSON.parse(opts.body), signal: opts.signal, reject,
          reply: data => resolve({ ok: true, status: 200, json: async () => data }) })
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true })
      })
    },
  })
  definition.factory(() => react).apply({
    get() {}, inject() {}, slots: { inject() {} }, effect: fn => fn(),
    provide(name, value) { if (name === 'sshVaultVmEditor') service = value },
  })
  assert.equal(service.version, 1)
  const element = service.Create({ vm: { ...vm, guard }, entries, onDone: link => done.push(link), onCancel() {} })
  const form = find(element, n => typeof n.type === 'function')
  function render() {
    cursor = 0
    tree = form.type(form.props)
    assert.equal(tree.type, 'form')
    tree.props.ref.current = { scrollIntoView() {}, elements: { namedItem() {} } }
  }
  render()
  const field = name => find(tree, n => n.props.name === name)?.props
  return {
    window, requests, guard, done, field, render,
    change(name, value) { field(name).onChange({ target: { value } }); render() },
    submit() { const p = tree.props.onSubmit({ preventDefault() {} }); render(); return p },
    error: () => find(tree, n => n.props.role === 'alert')?.props.children.join(''),
    expire: () => expire(),
    unmount() { for (const cleanup of effects) cleanup?.() },
  }
}

test('native editor clears password immediately and returns only a link summary', async () => {
  const ui = editor()
  assert.equal(ui.field('host').value, vm.seed.host)
  assert.equal(ui.field('jump'), undefined)
  ui.change('password', 'example-password')
  const work = ui.submit()
  const [request] = ui.requests
  assert.equal(request.url, 'ssh-vault/vmCreate')
  assert.equal(request.payload.password, 'example-password')
  assert.deepEqual(request.payload.vm, { key: vm.key, instance: vm.instance, revision: '' })
  assert.equal(request.payload.confirm, true)
  assert.equal(request.payload.hostKeyPolicy, 'strict')
  assert.equal(request.source.password, undefined)
  assert.equal(ui.field('password').value, '')
  assert.equal(ui.guard.current(), false)
  await ui.submit()
  assert.equal(ui.requests.length, 1)
  const link = { alias: 'lab', revision: 'current' }
  request.reply({ ok: true, value: { link } })
  await work
  ui.render()
  assert.deepEqual(ui.done, [link])
  assert.equal(ui.field('password').value, '')
})

test('key passphrase cleared on serialization even if Vault rejects the write', async () => {
  const ui = editor()
  ui.change('authType', 'key')
  ui.change('keyPath', '/fixture/identity')
  ui.change('passphrase', 'example-secret')
  const work = ui.submit()
  const [request] = ui.requests
  assert.equal(request.payload.passphrase, 'example-secret')
  assert.equal(request.payload.privateKeyPath, '/fixture/identity')
  assert.equal(request.source.passphrase, undefined)
  assert.equal(ui.field('passphrase').value, '')
  request.reply({ ok: false, error: { message: 'alias taken' } })
  await work
  ui.render()
  assert.equal(ui.error(), 'alias taken')
  assert.equal(ui.field('passphrase').value, '')
  assert.deepEqual(ui.done, [])
})

test('network failure and timeout clear secrets and allow recovery', async () => {
  for (const timeout of [false, true]) {
    const ui = editor()
    ui.change('password', 'example-password')
    const work = ui.submit()
    const [request] = ui.requests
    if (timeout) ui.expire()
    else request.reject(new Error('offline'))
    await work
    ui.render()
    assert.equal(ui.error(), timeout ? 'vmSaveTimeout' : 'transportError')
    assert.equal(request.source.password, undefined)
    assert.equal(ui.field('password').value, '')
    assert.equal(ui.guard.current(), true)
    assert.deepEqual(ui.done, [])
  }
})

test('changing authentication clears both secret fields, decline and duplicate alias never submit', async () => {
  const ui = editor([{ alias: 'LAB' }])
  ui.change('password', 'example-password')
  ui.change('authType', 'key')
  ui.change('passphrase', 'example-secret')
  ui.change('authType', 'password')
  assert.equal(ui.field('password').value, '')
  ui.change('authType', 'key')
  assert.equal(ui.field('passphrase').value, '')
  ui.change('authType', 'agent')
  await ui.submit()
  assert.equal(ui.error(), 'duplicateAlias')
  ui.change('alias', 'other')
  ui.window.confirm = () => false
  await ui.submit()
  assert.equal(ui.requests.length, 0)
})

test('leaving the editor cancels the request without firing completion', async () => {
  const ui = editor()
  ui.change('authType', 'agent')
  const work = ui.submit()
  ui.unmount()
  await work
  assert.equal(ui.requests[0].signal.aborted, true)
  assert.deepEqual(ui.done, [])
})
