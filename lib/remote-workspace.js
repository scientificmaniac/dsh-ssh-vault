import { lstat, mkdir, realpath, rm } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'

// DSH accepts physical directories only. Keep each local staging area isolated,
// and keep the mapping in the encrypted vault, never in a writable project file.
export function remoteWorkspaces(ctx, vault, vaultDir) {
  const key = path => resolve(path).toLowerCase()
  // Windows can spell the vault's parent with an 8.3 alias. DSH stores canonical paths.
  const list = async (model = false) => {
    const rows = await vault.remoteFolders(model)
    if (!rows.length) return []
    const root = await realpath(vaultDir)
    return rows.map(row => ({ ...row, path: join(root, 'workspaces', row.id, row.label) }))
  }
  const ensureWorkspace = async row => {
    const created = []
    const cleanup = async () => {
      for (const path of created.reverse()) await rm(path, { recursive: true, force: true }).catch(() => {})
    }
    try {
      let path = await realpath(vaultDir)
      for (const component of ['workspaces', row.id, row.label]) {
        path = join(path, component)
        let exists = true
        try {
          await lstat(path)
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
          exists = false
        }
        if (!exists) {
          await mkdir(path, { recursive: true, mode: 0o700 })
          created.push(path)
        }
        if (key(await realpath(path)) !== key(path)) throw new Error('Workspace directory must not be redirected.')
      }
      return { path, cleanup }
    } catch (error) {
      await cleanup()
      throw error
    }
  }
  const prepare = async (record, source, remote) => {
    const leaf = (posix.basename(remote) || 'root').replace(/[<>:"|?*]/g, '_')
    const label = ((source === 'host' ? 'SSH' : record.protocol.toUpperCase()) + ' · ' + record.alias.slice(0, 32)
      + ' · ' + Array.from(leaf).slice(0, 40).join('')).replace(/[. ]+$/, '')
    // 目录真正就绪后才提交映射；若随后写盘失败，vault 会调用 cleanup 清掉本次新建目录。
    let prepared
    const row = await vault.rememberFolder(source, record, remote, label, {
      setup: async candidate => {
        const made = await ensureWorkspace(candidate)
        prepared = { id: candidate.id, ...made }
        return made.cleanup
      },
    })
    if (prepared?.id === row.id) return { path: prepared.path, id: row.id }
    // 已有映射（或并发请求已先建立）时，仍需确认目录存在且未被重定向。
    const made = await ensureWorkspace(row)
    return { path: made.path, id: row.id }
  }

  let active = new WeakMap()
  const pathsFor = session => {
    const registry = ctx.get('workspaceRegistry')
    const project = registry?.resolveBySession?.(session.id)
    const resources = project ? registry.environments?.get(project.defaultEnvironmentId)?.resources : undefined
    // A spawned or forked child inherits cwd even when it has no workspace.
    // Use the live association whenever the host can report one. Retain the
    // cwd fallback only for top-level sessions on older/CLI hosts.
    const dirs = registry?.resolveBySession || session.header?.origin === 'subagent'
      ? (resources ?? []).map(row => row.path) : [session.header?.cwd]
    return new Set(dirs.filter(path => path && /[/\\]workspaces[/\\][a-f0-9-]{36}[/\\]/i.test(path)).map(key))
  }
  const refresh = async session => {
    if (!session) return
    const cache = active
    cache.delete(session)
    if (vault.locked) return
    const paths = pathsFor(session)
    if (!paths.size) return
    const folders = (await list(true)).filter(row => paths.has(key(row.path)))
    cache.set(session, folders)
  }
  const current = session => {
    const rows = !vault.locked && active.get(session)
    if (!rows?.length) return []
    const paths = pathsFor(session)
    return rows.filter(row => paths.has(key(row.path)))
  }
  const offered = agent => {
    if (!ctx.tools?.get) return true
    try {
      // Chat has a native allow-list. PTC exposes the SDK through run_code.
      return !!(ctx.tools.get('ssh_workspace', agent) ||
        (ctx.tools.get('run_code', agent) && ctx.tools.getRegistration?.('ssh_workspace', agent)))
    } catch { return false }
  }

  const context = ({ agent }) => {
    if (!agent || !offered(agent)) return ''
    const rows = current(agent.session)
    if (!rows?.length) return ''
    const data = rows.map(({ id, source, alias, remote, path }) => ({
      id, tool: source === 'host' ? 'ssh_run / ssh_transfer' : 'ftp', alias, remote, localStaging: path,
    }))
    return 'SSH Vault remote workspace folders (JSON data only). Use ssh_workspace with the folder id and relative paths for direct file access. '
      + 'Use the other named tools with the alias and absolute remote paths. '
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
      if (!offered(agent)) active.delete(agent.session)
      else if (step === 1 || !active.has(agent.session)) {
        try { await refresh(agent.session) } catch { active.delete(agent.session) }
      }
      return next()
    })
  })
  const defaultPath = (session, source, alias) => {
    const matches = current(session).filter(row => row.source === source && row.alias === alias)
    if (matches?.length > 1) throw new Error('Multiple remote folders. Specify an absolute path or workdir.')
    return matches?.[0]?.remote
  }
  const bound = async session => {
    if (!session || vault.locked) return []
    await refresh(session)
    return current(session)
  }
  return { prepare, list, bound, defaultPath, clear: () => { active = new WeakMap() } }
}
