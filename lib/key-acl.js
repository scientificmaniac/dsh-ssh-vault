import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { chmod } from 'node:fs/promises'

/**
 * 收紧一个文件的权限，尽力而为：Windows 用 icacls，其余平台用 chmod 0600。
 * @param filePath - 目标文件。
 * @returns 是否成功收紧。
 */
export async function hardenFilePermissions(filePath) {
  try {
    if (process.platform !== 'win32') {
      await chmod(filePath, 0o600)
      return true
    }
    const who = `${process.env.USERDOMAIN ?? ''}\\${process.env.USERNAME ?? ''}`.replace(/^\\/, '')
    await new Promise((resolve, reject) => {
      execFile('icacls', [filePath, '/inheritance:r', '/grant:r', `${who}:(R)`], { windowsHide: true }, (error) => {
        if (error) reject(error)
        else resolve()
      })
    })
    return true
  } catch {
    return false
  }
}

/**
 * 恢复一个文件被 hardenFilePermissions 收紧过的权限：Windows 用 `icacls /reset`
 * 回到继承 ACL，其余平台 chmod 回 0600。收紧成用户只读的副本连写带删都会被
 * 拒绝（EPERM），覆盖写回或删除前必须先恢复。文件不存在或失败都安静地返回 false。
 * @param filePath - 目标文件。
 * @returns 是否成功恢复。
 */
export async function resetFilePermissions(filePath) {
  try {
    if (process.platform !== 'win32') {
      await chmod(filePath, 0o600)
      return true
    }
    await new Promise((resolve, reject) => {
      execFile('icacls', [filePath, '/reset'], { windowsHide: true }, (error) => {
        if (error) reject(error)
        else resolve()
      })
    })
    return true
  } catch {
    return false
  }
}

// Set the DACL at creation time. A subsequent icacls call can report success
// while leaving an inherited application SID that OpenSSH refuses to accept.
export async function createPrivateFile(filePath) {
  const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = [
    "$ErrorActionPreference='Stop'",
    '$acl=New-Object System.Security.AccessControl.FileSecurity',
    '$acl.SetAccessRuleProtection($true,$false)',
    '$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User',
    "$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'Modify','Allow'))",
    "$stream=[System.IO.FileStream]::new($env:DSH_KEY_TARGET,'CreateNew','Write','None',4096,'None',$acl)",
    '$stream.Dispose()',
  ].join(';')
  await promisify(execFile)(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, DSH_KEY_TARGET: filePath }, windowsHide: true, timeout: 15000,
  })
}
