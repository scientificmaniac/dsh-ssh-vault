// Applies to the plugin's own entry points. An interactive shell or an
// arbitrary command has the rights of the remote account.
import { createHash } from 'node:crypto'

const common = ['agent', 'read', 'write']
const ssh = [...common, 'command', 'sudo', 'terminal', 'tunnel', 'jump']

export function policy(source, input) {
  const keys = source === 'host' ? ssh : common
  if (!Array.isArray(input?.denied) || input.denied.some(key => !keys.includes(key))) throw new Error('Invalid permissions.')
  const { expires = '', days = 30 } = input
  if (typeof expires !== 'string' || (expires && (!/^\d{4}-\d\d-\d\d$/.test(expires) ||
    !Number.isFinite(Date.parse(expires)) || new Date(expires).toISOString().slice(0, 10) !== expires)) ||
    !Number.isInteger(days) || days < 0 || days > 365) throw new Error('Invalid reminder date or interval.')
  return { denied: keys.filter(key => input.denied.includes(key)), expires, days }
}

export function securityView(record, now = Date.now()) {
  const { denied = [], expires = '', days = 30 } = record.access ?? {}
  const remaining = expires ? Math.floor(Date.parse(expires) / 86400000) - Math.floor(now / 86400000) : undefined
  const revision = createHash('sha256').update(JSON.stringify([record.alias, record.createdAt, record.updatedAt,
    record.auth?.type, record.access])).digest('hex')
  return { denied, expires, days, revision, due: remaining <= days ? remaining : undefined }
}

export function preserveAccess(previous, next, replacement) {
  delete next.access
  if (replacement) next.access = replacement
  else if (previous?.access) {
    next.access = { ...previous.access }
    if (['type', 'privateKeyPath', 'certificatePath'].some(k => previous.auth?.[k] !== next.auth?.[k])) next.access.expires = ''
  }
}

export function allow(record, ...actions) {
  const denied = record?.access?.denied
  if (!denied?.length) return
  const blocked = actions.find(key => key === 'manage' || denied.includes(key))
  if (blocked) throw Object.assign(new Error('SSH Vault permission denied (' + blocked + '). Check connection security settings.'),
    { code: 'permission', alias: record.alias })
}

export function allowFiles(record, operation, model = false) {
  if (model) allow(record, 'agent')
  allow(record, 'read')
  if (!['list', 'download', 'prepareDownload', 'readText', 'workspace', 'stat'].includes(operation)) allow(record, 'write')
}
