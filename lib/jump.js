// OpenSSH ProxyCommand. stdin/stdout belong exclusively to the forwarded SSH transport.
import { spawn } from 'node:child_process'
import { authOptions, connectionOptions, jumpRoute, sshEnvironment } from './ssh.js'

const { hops, askpassPath, sshExecutable, knownHostsPath, connectTimeoutSec, sshConfigFile } = JSON.parse(process.env.DSH_SSH_ROUTE)
const [{ record, secret, destination }, ...rest] = hops
if (rest.length) record[jumpRoute] = { hops: rest, askpassPath, sshExecutable, knownHostsPath, connectTimeoutSec, sshConfigFile }
const env = { ...process.env }
for (const key of ['DSH_SSH_ROUTE', 'DSH_SSH_ASKPASS_SECRET', 'SSH_ASKPASS_REQUIRE', 'SSH_ASKPASS']) delete env[key]
const args = [
  '-T', ...connectionOptions({ record, knownHostsPath, connectTimeoutSec, sshConfigFile }),
  ...authOptions(record.auth),
  ...(record.bindAddress ? ['-b', record.bindAddress] : []),
  '-p', String(record.port), '-W', destination, '--', `${record.username}@${record.host}`,
]
const child = spawn(sshExecutable, args, {
  windowsHide: true, stdio: 'inherit', env: { ...env, ...sshEnvironment(record, askpassPath, secret) },
})
child.on('error', (error) => console.error(`Jump ${record.alias}: ${error.code}`))
child.on('close', (code) => {
  if (code !== 0) console.error(`Jump ${record.alias} failed (exit ${code ?? 'signal'}).`)
  process.exitCode = code ?? 1
})
