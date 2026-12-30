import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { normalizeForward } from './tunnel.js'
import { vmRevision } from './vm-links.js'

function rule(input) {
  try {
    const f = normalizeForward(input)
    const local = ['127.0.0.1', 'localhost', '0.0.0.0'].includes(f.localHost)
    return { type: f.type ?? 'L', local: f.localPort, remote: f.remotePort, loopback: local }
  } catch { return { type: 'invalid' } }
}

// Owner-facing, host-local service. No connection handles, targets, task output or secrets.
export function observation({ vault, observations, tunnelManager, savedTunnels, terminals }) {
  // Tags belong to a single host lifetime. Avoid persistent endpoint fingerprints.
  const scope = randomUUID()
  return Object.freeze({
    version: 1,
    locked: () => vault.locked,
    async snapshot() {
      if (vault.locked) return { locked: true }
      try {
        const { hosts, folders } = await vault.observationRows()
        const root = folders.length ? await realpath(vault.dir) : ''
        if (vault.locked) return { locked: true }
        const counts = terminals()
        const tunnels = tunnelManager.list()
        const known = new Set(tunnels.map(t => t.id))
        for (const host of hosts) {
          for (const t of host.tunnels ?? []) {
            if (known.has(t.id)) continue
            const status = t.paused ? 'paused' : savedTunnels.get(t.id)?.error ? 'restore-failed' : 'inactive'
            tunnels.push({ id: t.id, label: host.alias, forwards: t.forwards, status })
          }
        }
        return {
          hosts: hosts.map(h => {
            const test = observations.get(h.alias)
            return {
              binding: createHash('sha256').update(JSON.stringify([scope, h.alias, h.createdAt, h.host, h.port, h.username, h.jump])).digest('hex'),
              alias: h.alias, key: h.vmLink?.key, instance: h.vmLink?.instance,
              terminals: counts?.get(h.alias) ?? 0,
              test: test && test.revision === vmRevision(h) ? { at: test.at, ok: test.ok, kind: test.kind } : undefined,
            }
          }),
          folders: folders.map(row => ({
            alias: row.alias,
            digest: createHash('sha256').update(resolve(join(root, 'workspaces', row.id, row.label)).toLowerCase()).digest('hex'),
          })),
          tunnels: tunnels.map(t => ({
            id: t.id, alias: t.label, status: t.status, pid: t.pid, reconnects: t.reconnects,
            rules: Array.isArray(t.forwards) ? t.forwards.map(rule) : [{ type: 'invalid' }],
          })),
        }
      } catch {
        if (vault.locked) return { locked: true }
        throw new Error('SSH observation unavailable')
      }
    },
  })
}
