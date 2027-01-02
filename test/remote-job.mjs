import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { buildDetachScript, buildDetachStatus, buildScriptFileRunner } from '../lib/ssh.js'

const wsl = process.platform === 'win32' && process.env.DSH_TEST_WSL === '1'
const skip = process.platform !== 'linux' && !wsl
function run(script, expected = 0, shell = 'bash') {
  const args = [shell, '-c', 'eval "$(cat)"']
  const proc = spawnSync(wsl ? 'wsl.exe' : args.shift(), wsl ? ['--exec', ...args] : args,
    { input: script + '\n', encoding: 'utf8', timeout: 20000, windowsHide: true })
  assert.equal(proc.status, expected, JSON.stringify([proc.error, proc.stdout, proc.stderr]))
  return proc.stdout
}

test('job IDs cannot select other directories or inject shell syntax', () => {
  for (const token of ['../log', 'a;b', '', 'a b', 'a'.repeat(65), null, 'a\n']) {
    assert.throws(() => buildDetachScript({ token, command: 'true' }), /ID/)
    assert.throws(() => buildDetachStatus(token), /ID/)
  }
})

const command = [
  'cat <<\'EOF\'',
  'literal "$?" and \'quotes\'',
  'EOF',
  '(exit 37)',
  'rc=$?',
  'echo "ALL_EXIT=$rc"',
  'exit "$rc"',
].join('\r\n')
test('script preserves quoted heredocs, CRLF and the exact child exit code', { skip }, () => {
  for (const shell of ['sh', 'bash']) {
    const out = run(buildScriptFileRunner({ command, shell }), 37, shell)
    assert.equal(out, 'literal "$?" and \'quotes\'\nALL_EXIT=37\n')
  }
})

test('separate shells can recover a detached job without repeating it', { skip }, () => {
  const token = randomUUID()
  const dir = '/tmp/.dsh-ssh-$(id -u)-' + token
  const launch = buildDetachScript({ token, shell: 'bash',
    command: 'echo started; for i in {1..300}; do [ -e "' + dir + '/go" ] && break; sleep 0.1; done\n' + command })
  const status = buildDetachStatus(token)
  assert.match(run(status, 1), /detach_id=/)
  try {
    assert.match(run(launch), /state=started pid=\d+/)
    assert.match(run(status, 0, 'sh'), /state=running pid=\d+[\s\S]*started/)
    run(launch, 1)
    run(`touch "${dir}/go"; for i in 1 2 3 4 5 6 7 8 9 10; do [ -s "${dir}/exit" ] && break; sleep 0.2; done`)
    const out = run(status)
    assert.match(out, /state=finished exit_code=37/)
    assert.match(out, /ALL_EXIT=37/)
    run(launch, 1)
    assert.equal(run(status), out)
    run(`test ! -e "${dir}/command.sh" && test "$(stat -c %a "${dir}")" = 700`)
    run(`rm "${dir}/exit"; echo 99999999 > "${dir}/pid"; seq 100000 > "${dir}/output.log"`)
    const unknown = run(status, 1)
    assert.match(unknown, /state=unknown/)
    assert.match(unknown, /99961\n99962/)
    assert.doesNotMatch(unknown, /99960\n/)
  } finally {
    run(`if [ -d "${dir}" ]; then touch "${dir}/go"; sleep 0.3; rm -f "${dir}"/{go,pid,exit,command.sh,output.log}; rmdir "${dir}"; fi`)
  }
})
