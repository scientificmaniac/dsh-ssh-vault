// Icon names are local identifiers. Never use remote output as a URL, SVG or CSS.
const linuxIcons = new Set([
  'ubuntu', 'debian', 'kali', 'centos', 'rocky', 'almalinux', 'rhel', 'fedora',
  'arch', 'manjaro', 'alpine', 'opensuse', 'sles', 'linuxmint', 'nixos', 'deepin',
  'pop', 'elementary', 'zorin', 'openwrt', 'amzn', 'ol', 'linux',
  'openeuler', 'anolis', 'uos', 'kylin', 'alinux', 'tencentos', 'raspbian', 'gentoo',
  'endeavouros', 'parrot', 'slackware', 'void', 'proxmox', 'openmediavault',
  'qnap', 'synology', 'truenas', 'unraid',
])
const kernelIcons = new Map([
  ['darwin', 'macos'], ['freebsd', 'freebsd'], ['netbsd', 'netbsd'], ['openbsd', 'openbsd'],
  ['vmkernel', 'esxi'], ['pfsense', 'pfsense'], ['opnsense', 'opnsense'],
])
export const osIcons = new Set([...linuxIcons, ...kernelIcons.values(), 'windows', 'terminal'])

const aliases = new Map([
  ['archlinux', 'arch'], ['rockylinux', 'rocky'], ['redhat', 'rhel'], ['centos-stream', 'centos'],
  ['opensuse-leap', 'opensuse'], ['opensuse-tumbleweed', 'opensuse'], ['opensuse-slowroll', 'opensuse'],
  ['suse', 'sles'], ['sled', 'sles'], ['oraclelinux', 'ol'], ['raspios', 'raspbian'],
  ['tlinux', 'tencentos'], ['truenas-scale', 'truenas'], ['pve', 'proxmox'],
  ['parrotsec', 'parrot'], ['dsm', 'synology'], ['qts', 'qnap'], ['voidlinux', 'void'],
])

function linuxIcon(id) {
  const name = aliases.get(id) ?? id
  return linuxIcons.has(name) ? name : undefined
}

// Parse os-release as data only. Quotes and escaped shell characters are literal,
// including on hosts whose release file contains command substitutions.
function unquote(value) {
  const raw = value.trim()
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1)
  const quoted = raw.startsWith('"') && raw.endsWith('"')
  const body = quoted ? raw.slice(1, -1) : raw
  return body.replace(quoted ? /\\(["\\$\x60])/g : /\\(.)/g, '$1')
}

function label(value) {
  return typeof value === 'string'
    ? value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 160)
    : ''
}

// Legacy redhat-release and pre-upgrade ssh_probe records have only a display name.
function legacyIcon(name) {
  if (/^Red Hat Enterprise Linux\b/i.test(name)) return 'rhel'
  if (/^Oracle Linux\b/i.test(name)) return 'ol'
  if (/^Amazon Linux\b/i.test(name)) return 'amzn'
  if (/^Alibaba Cloud Linux\b/i.test(name)) return 'alinux'
  if (/^UnionTech OS\b/i.test(name)) return 'uos'
  if (/^Raspberry Pi OS\b/i.test(name)) return 'raspbian'
  if (/^Linux Mint\b/i.test(name)) return 'linuxmint'
  return linuxIcon(name.split(/\s+/)[0].toLowerCase())
}

export function detectRemoteOs({ kernel = '', os = '' }, release = {}) {
  const system = label(kernel).split(/\s+/)[0].toLowerCase()
  const name = label(release.PRETTY_NAME || release.NAME || unquote(label(os).replace(/^(?:PRETTY_NAME|NAME|Caption)=/i, '')))
  if (kernelIcons.has(system)) {
    return { icon: kernelIcons.get(system), prettyName: name || (system === 'darwin' ? 'macOS' : label(kernel)) }
  }
  if (/^(?:Microsoft\s+)?Windows\b/i.test(label(kernel))
    || (!release.ID && !release.ID_LIKE && /^(?:Microsoft\s+)?Windows\b/i.test(name))) {
    return { icon: 'windows', prettyName: name || label(kernel) }
  }

  const id = label(release.ID).toLowerCase()
  const like = label(release.ID_LIKE).toLowerCase().split(/\s+/).filter(Boolean)
  const icon = linuxIcon(id) || like.map(linuxIcon).find(Boolean)
    || (!id && !like.length && legacyIcon(name))
    || (system === 'linux' ? 'linux' : undefined)
  if (icon) return { icon, prettyName: name || id || (icon === 'linux' ? 'Linux' : icon) }
  // An explicit, unrecognised platform replaces a stale icon after a reinstall.
  // Missing data, on the other hand, should retain the last successful result.
  if (system || id) return { icon: 'terminal', prettyName: name || id || label(kernel) }
}

export function cachedRemoteOs(record) {
  const cached = record.detectedOs
  if (osIcons.has(cached?.icon)) return { icon: cached.icon, prettyName: label(cached.prettyName) }
  if (record.probe) return detectRemoteOs(record.probe)
}

// Keep structured OS metadata separate from human-readable probe output.
export function parseProbeOutput(stdout, cached) {
  const facts = {}
  const release = {}
  let pending
  for (const line of String(stdout ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const match = /^##(\w+)##(.*)$/.exec(line)
    if (!match) {
      // cmd.exe ver and old WMIC print their results on the next non-empty line.
      if (pending && /^(?:Microsoft Windows\b|Caption=)/i.test(line.trim())) {
        // The label before the build number uses cmd's active OEM code page.
        facts[pending] = line.trim().replace(/^Caption=/i, '')
          .replace(/^Microsoft Windows\s*\[[^\d]*(\d+(?:\.\d+)+)\]$/i, 'Microsoft Windows $1')
        pending = undefined
      }
      continue
    }
    const [, key, value] = match
    pending = undefined
    if (key === 'release') {
      const field = /^(ID|ID_LIKE|PRETTY_NAME|NAME)=(.*)$/.exec(value)
      if (field) release[field[1]] = unquote(field[2])
    } else if (!Object.hasOwn(Object.prototype, key)) {
      facts[key] = value.trim()
      if (!facts[key] && (key === 'kernel' || key === 'os')) pending = key
    }
  }
  let detectedOs = detectRemoteOs(facts, release)
  // A missing or temporarily unreadable release file should not downgrade a
  // known distribution to the generic Linux icon.
  if (detectedOs?.icon === 'linux' && !release.ID && !release.NAME && !release.PRETTY_NAME
    && !facts.os && linuxIcons.has(cached?.icon)) detectedOs = cached
  if (detectedOs) facts.os = detectedOs.prettyName
  return { facts, detectedOs }
}
