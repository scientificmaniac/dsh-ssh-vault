import { authOptions, connectionOptions, sshEnvironment, runProcess } from './ssh.js'

// Start-Process takes a single Windows command line. Escape for CommandLineToArgvW,
// keeping every field out of PowerShell source and preventing extra switches.
export function quoteWindowsArg(value) {
  if (/[\r\n\0]/.test(value)) throw new Error('Invalid terminal argument.')
  return '"' + String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"'
}

export function terminalArgs(connection) {
  const { record, bindAddress, interactiveAuth } = connection
  return [
    '-tt', '-o', 'RemoteCommand=none', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no',
    ...connectionOptions(connection), ...authOptions(record.auth, interactiveAuth),
    ...(bindAddress ? ['-b', bindAddress] : []),
    '-p', String(record.port), '--', `${record.username}@${record.host}`,
  ]
}

// Local desktop only. The new console owns stdin, screen state, resizing and session lifetime.
export async function openTerminal(connection, run = runProcess) {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '$program = $env:DSH_TERMINAL_EXE',
    '$arguments = $env:DSH_TERMINAL_ARGS',
    'Remove-Item Env:DSH_TERMINAL_EXE, Env:DSH_TERMINAL_ARGS',
    '$process = Start-Process -FilePath $program -ArgumentList $arguments -WindowStyle Normal -PassThru',
    '[Console]::WriteLine($process.Id)',
  ].join('\n')
  const env = { ...process.env, ...sshEnvironment(connection.record, connection.askpassPath, connection.interactiveAuth ? undefined : connection.secret) }
  if (connection.interactiveAuth) {
    delete env.SSH_ASKPASS
    delete env.DSH_SSH_ASKPASS_SECRET
    env.SSH_ASKPASS_REQUIRE = 'never'
  }
  const result = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    timeoutMs: 15000, maxOutputBytes: 2000,
    env: { ...env,
      DSH_TERMINAL_EXE: connection.sshExecutable, DSH_TERMINAL_ARGS: terminalArgs(connection).map(quoteWindowsArg).join(' ') },
  })
  if (result.exitCode !== 0 || !/^\d+$/.test(result.stdout.trim())) throw new Error('Could not open an interactive Windows console.')
  return { opened: true }
}
