<div align="center">

# dsh-ssh-vault

![DSH-SSH-Vault banner showing local and remote file panes, a remote workspace and system icons](assets/banner.png)

**English** | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)
[![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-4f7cff.svg)](https://github.com/deepseek-ai)
[![Version](https://img.shields.io/badge/version-2.13.0-informational.svg)](package.json)
[![Tests](https://img.shields.io/badge/tests-regression-brightgreen.svg)](test)

</div>

Manage SSH hosts and FTP, FTPS and SFTP sites in DeepSeek Harness on Windows. Use connection aliases to run commands, transfer files, sync directories and manage tunnels. Enter credentials in Settings.

## Recent updates

| Feature | Where to start |
| --- | --- |
| [Dual-pane file manager](#remote-files-and-workspaces) | Open **Remote files** from the sidebar or use the folder icon beside a saved connection. Transfer multiple files between the local and remote panes, then check progress or cancel in the queue. |
| [Remote workspaces](#add-a-remote-workspace) | Add a remote folder to the session's environment or create a separate workspace. SSH Vault tools can access the linked directory on the next turn. |
| [Host system icons](#settings-ui) | Test a connection to detect the operating system. Choose from 49 built-in icons in the editor. Hosts keep their last detected icon while offline. |
| [Unified connection editor](#settings-ui) | Edit SSH hosts and FTP, FTPS or SFTP sites in one form, with fields for the chosen protocol and authentication method. Expand **Fingerprints and keys** to manage host fingerprints and login keys. |
| [Terminal result cards](#model-facing-tools) | Cards show command output and failure status. The agent receives the full result, including diagnostic guidance from the plugin. |

Version 2.13.0 adds multi-line POSIX scripts, detached long-running jobs with recovery hints and `detach_status`, clearer host verification state with probe diagnostics for incomplete system information, and an explicit opt-in guard for large transfers. See the [changelog](CHANGELOG.md).

## Overview

**Windows only.** The vault data key is protected by Windows DPAPI and the `SSH_ASKPASS` helper is a Windows `.cmd` wrapper; the plugin declares `os: ["win32"]` and refuses to start anywhere else rather than storing the key as plaintext.

## Features

- **Model-facing tools** — `ssh_hosts`, `ssh_run`, `ssh_transfer`, `ssh_probe` / `ssh_tunnel`, so the agent operates remote hosts by alias; `ftp_sites` and `ftp` manage and operate FTP / FTPS / SFTP sites.
- **Settings UI** — add, edit and delete hosts in Settings → SSH Connections, and test reachability. A password entered there travels in an HTTP body, never through the session log.
- **`/hosts` command** — probe hosts and run commands from the conversation without going through the model.

Under the hood it drives the local OpenSSH client (`ssh` / `scp` / `sftp`) and the system `curl`. It does not implement the SSH or FTP protocols itself.

## DSH session modes and approvals

On Desktop 0.4.1-alpha.1, Agent Mode calls the plugin through the SDK inside `run_code`, for example `tools.ssh_run(...)`. The legacy native mode exposes eight tools directly. The default Chat tool list excludes SSH Vault.

- **Read Only** permits connection listings, fixed probes and workspace reads. Commands, uploads, downloads, configuration changes and tunnel changes are blocked. Downloads write local files.
- **Workspace Write** and custom presets request DSH approval for each such operation. **Full access** and **Auto review** use the host decision. Connection restrictions, vault locking and tool-specific confirmations still apply.
- An inherited local working directory alone grants a child no remote folder link. DSH job output and cancellation are scoped to the originating session. User actions in Settings, Task Center and `/hosts` retain their own controls.
- Locking a passphrase vault closes embedded terminals and remote editors. Save drafts first. Resume checkpointed transfers after unlocking and restart ordinary downloads. Stopping the local SSH client cannot guarantee that a remote process has exited.

## Remote files and workspaces

- Edit UTF-8 text up to 192 KiB and 8,000 lines. Preview changes before saving. A changed remote revision blocks the save and preserves the draft. A concurrent write can still race the final check and rename.
- Task Center restores history and marks interrupted commands without replaying them. Files over 32 MiB automatically use resumable chunks up to 64 GiB per file. Reselect the original file if prompted. Host staging in transfers is plaintext and verification needs extra space. Downloads also use browser private storage. Discard abandoned transfers.
- Open an embedded terminal on DSH hosts with PTY support. The workspace tree and ssh_workspace access remote files directly. The tool is scoped to linked session folders. Built-in DSH filesystem tools still use local staging.
- Use Connection security to limit agent access, files, commands and terminals or set a UTC key reminder. Existing permissions remain enabled by default. Shells retain remote account privileges. External processes already started are unaffected. Opt into audit logging to search by alias, keyword, dates and outcome in pages of 50.

After installing, restart DSH and open **Remote files** in the sidebar or under More. The folder icon beside a host or site in Settings → SSH Connections opens the same browser for that connection.

![DSH's dual-pane file manager with local demo files on the left, a test FTP directory on the right, and the transfer queue below](assets/screenshot-remote-files-en.png)

The screenshots show DSH Web running on Windows with demo files and connections.

- Choose local files or a folder on the left, or drag files into that pane. Choose a saved connection on the right. SSH hosts use SFTP. Sites use their saved FTP, FTPS or SFTP settings. Use the tree to browse parent and child folders, filter either pane by name, or enter an absolute remote path.
- Double-click a folder to enter it or a file to transfer it. Select multiple files for batch transfers. The queue supports cancellation and distinguishes browser transfer progress from remote I/O. Without a writable folder handle, downloads go to the browser. For recursive directory sync, use [rsync mode in `ssh_transfer`](#rsync-delta-transfers-and-one-way-directory-sync).
- Create directories, rename entries, or delete files and empty directories. Confirm before replacing a file. Uploads use a temporary file and rename. Server permissions apply and some servers refuse replacement. Interruptions may leave a `dsh-*.part` file. Links, special files, SFTP glob paths and unrecognized listings are unsupported.

### Add a remote workspace

![The Add remote workspace dialog connected to the demo site, browsing /project with Choose this folder available](assets/screenshot-add-remote-workspace-en.png)

- In a DSH client with workspace support, use **Environment → Add remote workspace** to append a folder or create a separate workspace. Appending keeps the current primary folder. With DSH's standard directory picker, you can also choose a folder in **Edit workspace → Add remote workspace** and apply it when you save.
- DSH requires a physical folder. Each link gets an independent staging directory under `workspaces` in the vault. Its name includes the alias and directory basename. Link metadata is stored in the encrypted local vault. Cancelling edits or removing folders leaves both staging and remote files intact.
- On the next turn the agent receives the linked paths for SSH Vault tools. With a single folder per alias it supplies the default `ssh_run` workdir (except cmd) and the base for relative `ftp` paths. Specify the workdir or absolute remote paths for multiple folders. Use absolute remote paths with `ssh_transfer`. Built-in local tools and terminals stay local. Staging files do not sync automatically. Links neither expand nor constrain account privileges.

## Install

From npm. The plugin is published as [`dsh-ssh-vault`](https://www.npmjs.com/package/dsh-ssh-vault); the bare name below resolves against the registry:

```bash
dsh plugin --profile desktop install dsh-ssh-vault
```

To pin a release or install offline, fetch the tarball with npm and hand the file to the same command:

```bash
npm pack dsh-ssh-vault        # writes dsh-ssh-vault-<version>.tgz into the current directory
dsh plugin --profile desktop install ./dsh-ssh-vault-<version>.tgz
```

From a local checkout. The argument is a path, so `.` works when you are already inside the plugin directory:

```bash
# inside the checkout
dsh plugin --profile desktop install .

# or point at it from elsewhere
dsh plugin --profile desktop install ../dsh-ssh-vault

# or install from a packed tarball
dsh plugin --profile desktop install ./dsh-ssh-vault-<version>.tgz
```

**`--profile` is required.** DSH isolates plugins per profile, and one machine can carry several (`desktop`, `cli`, …). Omitting it falls back to whichever profile is currently default, which is an easy way to install into the wrong place. Confirm the landing spot with:

```bash
dsh plugin --profile desktop list
```

**Restart DSH after installing.** Host-side tools and routes are loaded at startup.

**This package is Windows only.** `package.json` declares `os: ["win32"]`, so `dsh plugin ... install` refuses to install it on Linux or macOS; a checkout loaded on another platform refuses to start for the same reason (see [Known limitations](#platform-and-authentication)).

### Requirements

| Item | Requirement |
| --- | --- |
| Node | ≥ 20 |
| Machine | Windows 10 / 11 with the OpenSSH Client enabled (`ssh -V` prints a version) |
| Platform | **Windows only** (`win32`) — installation and loading are refused on Linux / macOS |

## Quick start

1. **Install, then restart DSH.**
2. Open **Settings → SSH Connections**, click "Add connection", fill in alias, address, port, account, and choose password, private key or SSH Agent authentication. For a user certificate, enter its path under the private key. With `localTerminal: true`, choose Manual login (OTP) to enter a challenge in a separate window.
   Each card carries a health dot that is checked automatically: grey = not checked, yellow = checking, green = reachable, red = unreachable.
3. Say something in the conversation, for example:

   ```
   run uptime on kali
   ```

   The model calls `ssh_run` and the result appears as a terminal card.

Do not paste passwords into the conversation. A password entered in Settings goes straight into the encrypted vault and never enters the model context.

## Usage

### Model-facing tools

| Tool | Purpose | Typical phrasing |
| --- | --- | --- |
| `ssh_hosts` | Manage the vault (list / show / add / update / remove / known / scan / trust / forget / audit) | "which hosts do I have", "change kali's note" |
| `ssh_run` | Run a command on a host, return stdout and stderr | "check disk usage on kali" |
| `ssh_transfer` | Transfer files to or from one or more hosts | "upload this config to hosts tagged lab and verify each copy" |
| `ssh_probe` | Probe hosts by alias, list or tag and save capability metadata for each | "check hosts tagged lab" |
| `ssh_tunnel` | Maintain local, reverse and dynamic forwards | "map kali's 8787 to local 18787" |
| `ftp_sites` | Manage FTP / FTPS / SFTP sites (list / show / add / update / remove) | "add an anonymous FTP site for ftp.example.com" |
| `ftp` | List, upload, download, delete, rename and chmod on a site | "upload dnf.log to that FTP's pub directory" |

Terminal cards show nonzero exit codes or termination signals alongside the title and keep command output in the body. The full tool result delivered to the agent retains the plugin's diagnostic guidance for failures.

### Verify the host and follow long jobs

Use `ssh_probe` to check the account, hostname and OS. `ssh_hosts` list and show include the last check and timestamp for this revision of the record in the running plugin. Check again after edits or a vault lock. A TCP connection can succeed even when the SSH banner times out. For VMs, compare the NIC MAC in VM Control with the local ARP cache and verify the host key independently. Review address changes for linked VMs in VM Control. You can disable agent access to retired entries in connection security settings. The plugin never changes an address based on similar aliases or a timeout.

`ssh_run` defaults to 120 seconds in the foreground. Use `run_in_background: true` with `job_output` for a host-managed job. On Linux, use `detach` to let the command continue after SSH disconnects. This requires `nohup`, `setsid` and `base64`. Pick an ID before starting so you can recover a lost launch response. These are two separate calls.

```json
{"host":"lab","workdir":"/srv/app","detach":true,"detach_id":"install-042","script":"pnpm install\nrc=$?\necho \"INSTALL_EXIT=$rc\"\nexit \"$rc\""}
```

```json
{"host":"lab","detach_status":"install-042"}
```

- `script` writes multiline text with LF endings to a private temporary file for the selected POSIX shell. Pass the body directly without a nested `sh -c` or a trailing `&`. Choose one of `command`, `script`, `command_array`, `wait_for` and `detach_status`.
- Query with the same host and privileges. `state=started` acknowledges launch, `running` indicates a live supervisor, and `finished` reports the actual `exit_code`. The query includes up to 40 log lines capped at 16 KiB. After a timeout or `unknown` state, check logs, processes and containers before retrying.
- Use 1–64 ASCII letters, digits, underscores or hyphens for the ID. Omitting it generates a UUID. While `/tmp/.dsh-ssh-<UID>-<ID>` exists, the same account cannot reuse the ID. Normal completion removes the script. Clean up the log, PID and exit file after reviewing them. If the system removes the directory, status and duplicate protection are lost.
- Prefer a direct, verified remote pull for large images. `ssh_transfer` checks the local upload size or the supplied download `expected_bytes`. At 256 MiB or more it asks for an explicit mode before copying. Prefer `run_in_background: true` with `verify: true` on one host. Set `run_in_background: false` or a positive `timeoutMs` for foreground transfers. Use `resume: true` only for a partial copy of the same file. Disable `normalize_eol` for large uploads to avoid buffering the entire file. The size check excludes directories and rsync.

### Command execution

- **Explicit shell wrapping.** POSIX targets run through `bash --norc -c 'eval "$(cat)"'`: the script is fed over stdin and evaluated inside the target shell, so it is still parsed exactly once by bash (not by the remote login shell), yet the command text never appears in argv — a `pkill -f` pattern cannot match the shell that runs it, and there is no temp file to leak. `login_shell: true` switches to `bash -l -c`. The returned `remoteShell` states what was actually used.
  `--norc` is not cosmetic: RHEL/CentOS builds of bash carry the `SSH_SOURCE_BASHRC` patch, so a **non-interactive** bash inside an SSH session still sources `~/.bashrc`; one failing `source` line there puts noise on the stderr of every command and derails failure diagnosis.
- **Command arrays.** `command_array: ["find", ".", "-name", "*.log"]` quotes each element, so the remote shell performs no word splitting, globbing or variable expansion — the double-shell quoting trap disappears.
- **Working directory.** `workdir: "/srv/app"` runs the command in that directory: a `cd` (POSIX) or `Set-Location` (PowerShell) is prepended to the same script, and with `sudo` it happens **inside** the elevated context, so root-only directories work. A failed `cd` aborts the command instead of silently running in the login directory. cmd targets reject `workdir` with an explanation: Windows sshd wraps the whole command in another `cmd.exe /c "..."`, which tears the quotes out of a quoted `cd` — write `cd /D <dir> && <command>` into the command yourself there.
- **Three sudo forms.** `sudo: true` picks one automatically; `sudo: "wrap"` prepends `sudo -n` to the fixed `eval "$(cat)"` invocation, so the script is evaluated as root while the command text still never enters argv; `sudo: "script"` writes a temporary script and runs it as root, so heredocs, pipelines, background jobs and multi-line flows never deform at the privilege boundary — the script is deleted right after, and the password reaches `sudo -S` through a base64 pipe, invisible to either command line and to the remote `ps`; `sudo: "prime"` only pre-warms the cache while the command keeps writing its own sudo. The password always comes from the vault. Once elevated, do **not** write sudo inside the command again.
- **Error classification.** A failure carries one category label (connection / auth / sudo / remote command / truncated output); sudo failures are further split into "needs a password / not in sudoers / no sudo" with the exact fix.
- **A command that kills its own session is diagnosed, and the common case is fixed.** The command text no longer travels in argv, so `pkill -f` / `pgrep -f` / `ps aux | grep <word>` patterns cannot match the shell carrying the command. A real session kill (killing sshd, restarting sshd or the network) still surfaces as `[exit code: -1]` with the raw `0xFFFFFFFF` value named and a connection-layer classification.
- **Incomplete output is labelled.** When a call times out or is cancelled, the result starts with a localised `⚠ 输出不完整 / INCOMPLETE OUTPUT` notice: the output is partial and the remote command may still be running. The result is also classified as an execution timeout instead of being reported as a normal failure.
- **Large output on disk.** Past the cap, the response keeps the **beginning and the end**, prints how many characters were omitted in the middle, and writes the full stream under `outputs/` in the vault directory with the absolute path attached.

`ssh_transfer` adds four things to scp: `sudo: true` moves root-only files (remote temporary staging plus cleanup); `normalize_eol: true` converts CRLF to LF before uploading, so a script written on Windows does not fail with `$'\r': command not found` (binaries are detected and skipped); `mode` / `owner` / `preserve_mode` set remote permissions and ownership; and recursive copies are **content-based by default** — `flatten` (default `true`) puts the source directory's contents into the target directory, merging when it already exists, so `src/` → `/root/app` lands in `/root/app/*` rather than `/root/app/src/*` and no `cp -f src/* . && rm -rf src` cleanup is needed. Pass `flatten: false` for raw scp nesting.

### New features

- Select one of `host`, `hosts` or `tag` in `ssh_run`, `ssh_transfer` and `ssh_probe`. Foreground batches support 64 hosts with `concurrency` from 1 to 8 (default 4). Set `jump` to a saved alias for up to eight hops. Settings supports search and a preview of literal OpenSSH Host entries.
- Start `ssh_tunnel` with `forwards: ["8080:127.0.0.1:80", "D:1080", "R:8030:127.0.0.1:3000"]` for local, SOCKS and reverse forwarding. Tunnels started with `persist: true` restore automatically after plugin reload or unlock; stop removes the definition. Other tunnels do not survive reload. Check [GatewayPorts](https://man.openbsd.org/sshd_config.5#GatewayPorts) for reverse listener exposure. A persistent tunnel keeps the same ID when created, paused, resumed, reloaded or stopped. Restoring its backup into another vault assigns a new ID, so call `list` first. The paused ID can then be used directly for both `resume` and `stop`.
- `ssh_transfer` supports batch upload and download with an independent result per host. Batch uploads share one source. Give each download its own destination, e.g. `{"tag":"lab","direction":"download","remote":"/tmp/app.log","local":"logs/{host}/app.log","verify":true}`. Conflicting names fail before the batch starts. One-way batches run in the foreground. Two-way sync also supports background jobs.
- Single-file `resume: true` reads and checks the existing prefix before writing, then verifies the whole file by SHA-256 by default. A damaged prefix, or a download destination larger than its source, is rejected before any data is copied. Use exact paths without sudo and keep remote verification available. Downloads show average speed, plus percentage and ETA when total size is known. Uploads report source size by default. `expected_bytes` is only a total-size estimate for progress, not integrity verification; verified SSH download resumes obtain the total automatically. Use `expected_sha256` for individual `ftp` downloads.
- For single-file `ssh_transfer` uploads, set `upload_progress: true` and specify the exact destination filename. Live previews start sampling after about 250 ms using at most one extra SSH session per attempt. The first 12 samples run about 250 ms apart, then about once a second, up to 3600 samples. POSIX requires `stat` and Windows requires PowerShell. Fast transfers may finish before the first sample. The final result retains a copy summary. Preallocation, caching and existing files can distort estimates. A completed copy can still fail verification or installation. The three authentication modes below disable sampling on both targets and jump hosts.
- Settings can generate keys, deploy a public key to a POSIX host after confirmation and verify login. The original authentication remains active. Keys newly generated and registered in this version stay bound to the vault and account, remain deployable after restart, and can be rotated or revoked after confirmation (see “Managing login keys on POSIX hosts” below). Earlier unregistered keys remain usable by path. `localTerminal: true` enables a separate Windows terminal. Close it manually even after vault lock.
- **Operation audit** can be enabled or disabled in Settings. Query the latest 50 events matching an exact alias and export those results as JSONL. Records contain metadata such as tool, alias, operator, action, duration and result — not command output, passwords or key material. Coverage includes commands, probes, transfers, site operations, tunnel start/reload/resume/stop, and settings actions such as key management, backup/restore and password changes. The `audit` option sets the initial default; Settings saves your choice in `audit/settings.json`. Disabling records no new events and keeps existing log files, but Settings and `ssh_hosts` queries return no history until you re-enable it. New vaults support `keyProtection: "passphrase"` and positive `idleLockMs`.
- **Export SSH config** asks for confirmation and writes OpenSSH `Host` entries with plaintext addresses, users, ports, jumps and connection options. It omits passwords, key paths, certificates, fingerprints and arbitrary extra options. It is not a complete ready-to-use client configuration: configure authentication and trust separately and export the hosts referenced as jump aliases.
- With key authentication, set `certificatePath` to a matching OpenSSH user certificate for SSH or SFTP, e.g. `C:\keys\id_ed25519-cert.pub`. Clear the field to remove the explicit certificate. OpenSSH selects the credential and can also offer the key alone.
- With `localTerminal: true`, choose **Manual login (OTP)** to enter passwords, key passphrases and verification codes in the target's OpenSSH window. Manual login skips the saved target secret. Jump hosts, background jobs, probes and model tools still use their original authentication.

### rsync delta transfers and one-way directory sync

Choose `method: "rsync"` in `ssh_transfer`. Install rsync locally (Cygwin or MSYS2) and on the POSIX SSH server. Omit `rsyncExecutable` to use `rsync` from PATH, or set it to a trusted absolute `rsync.exe` path. Set `rsyncPathStyle` to `cygwin` (default) or `msys`.

The 2.9.0 real-target retest drove CentOS 7.9 with stock rsync 3.1.2 and a Windows 10 target from a local Windows 10 host using MSYS2 rsync 3.5.2. Its 40 dedicated checks covered automatic fallback after stock rsync rejected `--mkpath`, all three explicit compatibility settings, mirror preview and confirmation, real background success/exit/cancellation, and automatic merging or ambiguity refusal with repeated anchors. The earlier 2.8.0 comprehensive suite (75 checks), Windows baseline (71 checks) and two-host matrix (20 checks) also passed again. Native Windows targets still do not support rsync synchronization.

| Plugin configuration | Parent directory creation |
| --- | --- |
| Omit `rsyncMkpath` | Try `--mkpath` first. Retry once in compatibility mode only for an explicit unsupported-option error without mixed failure signals such as non-empty stdout, truncated output, timeout or abort. Mirror preview may fall back automatically; the confirmed pass follows the mode reviewed in that preview. Interactive authentication does not switch automatically. |
| `rsyncMkpath: false` | Use compatibility mode directly. Uploads run `mkdir -p` in the remote POSIX shell. Downloads create local parents. Previews create nothing. If an older version cannot preview missing parents, prepare them first. |
| `rsyncMkpath: true` | Require `--mkpath` and fail if unsupported. |

When `sshExecutable` is omitted and `rsyncExecutable` is an absolute path, the plugin automatically uses `ssh.exe` from the same directory; if that file is absent, the transfer fails with an explicit error. When using rsync from PATH or a build without a sibling `ssh.exe`, set `sshExecutable` to a compatible absolute executable. To explicitly use Windows system OpenSSH, set `sshExecutable: "ssh"`. Missing dependencies fail without an SCP fallback.

```json
{"host":"lab","method":"rsync","direction":"upload","local":"./dist","remote":"/srv/app","recursive":true,"dry_run":true,"exclude":[".git/","*.log"]}
```

Review the preview, then set `dry_run: false`. Recursive sync merges directory contents and keeps extra destination entries by default. Use `direction: "download"` for the reverse direction. Omit `recursive` for exact filenames. Use absolute remote paths.

- Size and modification time select changes by default. Changed files use block deltas. `checksum: true` compares contents. Choose `conflict` from `source` (default), `skip_newer` and `skip_existing`. `resume: true` retains `.dsh-rsync-partial/` for reuse. Bandwidth limits, retries and single-host background jobs are supported.
- For mirror deletion, preview with `delete_extra: true` and `dry_run: true`. After explicit user approval, repeat with `dry_run: false` and the returned `confirm_delete`. The single-use code expires after five minutes. The plan is rechecked before applying. Use one foreground host without retries. Avoid concurrent changes. Deletion has no automatic rollback.
- One-way transfers copy regular files and directories and skip symlinks. Omit sudo, verify, EOL conversion, permission options and upload_progress. The root `.dsh-sync-backups/` directory is reserved for two-way sync and excluded from one-way mirrors.

### Bidirectional directories and file conflicts

Start with a read-only `ssh_transfer` preview. Both directories must exist.

```json
{"host":"lab","method":"rsync","direction":"bidirectional","recursive":true,"local":"./work","remote":"/srv/work","dry_run":true,"exclude":[".git/","node_modules/","*.log"]}
```

The first sync combines files unique to either side. Later syncs compare SHA-256 content against the last verified common baseline. A one-sided edit travels to the other side. Equal content is skipped regardless of timestamps.

| Plan entry | How to proceed |
| --- | --- |
| `upload` or `download` | Review the direction and relative path. Empty directories are merged. Directory deletions do not propagate. |
| `different initial files` or `both edited` | The default `conflict: "manual"` requires `local`, `remote` or `skip` per file. Set `conflict` to `prefer_local`, `prefer_remote` or `skip` for a general policy. |
| `deleted` or `deleted vs edited` | Choose the surviving side to restore the missing copy. Choose `archive` to move the survivor to backup and leave the file absent from both working trees. Use `skip` to defer. |
| File vs directory, Windows name collision or link | Resolve the naming issue or exclude the entry before syncing. |

For example, if both sides edited `docs/plan.md` and the local side deleted `old.txt`, add the following field to the original preview to keep the local document and archive the remaining remote file. Use exact paths from the plan.

```json
{"resolutions":[{"path":"docs/plan.md","keep":"local"},{"path":"old.txt","keep":"archive"}]}
```

Preview again. Once all conflicts have a choice, review the plan and obtain approval. Repeat with `dry_run: false` and the returned `confirm_sync` code within five minutes. Keep all other options unchanged. Each code works once. Confirm the first baseline even when both trees match. Changes after preview invalidate the plan. Skipped conflicts keep their previous common digest.

#### Multiple hosts and background jobs

This example previews two independent pairs in the background using existing `work/lab-a` and `work/lab-b` directories. You can replace `hosts` with `"tag":"lab"`. Each host uses its own history and directory. Files do not propagate between hosts. Use `{host}` as a complete directory component.

```json
{"hosts":["lab-a","lab-b"],"method":"rsync","direction":"bidirectional","recursive":true,"local":"./work/{host}","remote":"/srv/work","exclude":[".git/","node_modules/",".env"],"conflict":"merge_text","concurrency":2,"dry_run":true,"run_in_background":true}
```

1. Read progress and plans with `job_output`. Cancel with `job_kill`. A queued job on the same host never starts after cancellation; a running job aborts and releases the queue so later jobs can proceed. Cancellation is not a rollback of bytes already written. Single-host preview and apply can also run in the background. Jobs depend on the current host process. Preview again after a restart.
2. Resolve conflicts per host and path, e.g. `"resolutions":[{"host":"lab-a","path":"config.ini","keep":"remote"}]`. Preview again. A single batch code is issued only after all hosts succeed without unresolved conflicts.
3. After approval set `dry_run` to `false` and provide `confirm_sync`. The plugin rechecks all hosts before writing, then verifies each pair again before applying. Changes to membership, plan options or content require another preview. Failure or cancellation during execution does not undo completed pairs.

#### Three-way text merge

Choose `conflict: "merge_text"` from the first sync to save eligible common text in the encrypted local vault. The plugin compares each side's edits against that version. Non-overlapping line changes with an unambiguous alignment appear as `merge` in the preview and reach both sides after approval. Review the resulting application logic separately.

Missing ancestors, overlapping changes, deletions, binary files and files beyond the limits remain manual conflicts. No conflict markers are written. Explicit file choices take precedence. Existing digest-only history cannot reconstruct earlier text. Complete a sync with text merge enabled to establish a common version.

Ambiguous edits involving repeated lines require manual choices. Multiple equally optimal alignments are never merged automatically; only edits with a unique alignment are eligible. Limits are 64 KiB and 2,000 lines per UTF-8 file, 1 MiB of text per pair, 64 merge attempts per pass and 16 MiB of total sync history. The last 8 MiB is reserved for digest records. Exclude files whose contents should not be retained. Syncs without `merge_text` store only digests.

**Recovery and limits**

- Prior versions are retained on the receiver under `.dsh-sync-backups/<run>/replaced/`. Text merges preserve originals on both sides. Archived files go under `archived/`. Keep these folders private, especially under web roots. Avoid concurrent edits. Interrupted operations can leave partial changes. Inspect backups and preview again. Each baseline advances only after verification.
- The encrypted local vault stores baselines by host, roots and exclusions. Changing exclusions selects a different baseline. Vault exports omit baselines. Two-way excludes match basenames with `*` wildcards. A trailing slash also matches files with the same name.
- Use rsync on both ends and POSIX `sh`, `find` and `sha256sum` or `shasum` on the server. Use a canonical absolute remote path. Each tree is limited to 10,000 entries, with separate inventory and preview size limits. Scans, transfers and verification use separate SSH connections. Even background jobs may require repeated authentication, hardware key interaction or a valid ticket. Omit `delete_extra`, `resume` and retries. Increase `timeoutMs` for larger trees.

### Additional SSH host authentication modes

Verify and trust the host fingerprint independently before selecting these modes in host settings. They enforce strict checking, ignore external SSH config and skip automatic list probes. Commands, retries, digest checks, persistent tunnel restoration and reconnects can still trigger authentication.

- **Keyboard-interactive / OTP** requires a direct connection. Use manual terminal login or bind a trusted local OpenSSH Askpass executable to the exact alias, host, port and user in plugin configuration as shown below. The helper must validate the origin and prompt, can read `DSH_SSH_ALIAS` and returns its answer on stdout. Keep codes out of tool arguments and logs. The plugin does not generate codes or approve push requests.
- **FIDO2 / SSH Agent** allows only OpenSSH SK Ed25519 and SK ECDSA keys. Configure the key and agent first. Touch may be required. Enrollment and PIN collection are external.
- **GSSAPI / Kerberos** uses an existing ticket with credential delegation disabled. Both OpenSSH and the server must support this method.

The 2.7.0 login checks used an isolated PAM endpoint and a test Askpass helper. Physical OTP and FIDO2 devices and enterprise Kerberos tickets still need validation in their respective environments. Supply your own trusted helper for the example below.

```yaml
config:
  keyboardInteractive:
    lab:
      host: lab.example.org
      port: 22
      username: alice
      executable: 'C:\Tools\askpass.exe'
```

### Moving a vault and changing the master password

1. In **Encrypted backup and restore**, enter a separate backup password of at least 12 characters. Default v1 backups include configuration records and saved passwords. Select **Full backup** and confirm to add vault `keys/` files, the vault `known_hosts` and persistent tunnel definitions in v2. The limits are 512 key files and 8 MiB of files in total. Links are rejected. Move external files, custom trust files and external credentials separately.
2. Restore only trusted backups into an empty vault. Alias, key filename or trust file conflicts stop the import. Managed file paths are remapped. The host list can trigger connectivity tests. Imported tunnels stay paused. Use `ssh_tunnel` action `list` and then `action: "resume"` with the listed `id` to reactivate a persistent tunnel, or `stop` to remove it. A persistent ID stays the same across resume, reload and stop.
3. Unlock a passphrase vault and enter the current password and the new password twice. Changing the password wraps the existing data key and replaces `key.json`. Other instances must unlock again on their next vault access. Upgrade every instance first because older versions cannot read this new key format. Update `masterPassword` if configured. Keep previous key files and backups protected.

### Managing login keys on POSIX hosts

Open **Edit** on a host and expand **Fingerprints and keys** to select or generate a key. Starting with this version, generated keys remain associated with the account after restart and in full backups. Changing the host address, port, user or jump removes this association. Earlier keys can still be used by path.

For rotation, select the new key, enter its passphrase and select the old fingerprint. The plugin deploys and verifies the new key before removing the exact old entry over the new connection. It updates active key credentials first and preserves password logins. If verification fails, the old key remains authorized and the new public key may already be installed. Standalone revocation requires working password authentication. Only unique, unmodified plugin entries can be removed. Local private keys are retained.

If cleanup is interrupted after the switch, reopen the host's edit form, expand **Fingerprints and keys**, enter the new passphrase and select **Verify again and finish cleanup**. The plugin logs in again and checks both entries. An absent old key is accepted on retry only if the replacement entry is unique and intact. After an interrupted switch in an earlier version, select the same pair again. **Dismiss reminder** only clears local state. Check remote access first. Dismissing does not roll back credentials or revoke keys.

Key management supports POSIX targets and only vault keys generated and registered in this version. The 2026-12-26 release checks used an isolated vault and exercised deployment, rotation, interrupted cleanup, retry and revocation against a real CentOS test server's `authorized_keys`; the original file was restored and checked afterwards. Keep an independent working backup login before the first rotation or revocation. **Dismiss reminder** does not revoke keys, and revocation removes server authorization without erasing the local private key.

**Where to see the result:** calls to `ssh_run`, `ssh_probe`, `ssh_transfer`, `ssh_tunnel` and `ftp` render as a **terminal card** — a header with "host · command" and a state dot, above a scrollable monospace output area. The dot is blue while running, grey on success, red on failure (including a non-zero exit code).

### FTP / FTPS / SFTP sites

Sites live in the same encrypted vault as the SSH hosts but in a **separate table** (`vault.sites`), so the alias namespaces do not interfere: one machine's SFTP endpoint and its SSH record can share a name. Credentials (password, key passphrase, `credentialRef`) are encrypted exactly like host records, and the address and account are masked in tool output unless `reveal` is true.

```text
ftp_sites action=add    alias=web host=ftp.example.com protocol=ftps ftps_mode=explicit username=deploy password=…
ftp_sites action=add    alias=share host=192.0.2.20 protocol=ftp username=anonymous
ftp_sites action=add    alias=nas  host=192.0.2.30 protocol=sftp username=root privateKeyPath=C:\keys\id_rsa rootPath=/volume1/web
```

| Protocol | Transport | Default port | Notes |
| --- | --- | --- | --- |
| `ftp` | system `curl` | 21 | Cleartext; neither the password nor the contents are encrypted, and saving such a site says so |
| `ftps` + `explicit` | system `curl` | 21 | Connects in cleartext on 21 and upgrades with `AUTH TLS`; the common case |
| `ftps` + `implicit` | system `curl` | 990 | TLS from the first byte |
| `sftp` | OpenSSH `sftp` | 22 | Reuses the vault `known_hosts` and the askpass helper; key authentication works |

`ftp` groups its actions into three kinds:

- **Inspect**: `list` (directory contents), `stat` (size and timestamp — `SIZE`/`MDTM` over FTP, nothing downloaded).
- **Move**: `upload` / `download`. Besides a single `local` + `path`, a `files` array transfers up to 64 items in one call, each succeeding or failing on its own and reported line by line. Relative local paths resolve against the session working directory; relative remote paths resolve against the site's `rootPath`.
- **Change**: `delete` / `mkdir` / `rmdir` / `rename` (`path` → `to`) / `chmod` (only some FTP servers implement `SITE CHMOD`).

Design choices worth knowing:

- **The password never enters argv.** Every FTP and FTPS call is `curl -K -`: the account, password, URL, local path and `--quote` commands all arrive on stdin as a config file, so the command line holds nothing but `-K -`. That is materially different from `curl --user user:pass`, which leaves the password in the process table for any other local user to read. The SFTP side keeps the SSH askpass scheme, and its batch script contains no credentials at all.
- **Flag-style options occupy their own line in a curl config file.** Writing `silent = true` yields `had unsupported trailing garbage` and the whole config fails to parse; `silent`, `show-error`, `noproxy`, `ssl-reqd`, `insecure`, `ftp-create-dirs`, `head` and `list-only` must each stand alone.
- **A directory listing URL ends with `/`.** Without it curl first treats the target as a file and tries `SIZE`, so the error has nothing to do with the real cause. `stat` is the opposite case: it must **not** carry the slash, or curl tries to `CWD` into a file.
- **`recursive` only applies to `sftp` sites.** The FTP protocol has no recursive transfer, so other protocols refuse up front with an explanation instead of appearing to copy a directory while transferring nothing.
- **In a batch upload, `to` is the target directory** and each file keeps its local basename; a batch download creates each local parent directory first.
- `create_dirs` supports FTP, FTPS and SFTP uploads.
- **Failure classification points at the repair.** TLS handshake, rejected login, missing path, blocked passive port range and insufficient permission each have their own message. curl's numeric codes (`60` certificate verification, `67` login, `78` remote file missing, `9` cannot enter directory) are matched before any text, because Schannel's wording follows the system language and a text-only match would miss them.

The management actions of `ftp` (`list` / `stat` / `delete` / `mkdir` / `rmdir` / `rename` / `chmod`) share one execution path with the transfers: resolve the site, resolve the password (`credentialRef` first), dispatch by protocol, classify the failure. **The SFTP batch arrives on stdin** (`-b -`), so no temporary script is left on disk; a trailing `bye` is always appended, because otherwise `sftp` exits at EOF with status 0 and any failure would be swallowed.

Housekeeping in `ftp_sites`: for `ftps` with a self-signed certificate, point `caCert` at the PEM or set `insecure: true` explicitly (which warns about the risk again); `rootPath` keeps "the `/pub` the user means" inside the server's chroot; `credentialRef` can pull the password from the DSH credential store so it never reaches the session log.

### Settings UI

![SSH Connections settings with host search and filters, system icons and statuses, and the FTP sites section](assets/screenshot-settings-en.png)

Settings → SSH Connections has its own terminal navigation icon and keeps direct GitHub and npm project links in its footer. The page provides:

- **Host overview and lookup**: the header shows the total host count and how many are currently reachable. Refresh manually, search by text, or filter by status, authentication method or tag. Multi-select enables batch testing for hosts in the current list that are eligible for automatic health checks; hosts reserved for manual verification (OTP) are not selected.
- **System icons**. The host list includes 49 [local SVG icons](assets/os-icons.md). The first successful health check saves the detected system in the encrypted host record. Hover over its icon for the name and version. Automatic checks reuse the result. Test a host, run a batch test, refresh the list or run `ssh_probe` to update it. An offline host keeps its last icon. Hosts that require manual authentication still need a manual test.
- **Detection**. For Linux, the plugin reads the first available file among `/etc/os-release`, `/usr/lib/os-release` and the legacy `/etc/redhat-release`. It checks `ID` first, then each `ID_LIKE` token in order. The tooltip prefers `PRETTY_NAME`. Other platforms use `uname -s`. For Windows set the remote shell to `cmd` or `powershell` to get version information from `ver` or CIM. Detection needs no root privileges and never infers the system from an alias, address, username or tag. Unknown systems use the terminal icon.
- **Manual selection**. Choose an icon in Edit → Advanced settings → System icon and preview it in the editor header. This helps when a NAS or hypervisor reports its base distribution. The selection takes priority until you switch back to automatic detection. It leaves the shell and login settings unchanged. The status dot shows reachability separately and displays details on hover.
- **Add and edit connections** in a dedicated form. Choose Add connection or select Edit from a host’s More actions menu. Enter the connection and sign-in details, then expand Fingerprints and keys (for saved hosts), Advanced settings or Notes and tags as needed. The stored password stays in place unless you choose Change password. Renaming a host moves its credentials with it. Saving or cancelling returns to the same search and filters. Esc cancels the edit and asks before discarding changes.
- **Host actions** include a visible test button on each row. The More actions menu also provides the interactive terminal, manual verification (OTP) and deletion. Fingerprints and keys open from the host edit form. Deletion requires confirmation.
- **FTP sites** appear below the last SSH host. Add, edit, test or remove FTP, FTPS and SFTP sites here. Adding or editing a site opens the same dedicated form as hosts, with the connection list hidden while you edit. Host search and filters leave this list unchanged. Saving still warns about cleartext FTP or disabled certificate verification.
- **Management panels** open from the gear button. System information shows the plugin version, vault protection mode and directory. You can open the directory and recheck VM compatibility here. Vault management places Import and Export side by side for SSH config. Expand the backup, audit or error log row as needed.
- **Authentication and keys**: password, private key and SSH Agent are supported. Keys can be generated or uploaded whole and are written into the vault with permissions tightened, with public-key deployment, rotation and revocation available on supported POSIX hosts.
- **Locked and narrow layouts**: locking keeps the unlock controls and project links but hides hosts, sites and the vault directory. Toolbars, cards and forms reflow in a narrow sidebar.

![The new SSH connection editor with SSH Agent authentication and the Ubuntu icon selected under Advanced settings](assets/screenshot-connection-editor-en.png)

The shared edit form shows the fields for the selected protocol.

| Selection | Fields that appear |
| --- | --- |
| Protocol `ftp` | alias, address, port, account, password, remote root, note, tags |
| Protocol `ftps` (explicit TLS, or implicit TLS on port 990) | the above plus CA certificate path and skip certificate verification under Advanced settings |
| Protocol `sftp` | the above plus sign-in method: password, private key (optionally uploaded whole) or SSH Agent |

Leave the port blank and the protocol default applies (ftp 21, explicit FTPS 21, implicit FTPS 990, sftp 22). Switching protocol updates a default port to the new protocol's default while keeping a custom port — otherwise a site moved from `ftp:21` to implicit FTPS would stay on 21, where the handshake must fail while the error only says "TLS failed".

**Site cards are not health-checked automatically.** Host cards each probe once as they appear; a site is contacted **only when you press "Test connection"**. Every check performs a real handshake (with TLS for FTPS), so auto-checking a list of sites is both slow and leaves a trail of login records on the server. The site dot therefore reflects only what was tested during this session, and stays neutral grey when nothing has been tested instead of pretending the site is reachable.

**"Test connection" means "the directory can be listed".** A bare handshake would miss the most common field failures — a misconfigured chroot, a wrong `rootPath`, a blocked passive port range — while a listing also proves the data channel actually works.

When editing, the form first fetches the real address and root through `revealSite` (the list only holds masked values), so saving cannot write `192.168.*.*` back into the vault. Credentials, `rootPath` and similar fields follow "blank means keep the current value"; only an explicit clear removes them, because no save that skips the full form should quietly change what a relative path means.

### Language

Everything the plugin shows follows the language chosen in **Settings → General → Language**; there is no separate switch here.

- The settings page and the in-conversation SSH cards get their copy from the host's locale service, so they change the moment the language does.
- `/hosts` output, transport diagnostics, Settings-API errors, vault errors and background-job status are generated on the Host; they read the same persisted preference (`locale.preference`) and follow later changes, falling back to the request's `Accept-Language` only when nothing was ever chosen.
- **Model-facing definitions stay English**: tool names, descriptions and parameter schemas belong to the model interface, not to the UI.

### The `/hosts` command

Start a line with `/` in the composer and the command runs **without going through the model**.

```
/hosts                    list every host, grouped into online / offline
/hosts kali               probe one
/hosts kali,win10         probe several (either comma form works)
/hosts kali; apt update   run a command on kali
/hosts kali,win10; uptime run on every reachable host
```

- Separators accept both ASCII and full-width forms: `,` and `，`, `;` and `；`
- If the text after the semicolon reads as natural language (e.g. "check the disk"), the command **does not run it** and tells you to send that sentence to the conversation instead — command output never reaches the model, so such requests cannot go through the command
- Output renders as **two cards**: reachability and command execution, each with its own state dot
- **Picking `/hosts` from the `/` menu only claims it**: the composer shows the command token with its hint. Press Enter again to run it bare (list hosts), or type `alias; shell command` as its arguments. To go back to a normal prompt instead, delete the command token — until then, whatever you type is the command's argument
- **Before the first message the result appears above the composer.** DSH treats a transcript containing only command rows as an inactive view, so a bare `/hosts` in a brand-new conversation used to look like "nothing happened" until you sent a message. The plugin now mirrors the `/hosts` cards (running state included) in the composer dock while the session is still blank; once the first message exists the transcript takes over, so nothing is duplicated
- A bare call probes only when the health cache is cold, in parallel and with a 4s budget, so it answers within seconds even when several hosts are unreachable

## Architecture

### Two halves

This is a **Host + Client** plugin; the two halves load through different mechanisms:

| Half | Entry | Loading |
| --- | --- | --- |
| **Host** | `index.js` | Cordis plugin, inserted into the Loader through `cordis.patch.yml` |
| **Client** | `client.js` | Browser module, declared via `dsh.client` in `package.json` and injected into the page by the host |

The Host half carries every sensitive operation: vault encryption, driving the local `ssh` client, web routes, and the registration of commands and tools.
The Client half only renders and collects form input; it never executes a command.

### Data flow

```mermaid
flowchart TB
    subgraph entry [Entry points]
        chat[Conversation / model tool call]
        settings[Settings form]
        cmd["/hosts command"]
    end

    subgraph host [Host half — index.js]
        resolve[Resolve alias → read credentials → build ssh args]
        vault[(Vault<br/>AES-256-GCM ciphertext)]
        api["Web routes /ssh-vault/*"]
        exec[Spawn local ssh / scp]
    end

    subgraph client [Client half — client.js]
        toolcard[Tool terminal card]
        cmdcard["/hosts double card"]
        form[Connection form]
    end

    proxy[Remote host]

    chat --> resolve
    cmd --> resolve
    settings -->|POST JSON| api
    form -->|same-origin, document-relative| api
    api --> vault
    resolve --> vault
    resolve --> exec
    exec -->|stdout / stderr| toolcard
    exec -->|stdout / stderr| cmdcard
    exec <--> proxy
```

Three invariants hold across that chain:

1. **A password never reaches a command line** — local ssh receives it through `SSH_ASKPASS`; remote sudo is primed over stdin
2. **Host and site records are encrypted** in `vault.json` using AES-256-GCM. Key files, fingerprints, command outputs and logs are stored separately.
3. **Host trust defaults to the vault directory** and can be changed with `knownHostsFile`.

## Configuration

The plugin needs **no configuration**: `config: {}` in `cordis.patch.yml` can stay an empty object, and the Loader entry `id` is fixed as `ssh-vault`.

Behaviour is shaped by the following:

| Item | Notes |
| --- | --- |
| Vault directory | Defaults to `$DSH_HOME/ssh-vault`; `DSH_HOME` is decided by DSH |
| Key protection | `dpapi` (Windows DPAPI, the default) or `passphrase` (scrypt-derived key, wrapped data key after a password change). `file` stores the key as plaintext and is an explicit opt-in only |
| Timeouts | `ssh_run` defaults to 120s, adjustable, capped at 30 minutes; commands inside `/hosts` are fixed at 120s |
| Health checks | Settings page and `/hosts` probe with a 15s timeout; the background sweep refreshes every 5 minutes |
| Error log | **Off by default.** Turn it on under the gear button → Vault management → Error log (or `logging: true`) and tool and settings failures are written to `<vault>/logs/diagnostics.log`: with source and stack, rotated to `.1` past 512 KiB, and anything shaped like `password=…` replaced by `***`. The switch itself lives in `diagnostics.json` next to it, so it survives a restart. Use `logging: { enabled, dir, maxBytes }` to change the location or size |
| VM integration | Enabled by default via Cordis. Set `vmControl: false` to disable. |

## API and extension points

Host-side services are reached through `ctx.inject` as optional dependencies; a missing service does not fail the plugin, it just disables that capability.

### Model tools (`ctx.tools.register`)

| Tool | Key parameters |
| --- | --- |
| `ssh_hosts` | `action` required (list / show / add / update / remove / known / scan / trust / forget / audit); `reveal` controls whether address and account are masked |
| `ssh_run` | `host` / `hosts` / `tag` + `command` / `script` / `command_array` / `wait_for` / `detach_status`, `detach`, `detach_id`, `concurrency`, `sudo`, `timeoutMs`, `run_in_background` |
| `ssh_transfer` | `host` / `hosts` / `tag`, `direction`, `local`, `remote`, `concurrency`, `recursive`, `flatten`, `verify`, `resume`, `limit_kbps`, `retries`, `expected_bytes`, `method`, `dry_run`, `conflict`, `resolutions`, `confirm_sync` |
| `ssh_probe` | `host` / `hosts` / `tag`, `concurrency`, `timeoutMs`, `bindAddress`, `shell` |
| `ssh_tunnel` | `action` (start / list / resume / stop), `host`, `forwards`, `persist`, `id` |
| `ftp_sites` / `ftp` | FTP / FTPS / SFTP |

Foreground cards poll the latest 16,384 characters. The model receives the completed result.

### Client slots (`ctx.slots.register`)

| Slot | Key | Effect |
| --- | --- | --- |
| `settings.section` | `id: ssh-vault`, `order: 20`, `label` | The "SSH Connections" page in the settings panel |
| `settings.section.icon` | `id: ssh-vault` | Inline-SVG navigation icon for that settings page |
| `sidebar.panellist` / `main` | `ssh-vault.files` | Sidebar entry and dual-pane file manager |
| `conversation.session.panel.environment.row` | `id: ssh-vault.files` | Remote workspace entry in the session environment |
| `workspace.dialogs.directoryFlow` | `priority: -1` | Remote folder entry in the standard workspace directory picker |
| `tool.call.toolview` | `ssh_run`, `ssh_probe`, `ssh_transfer` / `ssh_tunnel` / `ftp` | Renders those tool calls as terminal cards |
| `conversation.chat.commandview` | `hosts` | Renders `/hosts` output as two terminal cards |



Card registrations also carry `locale: 'ssh-vault'` — the namespace registered with the host's locale service — which is what makes the rendered cards re-render and re-read their copy when the language changes.

### Human command (`ctx.commands.register`)

| Command | Notes |
| --- | --- |
| `/hosts` | Probe hosts / run a command on them. Form: `alias[,alias][; shell command]` |

The command's `description` and `input.hint` are **re-registered only when the interface language changes**. The disposer returned by `commands.register` destroys the current definition, so replacing it while the user is typing arguments strips the composer of its command context (backspace stops working, and the UI needs a restart). That is why registration is never driven by timers or health results; a locale switch is a deliberate Settings action with nothing being typed, making it the one safe moment to swap the definition.

### HTTP routes (`ctx.webServer.register`)

Mounted at `/ssh-vault` (`kind: 'prefix'`, **no trailing slash**). Routes accept `POST` only. Standard requests and responses use JSON, with a response envelope of `{ ok: true, value }` or `{ ok: false, error }`. File contents use binary streams.

| Path | Effect |
| --- | --- |
| `/ssh-vault/list` | Host and site list (address and account masked, no passwords) |
| `/ssh-vault/…` | `progress`, `identity`, `manageKey`, `terminal`, `lock`, `lockState`, `unlock`, `changePassword`, `backup`, `restore`, `importConfig`, `exportConfig`, `audit` |
| `/ssh-vault/vmLinks` / `/ssh-vault/vmCreate` | VM link management and native creation form |
| `/ssh-vault/save` | Create / update / rename |
| `/ssh-vault/remove` | Delete |
| `/ssh-vault/test` | Reachability probe |
| `/ssh-vault/reveal` | Return unmasked address and account |
| `/ssh-vault/files` | Accepts JSON to browse or modify remote entries or link a folder. Successful downloads return a file stream. |
| `/ssh-vault/fileUpload` | Accepts an `application/octet-stream` upload with URI-encoded JSON metadata in the `X-SSH-Vault-File` header. |
| `/ssh-vault/remoteFolders` | Lists remote folder links stored in the current vault. |
| `/ssh-vault/openVault` | Open the vault directory in the system file manager |
| `/ssh-vault/diagnostics` | Error log state plus the last 40 entries |
| `/ssh-vault/setDiagnostics` | Turn the error log on / off (boolean `enabled` only) |
| `/ssh-vault/clearDiagnostics` | Delete the log file and the in-memory buffer |
| `/ssh-vault/openLogs` | Open the log directory in the system file manager |
| `/ssh-vault/vmStatus` | Discovery result and contract check of the VM compatibility layer (`refresh: true` forces a probe) |
| `/ssh-vault/vmImport` | Import one VM's SSH access details under the field whitelist and conflict policy |

`openVault` and `openLogs` **accept no path argument at all** — they can only open the plugin's own directories.

Every request crosses the Host Connection trust fence **before** the handler looks at the method, the body or the vault: it calls `ctx.connection.requestRejection(req)`, the same Host/Origin check and browser-session authentication used by `/api`. A rejected request gets `401` / `403` and never reaches the vault, so a DNS-rebinding or cross-site call cannot read host data or trigger a probe.

### About `ctx.systemPrompt.section`

**This plugin does not use that extension point.** Every tool carries its own `description`, and no section is injected into the system prompt, so prompt length and ordering are unaffected.

## Compatibility with `dsh-vm-control`

Enable both plugins in DSH. Open VM details or **… → SSH connection**. Choose an existing host and confirm, or select **Create and link** to use the SSH Vault editor. Duplicate aliases, including case variants, cannot overwrite a record. Legacy import hints require manual selection. Change or remove a link without deleting either account.

The list shows the alias, SSH results from the past minute and VMware Tools status. Tools samples are cached for about 30 seconds. Refresh never initiates SSH. Normal Start is unchanged. **Start and check SSH** and **Wait and check SSH** wait up to two minutes. Cancel stops the check and leaves VM power unchanged. Diagnostics check service availability and host identity. Login success is established in the terminal.

Checks require a running VM confirmed by `vmrun list`. The single literal IP in `staticIps` for that VMX takes precedence over the current VMware Tools address. Without either, checks stop. There is no fallback to the old endpoint, other devices or other ports. Only direct routes are supported. Enable `localTerminal: true` in Vault to open a confirmed interactive terminal on the Windows desktop running DSH.

First trust is available only for an unchanged endpoint. Verify the SHA256 fingerprint independently on the VM console. After a DHCP change, review both addresses, port and identity. Only a matching old key without conflicts allows migration. Approval expires after two minutes and works once. Vault rechecks the VM, address source, fingerprint and record revision. It keeps the old pin, adds the matching key and clears the previous endpoint’s remote folder mappings, sync baselines and probe cache. Different keys, missing old trust, occupied targets and pending key rotation block migration.

Vault keeps a unique link ID in its own encrypted host record with a normalized VMX path digest and a VM UUID digest when available. Display names, aliases and IPs may change. A different UUID requires review. Unlink before moving the VMX. Recreating an alias or restoring a backup does not restore a link. Manually editing the host, port or jump requires confirmation to detach.

Both plugins use the `vmControlSsh` and `sshVaultVmEditor` Cordis services in the same DSH instance. `POST /vm-control/sshTools` reads Tools status only. `POST /ssh-vault/vmLinks` lists, views, links, unlinks, checks, trusts, updates and connects without accepting credentials or a network destination. Vault’s editor uses `POST /ssh-vault/vmCreate` for create-and-link only. Writes require host authorization, writable VM access, `permissions.config` and confirmation. Starting requires `permissions.power`. Unlock a locked vault first. If Vault is missing, outdated or disabled via `vmControl: false`, command copying and VM controls remain available.

The directory checks, cache, alias policies and `vmImport` below apply to legacy imports. Lifecycle management needs no nested checkout. Run `npm test` for `test/vm-links.mjs` and `test/vm-editor.mjs`.

### What is in scope

| Does | Does not |
| --- | --- |
| Recognize `<package root>/dsh-vm-control`, a sibling directory, a `-main` source checkout, and `vmControl.dir` / `DSH_VM_CONTROL_DIR` | Load or activate the other plugin, or call its `apply` |
| Read the manifest, check the `>=1.0.0 <2.0.0` range, the entry exports (`name` / `apply` / `inject: ['tools']`), ESM and `engines.node` | Register any `vm_*` tool, `/vm-control` route or `/vm` command |
| Expose `POST /ssh-vault/vmStatus` and `POST /ssh-vault/vmImport` | Query VMware Tools or guest IPs on the VM side |
| Write whitelisted fields into this plugin's own encrypted vault | Expose the vault key, ciphertext format or passwords |
| Detect alias conflicts, offer suffix and explicit-overwrite policies | Rewrite the other plugin's source, data directory or settings |

**In one sentence**: this plugin accepts only the SSH fields the VM side has already assembled, and decides as the vault owner whether to write them. The other plugin's tools, routes and commands are still loaded by the host's own Loader line.

### Load order and namespaces

- Both plugins are activated by the host through their own `cordis.patch.yml`, in **any order**. The compatibility layer reads files only when first queried (lazy) and caches the result for 30 seconds; a miss is retried after 5 seconds, so installing the VM plugin after this one needs no DSH restart.
- Namespaces are separated by prefix: `ssh_*` / `/ssh-vault` / `/hosts` / `ssh-vault` versus `vm_*` / `/vm-control` / `/vm` / `vm-control`. The compatibility layer never takes the other plugin's names, so loading both cannot produce “tool already exists”.
- Several copies of the same plugin are reported as a `duplicate-install` warning (the state degrades to `degraded`, import still works) and the copy actually in use is named explicitly.

### When recognition fails

| State | Meaning | Import endpoint |
| --- | --- | --- |
| `ready` | Directory, version and entry exports all match the contract | Available |
| `degraded` | Available with warnings (duplicate copies, missing optional services) | Available, result carries `warnings` |
| `unavailable` | Not found, or the configured directory is missing / named differently | `compat-unavailable`, with the paths checked and the manual fallback |
| `incompatible` | Found, but the version is out of range, `apply` is missing, `inject` lacks `tools`, the module failed to import, … | `compat-incompatible`, with the concrete reason |
| `disabled` | `vmControl.enabled: false` | `compat-disabled` |

In every state `ssh_hosts` / `ssh_run` / `ssh_transfer` / `ssh_probe` / `ssh_tunnel` / `/hosts` / the settings page / the existing `/ssh-vault/save` are unaffected. A compatibility failure never escapes into `apply` and never blocks startup.

### Imported fields and conflict semantics

`vmImport` accepts only these fields (anything else is ignored): `alias`, `host`, `port`, `username`, `shell`, `description`, `tags`, `authType`, `password`, `privateKeyPath`, `passphrase`, plus the layer's own `vmx` (VM identity), `aliasPolicy` and `confirm`. `sudoPassword`, `credentialRef`, `bindAddress` and private-key uploads are **out of scope**: those are decisions the user makes in the host edit form.

`aliasPolicy` has three values:

| Value | Behaviour |
| --- | --- |
| `reuse` (default) | If the target alias is taken by a different VM, **refuse** with `alias-conflict`; `details.suggestions` offers `-2` / `-3` candidates |
| `suffix` | Pick the first free suffix and explain it in `warnings` |
| `overwrite` | Requires `confirm: true` in the request (and `vmControl.allowOverwrite` not `false`); on success the old record's `sudoPassword` / `credentialRef` / `bindAddress` are **not** inherited, and a record of the same VM under its previous alias is removed |

Re-importing the same VM (same `vmx`, same alias) **updates**; importing it under a new alias returns `already-imported` with the existing alias, so one machine never ends up with two entry points in the vault.

### Configuration

```yaml
vmControl:
  enabled: true          # false puts the compatibility layer fully to sleep
  dir: ''                # explicit plugin directory; when set it is exclusive
  searchRoots: []        # extra roots (the same-named directory is looked up under each)
  aliasPolicy: reuse     # reuse | suffix | overwrite
  allowOverwrite: true   # overwrite still requires confirm: true in the request
  cacheTtlMs: 30000      # cache lifetime after a hit
  retryTtlMs: 5000       # retry interval while missing / incompatible
  probeModule: true      # import() the entry module to check its exports
```

The `DSH_VM_CONTROL_DIR` environment variable is equivalent to `vmControl.dir` (configuration wins).

## Lifecycle

### Startup

1. The Loader reads `cordis.patch.yml` and inserts the entry with `id: ssh-vault`
2. The host `import`s `index.js` and calls `apply(ctx, config)`
3. `apply` opens the vault, registers the seven tools, and — where the services exist — the web routes, the `/hosts` command and the background health timer. It also subscribes to the host settings document so it can read the interface language and follow later switches
4. The Client half is injected into the page per the `dsh.client` declaration, and its `apply` registers the slots and its `ssh-vault` dictionary with the locale service

### Unload and resource reclamation

Async resources are wrapped in `ctx.effect`, and Cordis runs the returned cleanups in reverse order on teardown:

- Tool and command disposers (including the locale-switched command definition)
- Web route disposers
- The settings-document subscription and its startup retry timers
- The health sweep's `setTimeout` / `setInterval`
- The vault handle
- The client's locale dictionary and slot registrations

Vault data **survives uninstall** and is available again after reinstall.

### Hot update

The two halves behave differently, and this is easy to get wrong:

| Change | Takes effect by |
| --- | --- |
| `client.js` and slot rendering | Reinstall the bundle, then **reload the page** |
| `index.js` / `lib/**` | **Restart DSH**; reinstalling does not replace an already-loaded module generation |
| `package.json` `version` | The version shown in Settings is read from this file by the Host |

**Do not infer that the browser has new code from an unchanged slot id** — slot registration reflects the host side, not the module actually running in the page.

## Known limitations

### Platform and authentication

- **Windows only.** The data key is protected by Windows DPAPI and the `SSH_ASKPASS` helper is a Windows `.cmd`; the repository therefore declares `os: ["win32"]`. There is no Linux/macOS mode: running the code there would have to fall back to a plaintext `key.json`, so the plugin refuses to load instead. SSH still targets Linux/Unix hosts *remotely* — the restriction is on the machine running DSH.
- **`dpapi` is the default key protection; `passphrase` is available** (a master passphrase, with the key derived through scrypt). `file` stores the key as plaintext and must be chosen explicitly; it is not a fallback.
- Settings supports password, key and SSH Agent authentication.
- **Remote shells supported: bash / sh / cmd / powershell, and one host may declare several.** The Settings form's "Remote shell" field takes a comma-separated list such as `powershell,cmd`: the same Windows host can run structured PowerShell commands and the older tools that only cmd understands. Each call selects one with its `shell` parameter (`ssh_run`, `ssh_probe`, `ssh_transfer` and `ssh_tunnel` all honour it), defaulting to the first; an explicitly requested shell that was not declared is rejected rather than silently swapped. The three sudo forms apply to POSIX shells only; on cmd / powershell targets `sudo: true` fails loudly instead of silently degrading
- **The sudo form follows the target's actual state; it is not a style choice.** `wrap` needs `sudo -n` to work already (root or NOPASSWD); with a password it goes through `script`, which needs that account's sudo password in the vault (`sudoPassword`, falling back to the login password). The automatic choice made by `sudo: true` consults the most recent `ssh_probe` result
- **The command line on a cmd target cannot contain non-ASCII characters.** cmd parses the command line ssh hands it using the **system code page**, and `chcp 65001` only affects output produced afterwards, so CJK text in the command itself is already folded to `?` before it runs. Use a PowerShell target for CJK, or encode the payload as ASCII (PowerShell's `-EncodedCommand`). On PowerShell targets the plugin pins the output encoding to UTF-8, so CJK round-trips correctly. Conversely, native cmd output also depends on the target's current OEM code page: on a CP437 host, direct Chinese output can arrive as `????`. For reliable Chinese text or structured output, select a PowerShell target or invoke PowerShell from cmd through an ASCII-encoded payload.
- **cmd targets always run as `cmd.exe /Q /D /C <script>`.** Without `/C`, cmd enters interactive mode and mixes the Windows banner and the `DESKTOP-xxx C:\...>` prompt into stdout; `/D` disables AutoRun and `/Q` disables echo

### Concurrency

- **Connections to one host are serialised in-process.** Every call opens a fresh SSH
  connection, and a burst of them — especially concurrent `scp` — trips sshd's connection
  limits and accumulates failed-auth counters toward an account lock. Background jobs are
  exempt from the queue so a long task does not block that host for everything else.
- **Every call opens a fresh SSH connection; there is no reuse.** The Windows OpenSSH client
  does not support `ControlMaster` / `ControlPersist`: `-G` echoes those options happily, but an
  actual connection fails with `getsockname failed: Not a socket`. So each call re-handshakes,
  which is exactly why the per-host serialisation queue exists. If you truly need multiplexing,
  point the plugin at a Linux ssh client that has Unix domain sockets (e.g. one inside WSL).
- A local directory lock serializes encrypted record access across updated instances. Waiters time out after 15 seconds and can recover locks left by exited processes. Use local storage only. Concurrent edits to the same record can still overwrite each other.
- Within one profile, writes from several sessions serialize on the event loop, but frequent concurrent edits of the same host are still not advisable

### Account lockout

Windows OpenSSH disconnects a **locked** account outright instead of returning
`Permission denied`, so a locked account looks like a network problem: the port answers, the
banner arrives, then the connection is reset. If "port open, banner fine, still cannot
connect" shows up, check the account before chasing the firewall — `net user <account>` on
Windows, `faillock --user <account>` on Linux. Locking the management account also kills
key-based login, so keep a second administrative path available when experimenting with
lockout policy. `ssh_run` warns before commands that change account state.

### Host keys

The default `accept-new` trusts first contact. Set `hostKeyPolicy: "strict"` before connecting and verify the SHA256 fingerprint independently before confirming trust. Scanning requires direct access.

### FTP / FTPS / SFTP

- FTP and FTPS default to system `curl`. Set plugin option `curlExecutable` to the absolute path of a trusted local executable such as `C:\Tools\curl\bin\curl.exe`. This program receives credentials on stdin. The plugin never downloads or substitutes it automatically.
- **FTP has no recursive transfer.** The protocol only knows single-file `RETR`/`STOR`, so `recursive` takes effect on `sftp` sites alone; other protocols refuse up front rather than appearing to finish. Archive the directory locally first if you need it whole.
- `create_dirs` supports FTP, FTPS and SFTP uploads.
- **Absolute paths are pinned with a `CWD /` command.** curl treats `/a/b` in an FTP URL as **relative to the login directory**, while users and models mean `/pub` from the server root. Every call therefore sends `--quote "CWD /"` first, so absolute paths in both the URL and the `DELE`/`MKD` commands mean what they look like. Without it, absolute paths fail with 550 (`curl: (9) Server denied you to change to the given directory`).
- For FTPS error `522 SSL connection failed; session reuse required`, try an OpenSSL build of curl with TLS session reuse. Retest listing and transferring files with certificate verification enabled.
- **`chmod` depends on the server.** It goes out as `SITE CHMOD`; plenty of servers (IIS FTP on Windows, some NAS firmware) reject it with `500`/`502`. That is a server capability limit, not a path problem.
- **The listing format is the server's choice.** `list` asks for the long form (`LIST`) by default, so the column count and timestamp format vary; `list_long: false` falls back to a bare name list.
- **There is no per-site concurrency lock.** Several calls on the same site connect concurrently (unlike SSH hosts, which queue per alias): FTP servers generally accept multiple connections, but a small server with a tight passive port range can reject concurrent large transfers. A batch transfer itself is serial.
- **Cleartext FTP has a different trust boundary from SSH.** Over `ftp://` both the password and the contents cross the network unencrypted, and `ftp_sites` says so when saving such a site. Certificate verification is on by default for `ftps`; only `insecure: true` disables it, and that also triggers an extra warning.

### Transfer verification and resume

- POSIX targets require `sha256sum` or `shasum -a 256`. Resume uses `wc -c` and download prefixes also require `head -c`. Windows uses PowerShell and .NET. On cmd targets an ASCII command invokes `powershell.exe`. Native cmd code page limits still apply. SFTP-only targets cannot execute the verification commands.
- Verified resume rejects mismatches and oversized destinations before copying. Identical files skip copying. Avoid concurrent changes between checking and writing. Explicit `verify: false` uses `reput` or `reget` directly. Equal-size uploads can fail and a corrupt partial file can yield a misleading success. `expected_bytes` only estimates progress and is not a substitute for verification.

### Output and timeouts

- `ssh_run` caps a single result at 200000 characters; past that the response keeps the **beginning and the end**, marks how many characters were omitted in the middle, and writes the full stream under `outputs/` in the vault directory with the absolute path attached
- When a command times out or is cancelled, the result starts with an **INCOMPLETE OUTPUT** notice: the partial output is kept but explicitly marked, and the remote process may still be running
- Each command inside `/hosts` echoes at most 40 lines
- Commands inside `/hosts` have a fixed 120s timeout that is not configurable
- Foreground cards poll the latest 16,384 characters. The model receives the completed result.

### Interface

- The **navigation icon next to "SSH Connections" is registered by this plugin through `settings.section.icon` and drawn as inline SVG**. The host still decides how that slot is presented; the interface requests no external images
- Command arguments have **no candidate-list mechanism** (`CommandInputDescriptor` carries only `hint` and `attachments`), so `/hosts` cannot offer alias completion
- A command with an `input` hint is **claimed, not executed**, when picked from the `/` menu: this is DSH behaviour and the plugin cannot bypass it. The hint (localized) explains that a second Enter runs the command bare
- **DSH does not treat a transcript made only of command rows as an active view.** `/hosts` compensates with the composer-dock mirror described above; the built-in rule still applies to other plugins' commands
- The **interface language is read from the shared host settings**, so with several browsers attached to one host the most recently written preference wins; DSH Desktop is a single-user surface, where this is the intended behaviour

### Open questions

Not verified in detail; check the source or upstream docs before relying on them:

- Whether DSH exposes a structured field for command results, which would replace the textual section markers (`─── 连接状态:ok ───`) used today
- Whether the host will connect a consumer to `presentCall` / `presentResult` in a future version

## Security boundary

### What it touches

| Category | Accessed | Detail |
| --- | --- | --- |
| Filesystem | **Yes** | The vault directory (`vault.json`, `key.json`, `known_hosts`, uploaded key copies) and any private-key path you supply; **never** `~/.ssh` |
| Network | **Yes** | Outbound SSH through the local `ssh` / `scp` processes; loopback HTTP routes (same origin, behind the Host Connection trust fence) |
| Terminal | **Yes** | Spawns the local OpenSSH client; `openVault` launches the system file manager |
| External APIs | **No** | No third-party service is contacted |
| User data | **Yes** | Host address, port, account, password, private key, note, tags |

### Password handling

- **Local SSH**: passed through `SSH_ASKPASS`, never on the command line or in a process list
- **Remote sudo**: primed over stdin, never on the remote command line or in `ps`
- **On disk**: only AES-256-GCM ciphertext; the data key is protected by DPAPI or a scrypt-derived key
- **Model context**: a password never appears in tool arguments or results; one entered in Settings travels in an HTTP body and stays out of the session log
- **`credentialRef`**: when a host points at an entry in the Harness credential store, the password is read at connect time and never passes through this plugin

### Trust boundary

The web routes ride on the DSH web server and ask the Host Connection service for a rejection first (the same Host/Origin fence and browser-session authentication as `/api`). The plugin adds no authentication of its own beyond that, so **do not expose the DSH web port to an untrusted network**.

### Reporting a vulnerability

See [SECURITY.md](SECURITY.md).

## FAQ

**"SSH Connections" is missing from Settings after installing.**
Check you installed into the right profile: `dsh plugin --profile <name> list`. Then restart DSH — the client bundle is injected at page bootstrap, so a page reload alone is not enough.

**A tool call reports a missing route, or Settings says the host is still running old code.**
The host code was updated but the process was not restarted. Restart DSH.

**The health dot stays red although the host answers ping.**
The dot tests the **SSH port 22**, not ICMP. Check that `sshd` is running, that a firewall allows the port, and that the address stored in the vault is still current.

**A connection test reports "connection not established within 15000ms".**
Again a network-layer signal: the address changed, a firewall is blocking, or the machine is up without `sshd`. It is unrelated to login credentials.

**A word gets a red squiggle while typing `/hosts`.**
That is why the command is named `hosts`: the composer is a Lexical editor whose plain text nodes are subject to browser spellcheck, and `hosts` is a dictionary word while `ssh` is not.

**`/hosts kali,win10` says "not found".**
Check the alias spelling against the vault; it is case-sensitive. Run `/hosts` with no arguments to list the valid aliases.

**A private key upload is rejected.**
Three common causes: a `.pub` public key was chosen, a PuTTY `.ppk` was chosen (convert it with `puttygen` first), or the file has no `BEGIN … PRIVATE KEY` header.

**Output from several hosts runs together.**
Use the `/hosts host; command` form; the output splits into a reachability card and a command card.

**I switched DSH to English but some plugin text is still Chinese.**
From 1.15.0 the whole surface follows the DSH language. After upgrading, reload the page once (client half) and restart DSH once (host half) to load the new code; after that, switching the language in Settings applies immediately, no reload needed. Model-facing tool definitions stay English by design.

**Does it work on Linux or macOS?**
No. The data key is protected by Windows DPAPI and the `SSH_ASKPASS` helper is a Windows `.cmd`; any non-Windows path would have to store the key as plaintext, so the plugin refuses to load there. `package.json` declares `os: ["win32"]` and installation is rejected elsewhere. The *remote* hosts can of course be Linux/Unix — only the machine running DSH must be Windows.

**Client code changed but the interface did not.**
Reload the page. Host-side changes need a DSH restart.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The hard rules: **zero runtime dependencies** (Node built-ins only on the Host side; only the host-provided `react` on the Client side), no real credentials or addresses in the repo, and a password must never reach a command line or the session log.

```bash
npm test            # host-free regression suite
npm run test:live   # end-to-end cases against real hosts
```

## License

[MIT](LICENSE)

## Cheat sheet: start · use · stop · uninstall

```bash
# Install (profile required)
dsh plugin --profile desktop install dsh-ssh-vault
dsh plugin --profile desktop install .        # from inside a local checkout

# Confirm where it landed
dsh plugin --profile desktop list

# Reinstall to refresh the installed copy
dsh plugin --profile desktop remove dsh-ssh-vault
dsh plugin --profile desktop install dsh-ssh-vault

# Uninstall
dsh plugin --profile desktop remove dsh-ssh-vault
```

**Starting and stopping** are handled by the DSH process itself: the plugin loads when DSH starts and unloads when DSH exits. It has no separate process and no resident background service.

Uninstalling **does not delete the vault**. Data stays in `$DSH_HOME/ssh-vault` and is usable again after reinstall; delete that directory by hand to remove it entirely.

Everyday reference:

```
Settings → SSH Connections        manage hosts, test reachability, open the vault directory
/hosts                            list hosts and their online state
/hosts kali                       probe one host
/hosts kali,win10; uptime         run a command on several
(just talk)                       let the model pick hosts and call the tools
```
