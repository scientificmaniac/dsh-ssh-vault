import { t } from './i18n.js'

// Only operations with a fixed read effect belong here. Never classify shell
// commands by parsing their text. A download also writes to the local machine.
function readOnly(name, args) {
  switch (name) {
    case 'ssh_hosts': return ['list', 'show', 'known', 'audit'].includes(args?.action)
    case 'ftp_sites': return ['list', 'show'].includes(args?.action)
    case 'ssh_workspace': return ['folders', 'list', 'search', 'read'].includes(args?.action)
    case 'ftp': return ['list', 'stat'].includes(args?.action)
    case 'ssh_tunnel': return args?.action === 'list'
    case 'ssh_probe': return true
    default: return false
  }
}

// Native calls and PTC subcalls share this waterfall. DSH reviews the outer
// run_code in Auto mode. Never replace a host denial, cancellation or prompt.
export function sessionPolicy(ctx) {
  const definitions = new WeakSet()
  const asked = new WeakSet()
  function policy(exec) {
    let tool = exec.definition
    while (tool && !definitions.has(tool)) tool = tool.origin
    const session = exec.agent?.session
    if (!tool || !session || readOnly(tool.name, exec.arguments)) return
    const permissions = ctx.get('permissionPresets')
    if (!permissions) return // Older profiles without DSH permission presets.
    const mode = permissions.current(session)
    if (mode === 'danger-full-access' || mode === 'auto') return
    if (mode === 'read-only') return { kind: 'deny', reason: t('ssh.sessionReadOnly', { tool: tool.name }) }
    const args = exec.arguments
    const target = args?.host ?? args?.alias ?? args?.site ?? args?.id
    const label = typeof target === 'string' && /^[\w.-]{1,160}$/.test(target) ? tool.name + ' (' + target + ')' : tool.name
    return { kind: 'ask', reason: t('ssh.sessionApproval', { tool: label }) }
  }
  ctx.on?.('tools/pre-execute', async (exec, next) => {
    const decision = await next()
    if (decision.kind === 'deny' || decision.kind === 'cancel') return decision
    const rule = policy(exec)
    if (!rule || rule.kind === 'deny') return rule ?? decision
    asked.add(exec)
    return decision.kind === 'ask' ? decision : rule
  }, { prepend: true })
  // The host checks guards after approval. A permission downgrade while the
  // prompt is open must take effect before dispatch, including for PTC.
  ctx.tools.guard?.(exec => {
    const rule = policy(exec)
    if (rule && (rule.kind === 'deny' || !asked.has(exec))) return rule.reason
  })
  return tool => {
    definitions.add(tool)
    return tool
  }
}
