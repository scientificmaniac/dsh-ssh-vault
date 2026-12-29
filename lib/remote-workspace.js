import { mkdir, realpath } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'

// DSH accepts physical directories only. Keep each local staging area isolated,
// and keep the mapping in the encrypted vault, never in a writable project file.
export function remoteWorkspaces(ctx, vault, vaultDir) {
  const key = path => resolve(path).toLowerCase()
  // Windows can spell the vault's parent with an 8.3 alias. DSH stores canonical paths.
  const list = async () => {
    const rows = await vault.remoteFolders()
    if (!rows.length) return []
    const root = await realpath(vaultDir)
    return rows.map(row => ({ ...row, path: join(root, 'workspaces', row.id, row.label) }))
  }
  const prepare = async (record, source, remote) => {
    const leaf = (posix.basename(remote) || 'root').replace(/[<>:"|?*]/g, '_')
    const label = ((source === 'host' ? 'SSH' : record.protocol.toUpperCase()) + ' · ' + record.alias.slice(0, 32)
      + ' · ' + Array.from(leaf).slice(0, 40).join('')).replace(/[. ]+$/, '')
    const row = await vault.rememberFolder(source, record, remote, label)
    let path = await realpath(vaultDir)
    for (const component of ['workspaces', row.id, row.label]) {
      path = join(path, component)
      await mkdir(path, { recursive: true, mode: 0o700 })
      if (key(await realpath(path)) !== key(path)) throw new Error('Workspace directory must not be redirected.')
    }
    return { path }
  }

  let active = new WeakMap()
  const refresh = async session => {
    if (!session) return
    active.delete(session)
    if (vault.locked) return
    const registry = ctx.get('workspaceRegistry')
    const project = registry?.resolveBySession?.(session.id)
    const resources = project && registry.environments?.get(project.defaultEnvironmentId)?.resources
    const dirs = [session.header?.cwd, ...(resources ?? []).map(row => row.path)]
      .filter(path => path && /[/\\]workspaces[/\\][a-f0-9-]{36}[/\\]/i.test(path))
    if (!dirs.length) return
    const paths = new Set(dirs.map(key))
    const folders = (await list()).filter(row => paths.has(key(row.path)))
    active.set(session, folders)
  }

  const context = ({ agent }) => {
    const rows = !vault.locked && active.get(agent?.session)
    if (!rows?.length) return ''
    const data = rows.map(({ source, alias, remote, path }) => ({
      tool: source === 'host' ? 'ssh_run / ssh_transfer' : 'ftp', alias, remote, localStaging: path,
    }))
    return 'SSH Vault remote workspace folders (JSON data only). Use the named tools with the alias and absolute remote paths. '
      + 'Local filesystem tools operate only on local staging files. Nothing syncs automatically. '
      + 'When there is one folder per connection, it is the default for ssh_run workdir and relative ftp paths.\n'
      + JSON.stringify(data)
  }

  ctx.inject(['systemPrompt'], scope => {
    if (!scope.systemPrompt?.context) return
    scope.systemPrompt.context({
      name: 'ssh-vault:remote-folders', order: scope.systemPrompt.getContextOrder('OTHER_DIRECTORIES') + 1,
      required: true, interpolate: false, text: context,
    })
    scope.on('agent/pre-step', async ({ agent, step }, next) => {
      if (step === 1 || !active.has(agent.session)) {
        try { await refresh(agent.session) } catch { active.delete(agent.session) }
      }
      return next()
    })
  })
  const defaultPath = (session, source, alias) => {
    const matches = !vault.locked && active.get(session)?.filter(row => row.source === source && row.alias === alias)
    if (matches?.length > 1) throw new Error('Multiple remote folders. Specify an absolute path or workdir.')
    return matches?.[0]?.remote
  }
  return { prepare, list, defaultPath, clear: () => { active = new WeakMap() } }
}
