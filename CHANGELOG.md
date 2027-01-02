# Changelog

**English** | [简体中文](CHANGELOG.zh-CN.md)

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to
[Semantic Versioning](https://semver.org/).

## [2.13.0] - 2027-01-02

### Added

- **Remote text editor**: Edit UTF-8 text files up to 192 KiB and 8,000 lines from the remote file manager. Preview changes before saving; a changed remote revision blocks the save and keeps the draft. A concurrent write can still race the final check and rename.
- **Task Center and resumable transfers**: Task Center restores history and marks interrupted commands after an unexpected Host exit without replaying them. Files over 32 MiB automatically use resumable chunks up to 64 GiB per file; reselect the original file when prompted. Host staging in transfers is plaintext and verification needs extra space; downloads also use browser private storage. Discard abandoned transfers.
- **Embedded terminal**: Open an embedded terminal from the connection menu on DSH hosts with PTY support.
- **Remote workspace files (`ssh_workspace`)**: The workspace tree and the new `ssh_workspace` tool access remote files directly (list, search, read, save, create, mkdir, rename, delete) within the folders linked to the current session only. Built-in DSH filesystem tools still use local staging.
- **Connection security**: In Connection security, limit agent access with a denied-capability list (`agent`, `read`, `write`; hosts also accept `command`, `sudo`, `terminal`, `tunnel`, `jump`) and set a key reminder by UTC date or interval. Existing permissions remain enabled by default. Shells retain remote account privileges, and processes already started externally are unaffected. With audit logging enabled, search by alias, keyword, dates and outcome in pages of 50.
- **DSH session modes and approvals**: The plugin honors DSH permission presets per session for SSH and FTP tools. On Desktop 0.4.1-alpha.1, Agent Mode calls the plugin through the SDK inside `run_code`, the legacy native mode exposes eight tools directly, and the default Chat tool list excludes SSH Vault. Read Only permits connection listings, fixed probes and workspace reads and blocks arbitrary commands, uploads, downloads, configuration changes and tunnel changes; downloads write local files. Workspace Write and custom presets request DSH approval for such operations; Full access and Auto review follow the host decision. Connection restrictions, vault locking and tool-specific confirmations still apply. Remote folder links are granted only to top-level sessions with offered tools, not to children that inherit a local working directory. DSH background job output and cancellation are scoped to the originating session. User actions in Settings, Task Center and `/hosts` keep their own controls.
- **Host-side observation service**: The plugin provides `sshVaultObservation`, a read-only, lock-aware snapshot of hosts, workspace links, tunnels and terminal counts for DSH hosts. It contains no connection handles, targets, task output or secrets, and is cleared on vault lock.
- **Scripts and detached jobs**: `ssh_run` accepts `script` to run a multi-line POSIX script from a file, `detach: true` to start a long-running command or script in its own session and return a `detach_id`, and `detach_status` to read the state, exit code and log tail of that job from another SSH connection. Detached jobs are POSIX only, never re-execute the command on inspection, and reject malformed or duplicate IDs. See [Verify the host and follow long jobs](README.md#verify-the-host-and-follow-long-jobs).
- **Host verification and recovery hints**: `ssh_hosts` `list` and `show` display the last verification result, its time and the detected system. A failed, timed-out or interrupted `ssh_run` result carries a recovery hint: query the job with `detach_status` when a `detach_id` exists, otherwise check the host before retrying.
- **Large-transfer guard**: a single upload of 256 MiB or more, or a download whose `expected_bytes` is 256 MiB or more, must explicitly pass `run_in_background` or `timeoutMs`; such files using `upload` with `normalize_eol` are rejected. Recursive and rsync transfers are exempt.

### Changed

- **POSIX probes**: collection commands use `dsh_`-prefixed variables and guard optional tools (`hostname`, `uname`, `uptime`, `sw_vers`, `awk` and others); a missing tool falls back to `/proc`, `uname -n`, or an empty field instead of failing the whole probe. `evaluateProbe` classifies authentication failures, missing identity/kernel facts, and SSH banner timeouts separately, and missing-shell guidance appears only when the missing command is itself a shell. Tunnel sshd probing also stays silent or leaves fields empty when `awk` or `grep` is absent.

### Fixed

- **2.12.0 stability defects**: corrected the tunnel reconnect budget, upload-cancellation cleanup, background output collection, stale health-check results, download progress, workspace mapping rollback, FTP listing errors, partial-upload reporting and cancellation of queued tasks.
- **Lock behavior**: locking the vault closes embedded terminals and remote editors, and resumable transfers keep their checkpoint offsets across a lock.

### Verification

- **Host-free regression**: on 2027-01-02, `npm test` exited 0 on the local Windows host as `dsh-ssh-vault@2.13.0`, with **29 test scripts, 1,114 checks passed and 0 failures**; the two Linux-only `remote-job` cases skipped there also passed in WSL Ubuntu 22.04 with `DSH_TEST_WSL=1` (3 passed, 1,116 unique checks in total). The tracked-file secret hygiene scan (same regex as CI) passed.
- **Scope**: no real remote hosts or desktop GUI click-through were used for this release; verification relied on the local regression suites, including loopback SSH and WSL detached-job tests. The separate `dsh-vm-control` checkout is not part of this repository release.
- **Distribution:** `dsh-ssh-vault@2.13.0` was published to the official npm registry as `latest` on 2027-01-02. The official tarball contains 75 files and has SHA-256 `1386ccccc8e997fde278b63ea3a292b93bbdce05794a44df556b2953904c2d45`; npm reports `sha1 2412dd557020d2824d6d83962170c502c8e59dd7` and `sha512-9q9CQIuimotbqR4GFICybA3JhEguseuLMQwa3y6gj4h9G2+vi88kFfKJyv6XGgUXT4BPEWWvl1Q9mBPC1egA+A==` for that tarball, which was downloaded from `registry.npmjs.org` and matched the local build. The GitHub release `v2.13.0` distributes the same verified tarball and checksum, and CI passed on the release commit.

## [2.12.0] - 2026-12-29

- With dsh-vm-control 1.7.0, link a VM to an existing host or create one in the Vault editor. View VMware Tools status and optionally wait for SSH after startup. The check verifies the host key without logging in.
- Review IP changes before updating a linked host. Vault checks the previous host key, current VM identity and address again before applying a confirmed change. Local VM links stay out of backups.
- Updated English and Chinese screenshots for connection settings, file transfers and remote workspaces. GitHub Releases now include a stable `dsh-ssh-vault.tgz` download for the community market.

## [2.11.0] - 2026-12-29

### Added

- **Dual-pane remote file manager**: open **Remote files** from the sidebar or the folder icon beside a saved connection. The local pane accepts files, a folder or drag-and-drop; the remote pane browses SSH hosts over SFTP and FTP / FTPS / SFTP sites with their saved settings. Double-click a folder to enter it or a file to transfer it, select multiple entries for batch transfers, filter either pane, browse parent and child folders with the tree, or enter an absolute remote path. The queue shows progress and supports cancellation, distinguishes browser transfer progress from remote I/O, and enforces a per-file limit of 256 MiB. Create directories, rename entries and delete files or empty directories; replacing a file asks for confirmation. Uploads use a temporary file and rename, so interruptions may leave a `dsh-*.part` file. Links, special files, SFTP glob paths and unrecognized listings are unsupported. Without a writable folder handle, downloads go to the browser. New routes: `/ssh-vault/files` (JSON requests and binary downloads), `/ssh-vault/fileUpload` (`application/octet-stream` with URI-encoded JSON metadata in `X-SSH-Vault-File`) and `/ssh-vault/remoteFolders`.
- **Remote workspaces**: in a DSH client with workspace support, use **Environment → Add remote workspace** to append a folder or create a separate workspace, or pick a remote folder in **Edit workspace → Add remote workspace** with DSH's standard directory picker. DSH requires a physical folder, so each link gets an independent staging directory under `workspaces` in the vault, named after the alias and directory basename; the mapping is stored in the encrypted local vault. Cancelling edits or removing folders leaves staging and remote files intact. On the next turn the agent receives the linked paths; with one folder per alias it becomes the default `ssh_run` workdir (except `cmd`) and the base for relative `ftp` paths. Built-in local tools and terminals stay local and staging files do not sync automatically. Changing a connection's endpoint, reusing an alias or deleting the connection removes its folder links; backup exports omit them.
- **Host system icons**: 49 built-in local SVG icons (listed in `assets/os-icons.md`) with automatic detection. The first successful health check, manual test, batch test or `ssh_probe` saves the detected system and version in the encrypted host record; automatic checks reuse the cache and offline hosts keep their last icon. Linux detection reads `/etc/os-release`, `/usr/lib/os-release` or the legacy `/etc/redhat-release`, preferring `ID` and then `ID_LIKE` tokens, without root privileges and without sourcing the file; other platforms use `uname -s`, `sw_vers` or Windows `ver` / CIM. The plugin never infers a system from alias, address, username or tags. Unknown systems use the terminal icon. A manual icon chosen in Edit → Advanced settings → System icon overrides detection until switched back to automatic; changing the host target clears automatic detection data while keeping the manual choice.

### Changed

- **Terminal result cards and diagnostics**: cards show nonzero exit codes or termination signals alongside the title and keep command output in the body. Diagnostic advice from the plugin (categories, remote shell, notes) is placed in a `[ssh-vault diagnostics]` section for the agent and stripped from the card; transfer failures now carry `failureDetail` when the child process produced no stderr. `parseExitStatus` takes the last exit marker and preserves same-shaped text emitted by commands or hosts.
- **Probe output and metadata**: Windows `cmd` probes use `cmd.exe /d /c ver`; PowerShell falls back to `ver` when CIM is unavailable; POSIX probes read only whitelisted release fields. A failed probe metadata save no longer turns a successful connection red: the result stays `ok: true` with a `probe.metaNotSaved` note.

### Fixed

- **FTPS CA certificate for control-channel actions**: `buildCurlQuoteConfigText` now passes `caCert` to curl as `cacert`, matching data transfers, so delete, mkdir, rename and similar quote-based operations work with self-signed or private CAs.
- **Vault cleanup on host changes**: automatic `probe` / `detectedOs` data is dropped when a host's target changes, and remote-folder links are removed when the endpoint changes or the host or site is deleted.

### Verification

- **Host-free regression**: on 2026-12-29, `npm test` passed **19 groups, 1,040 checks, 0 failures**, exit code 0 on the local Windows host as `dsh-ssh-vault@2.11.0`. New suites `remote-os` (6 checks) and `remote-files` (4 checks) cover icon detection and file-listing parsing; `client-render` contributes 80 checks. The tracked-file secret hygiene scan (same regex as CI) passed.
- **Scope**: no new real-target SSH / FTP sessions and no desktop GUI click-through were performed for this release; UI behavior was verified with the render and static test harness on simulated data. The optional `test:files:loopback` fixture exercises the file manager against a disposable SFTP server when `ssh2` is installed and is not part of `npm test`.
- **Distribution:** `dsh-ssh-vault@2.11.0` was published to the official npm registry as `latest` on 2026-12-29. The official tarball contains 54 files and has SHA-256 `4e11b3ba1894840b290d120667c64764f96c85742c4f46e0da355caaaac23ea9`; npm reports `sha1 86b7bcb7990247fb2eca78cf9ae65c0ac44ecd6d` and `sha512-R+kapLDA9MU7DezsAeDe2UQKlF0K1DRE8JjdSUsGTCq1s4LSGaE/Xuues8wHc0CZwnNktF+wnkEruNTENPJdEw==` for that tarball, which was downloaded from `registry.npmjs.org` and matched the local build. The GitHub release `v2.11.0` distributes the same verified tarball and checksum, and CI passed on the release commit.

## [2.10.0] - 2026-12-27

### Changed

- **Dedicated connection edit page**: hosts and FTP / FTPS / SFTP sites now share one dedicated edit form. The connection list (with its search and filters) is hidden while editing and restored unchanged afterwards. Alias, address and port are grouped together; sign-in authentication is chosen from a single dropdown that shows only the fields for the selected method (password, private key, SSH Agent, keyboard-interactive / OTP, FIDO2 / SSH Agent, GSSAPI / Kerberos). A saved password stays in place unless **Change password** is selected. Advanced settings (jump host, bind address, shell, strict host key policy, compression; CA certificate path and skip certificate verification for FTPS) and Notes and tags are collapsed by default with a summary. Save and Cancel stay at the top, Esc cancels with an unsaved-changes confirmation, validation errors are shown inline, and a failed reveal can be retried or cancelled.
- **Fingerprints and keys inside the host edit form**: the host's fingerprints and key management moved from the card's More actions menu into a collapsible **Fingerprints and keys** section of the edit form, loaded only when expanded. Remote actions still take effect immediately and a hint is shown when connection or authentication fields have unsaved changes, so the connection is saved before managing keys. After key rotation or dismissing a pending cleanup, the form reloads the saved private key path; **Use for sign-in** fills the key authentication fields with the verified key so saving switches the host to it.
- **Sites share the edit form**: adding or editing an FTP, FTPS or SFTP site opens the same dedicated page. The protocol list offers FTP (cleartext), FTPS (explicit TLS), FTPS (implicit TLS) and SFTP. Switching protocol moves a blank or default port to the new protocol's default while preserving a custom port. FTP and FTPS sites remain password-only; SFTP sites can use password, private key (including whole-file upload) or SSH Agent.

### Fixed

- **Cancelling "skip certificate verification" for FTPS**: `saveSite` now treats `insecure` as tri-state. Explicit `true` enables it, explicit `false` removes the stored flag (previously the old `insecure: true` survived because it was spread from the existing record), and an omitted value keeps the previous setting. Non-FTPS protocols still clear `ftpsMode`, `insecure` and `caCert`.
- **Key rotation no longer leaves stale key paths in the editor**: after rotation or dismissing a pending cleanup, the edit form refreshes the saved private key path from the reloaded host so saving cannot overwrite the new key with the old one.

### Verification

- **Host-free regression**: on 2026-12-27, `npm test` passed **18 groups, 1,056 checks, 0 failures**, exit code 0 on the local Windows 10 host as `dsh-ssh-vault@2.10.0`. `client-render` contributes 60 checks (shared edit form, site protocol / port / certificate echo, identity fold collapsed by default with the panel inside the form, six authentication options, saved-password behavior, strict host key rule for external authentication), `client-smoke` 56 checks, and `vault-api` 97 checks including re-enabling and cancelling FTPS `insecure`.
- **Scope**: no new real-target SSH / FTP runs and no desktop GUI click-through were performed for this release; UI behavior was verified with the render and static test harness on simulated data. Earlier real-target evidence for 2.9.0 remains as recorded under that release.
- **Distribution:** `dsh-ssh-vault@2.10.0` was published to the official npm registry as `latest` on 2026-12-27. The official tarball contains 49 files and has SHA-256 `3a770c80915559bc99da76eea77054d0805d090d6e65c7700c3cded5bf034d30`; npm reports `sha1 add1be151517359480d1079e674d8d8d9403f1ef` and `sha512-laKuKxY1vmLZd/oII4cW4SVjXKoiXQTpQfkVlofWZyclbeSOxFzok90Qu7tReIPB3t3X2beCTczwbVnFw8Xf/g==` for that tarball, which was downloaded from `registry.npmjs.org` and matched the local build. The GitHub release distributes the same verified tarball and checksum.

## [2.9.0] - 2026-12-27

### Fixed

- **Cancelling queued same-host work without breaking queue order**: host locks, vault locks and the two-way sync lock queue now accept cancellation signals. A waiting foreground transfer or background job settles as cancelled and never starts after the lock is released; later work cannot overtake a predecessor that is still cleaning up. Foreground rsync, background rsync and sync coordination propagate cancellation into the queue and vault writes, and vault temporary files are cleaned up on failure or abort. Once a task starts, it owns its own cancellation and cleanup. Cancellation still does not roll back bytes already written.
- **More accurate terminal states for background jobs**: background `ssh_run` and rsync distinguish `completed`, `failed` and `killed` using exit status, timeout, local signals and explicit cancellation. Timeouts retain their own detail, and a cancelled or locally signalled process cannot be reported as successful. A remote non-zero exit still retains captured output and reports the remote exit code. Results without optional notes are handled safely.
- **rsync fallback only for an unambiguous unsupported-option error**: when `rsyncMkpath` is omitted, the compatibility retry occurs once only with exit code 1 or 12, stderr explicitly reporting an unknown or unsupported `--mkpath`, empty stdout and no truncation, timeout or abort mixed into the failure. `rsyncMkpath: true` still fails directly and `false` selects compatibility mode from the start. Confirmed mirrors keep the mode reviewed in their preview, and failure diagnostics and successful compatibility notes are preserved.
- **More accurate ambiguity detection for repeated lines in three-way merge**: line merging now derives the full longest-common-subsequence alignment and proposes an automatic merge only when the optimal edit positions are unique. Repeated lines with multiple equally optimal positions remain a manual conflict with no confirmation code, even if a trial merge looks stable; valid edits with a unique alignment remain mergeable. A stored common text ancestor must pass UTF-8, size and checksum-consistency checks before working contents are read. Writing, installing and cleaning up merge temporary files now respect cancellation while preserving the original and existing backups.
- **Reserved history capacity across multi-host batches**: batch preview and preflight now account for each host's projected sync-history growth in shared reservations. A later host cannot rely on space that an earlier member has not committed yet and might never free. Each reservation is released when its owner commits; exceeding the total limit is refused before issuing approval or writing, without discarding committed digests or text ancestors.

### Changed

- **Redesigned connection-management interface**: registers a dedicated settings navigation icon and places GitHub and npm project links in the footer. Connection cards share a consistent layout and show Windows, CentOS, Ubuntu, Debian, Rocky or Kali icons from existing health results or OS hints in the alias, tags and description, falling back to a generic terminal icon for unknown systems. A connection count and reachability summary, manual refresh, search and filters for status, authentication method and tags are now available; multi-select can batch-test hosts eligible for automatic health checks. Tests and common actions stay visible while less frequent actions move into a keyboard-dismissable menu. FTP sites remain a separate section below the last SSH host, independent of host search and filters, with their own add, edit, test and remove controls. The gear button opens panels for System information and Vault management only: System information shows the version, protection mode, directory and VM status with open-location and re-check controls; Vault management places SSH config Import and Export side by side and presents change-password, encrypted backup and restore, audit and error log in mutually exclusive collapsible rows that keep the log status visible. Locking hides hosts, sites and the vault directory while retaining unlock and project links. All graphics are inline; no external images are requested. Narrow-sidebar wrapping, keyboard focus, empty and filtered states, and bilingual copy are also improved.

### Verification

- **Host-free regression:** on 2026-12-27, `npm test` passed all **18 groups, 1,045 checks, 0 failures**, exit code 0, on the final published tree as `dsh-ssh-vault@2.9.0` on the local Windows 10 host. The new `test/sync-unit.mjs` contributes 21 checks covering three-way text merge and alternative alignments, conflicts and input limits, background terminal states on cancellation and timeout, host and vault queues, history-capacity reservations and rsync compatibility fallback; the other 17 groups are existing regressions, with the client smoke and render suites growing to 56 and 51 checks respectively alongside the interface update.
- **Dedicated 2.9.0 real-target suite:** `test/live-2.9.0.mjs` passed **40 checks with 0 failures** (`SUMMARY 40 passed, 0 failed`, exit code 0) using the real CentOS 7.9 target with stock rsync 3.1.2 and the Windows 10 target. Group A (16 checks) covers automatic fallback, explicit `rsyncMkpath: true` and `false`, nested paths, byte preservation and mirror preview/confirmation. Group B (13) covers real background output and exits on both targets, active cancellation, a cancelled same-host waiter and recovery of a later upload. Group C (11) covers automatic two-ended merge with a unique repeated-anchor alignment, byte-exact results and encrypted-ancestor advancement, plus refusal of multiple optimal alignments without changing either working copy or the original ancestor.
- **Existing real-target regressions rerun:** the former `test/live-2.8.0.mjs` (75 checks), `test/live-windows.mjs` (71 checks) and `test/live-matrix.mjs` (20 checks) all passed again. This round counts the 1,045 host-free checks plus 40 new real-target checks, **1,085 passing checks with 0 failures**. Other reruns are listed as regression evidence and not added again.
- **Distribution:** `dsh-ssh-vault@2.9.0` was published to the official npm registry as `latest` on 2026-12-27. The official tarball contains 49 files and has SHA-256 `8101dfbb8a6a35c9c43588b2e4eeab4625809652565849e907b6c353c654b3c7`; the GitHub release distributes the same verified tarball and checksum.
- **Scope:** the positive POSIX peer was CentOS 7.9; Windows 10 was used for real background commands and the historical native-rsync-unsupported boundary. Native Windows is still not an rsync sync peer. Automatic merging covers eligible text edits with a unique alignment and does not validate application semantics. Background jobs depend on the current host process and cancellation is not transactional rollback. Full local measurements are kept in the internal test and gap reports, which are not distribution assets.

## [2.8.0] - 2026-12-27

### Added

- **Bidirectional directory synchronization**: `ssh_transfer` accepts `method: "rsync"`, `direction: "bidirectional"` and `recursive: true`. A read-only `dry_run` preview lists uploads, downloads, merges, archives and conflicts. After approval, `confirm_sync` is single-use, expires after five minutes, and is checked against the reviewed plan. The first confirmed pass saves a SHA-256 baseline in the encrypted local vault; later passes copy one-sided changes instead of choosing a winner by clock time. Conflicting files stay manual by default, with per-path `local`, `remote`, `skip` or `archive` choices and general `prefer_local`, `prefer_remote` or `skip` policies. Overwritten originals are retained on the receiving endpoint under `.dsh-sync-backups/<run>/replaced/`; archives go under `archived/`.
- **Multi-host batches and background jobs**: `hosts` or `tag` selects multiple independent pairs, with `{host}` naming a separate local directory for each and `concurrency` controlling parallelism. A single batch confirmation is issued only when every host previews successfully and no conflict remains unresolved. Each host keeps its own encrypted summaries and optional text ancestors; files are never relayed between hosts. Read-only preview and approved apply can run through the host job registry as `run_in_background: true`; `job_output` exposes progress, plans and final results, and `job_kill` cancels an active job. A later host failure or cancellation does not roll back already synchronized hosts.
- **Opt-in three-way merge for UTF-8 text**: `conflict: "merge_text"` saves eligible common text in the encrypted local vault and compares both sides against that ancestor. Non-overlapping line edits are proposed as `merge` and written to both endpoints only after confirmation. Both pre-merge originals are retained in the receiver-side backups. Overlapping or ambiguous edits, repeated-line ambiguity, missing text ancestors, one-sided deletion, binary or NUL content and oversized inputs remain manual; no conflict markers are written. Limits are 64 KiB and 2,000 lines per file, 1 MiB of text per pair, 64 merge attempts per pass and 16 MiB of total history, with the last 8 MiB reserved for digests.

### Changed

- **rsync compatibility without `--mkpath`**: new `rsyncMkpath` configuration can require `--mkpath`, force compatibility mode, or leave the default automatic fallback. Only explicit unsupported-option failures may trigger a retry; confirmed mirrors use their reviewed mode. Native Windows targets remain unsupported, and the reserved `.dsh-sync-backups/` root is excluded from one-way recursive operations.
- **More frequent upload estimates**: when live preview is enabled, upload progress may start sampling after roughly 250 ms, with the first 12 samples about 250 ms apart and later samples about once per second. Final summaries are preserved even when no intermediate sample was possible. Small or fast transfers can still have no intermediate estimate, and the copy or optional digest result remains authoritative.
- **Clearer recovery and authentication guidance**: pending-key rotation is called out on the host list and confirmation text explicitly warns that the old key may still grant access. Extended SSH authentication failures now provide mode-specific guidance for keyboard-interactive, FIDO2 and GSSAPI. Sync history is omitted from vault exports and removed when a host is deleted or its connection identity changes.

### Verification

- **Host-free regression:** on 2026-12-27, `npm test` passed all **17 groups, 1003 checks, 0 failures** on the local Windows 10 host. The eleven changed or added JavaScript files passed `node --check`, and the changed files passed the repository's secret-hygiene patterns. No new offline unit group was added for the three new bidirectional modules; they were exercised against the real hosts below.
- **Real-target synchronization suite:** `test/live-2.8.0.mjs` passed **75 assertions with 0 failures** (`SUMMARY 75 passed, 0 failed`, exit code 0). It ran an isolated vault on local Windows 10 against two authorized CentOS 7.9 endpoints using MSYS2 rsync 3.5.2 locally and each endpoint's stock `/usr/bin/rsync` 3.1.2. The suite removed its temporary remote trees and local work directory. Together with the host-free suite, **1,078 passing checks** were counted for this round.
- **Bidirectional sync, encryption and merge:** verified preview-only behavior before approval, one-use confirmation replay refusal, independent encrypted baselines and text ancestors, no plaintext path or text in the vault at rest, one-sided uploads/downloads, exact merged UTF-8/LF bytes on both ends, receiver-side originals for both sides in separate per-run backup batches, and a second merge after reloading the plugin from the same encrypted vault. Overlapping tail edits and edited binary data issued no code, left working copies and ancestors untouched and completed only after explicit per-file `local`/`remote` choices. The binary case reported no text baseline. Tests also confirmed replaced-file backup placement for manual overrides and that only eligible final text advances into the ancestor store.
- **Background and multi-host behavior:** observed registered background preview and apply jobs through `job_output`, including live inventory progress, and verified that `job_kill` produced a terminal killed state with no approved remote file, no baseline advance and an intact local source. Two distinct CentOS hosts were selected by tag, blocked as a whole when one host had an unresolved conflict, applied by explicit host list, and verified for independent histories, no cross-host leakage, one-use batch confirmation, and concurrent independent text merges. A mixed CentOS plus native Windows batch issued no batch code and changed neither CentOS host. Native Windows bidirectional preview was explicitly rejected; its background request registered a job that failed closed with the same POSIX/rsync requirement.
- **Scope and residual limits:** the Windows VM was exercised as a native rsync-unsupported target and via the local Windows host; bidirectional POSIX endpoints were the two CentOS VMs. This round did not repeat the older 2.7.0 authentication, FTP, upload-progress sampling or key-lifecycle live probes, and did not separately live-test the three `rsyncMkpath` settings or automatic retry after `--mkpath` rejection. No completed merge can guarantee semantic correctness of application logic, and background jobs depend on the current host process.
- **Distribution status:** the GitHub release is published with the packed tarball and SHA-256 checksums. **npm publication is deferred at the maintainer's request because interactive 2FA is required**; this release does not claim an npm version or registry success.

## [2.7.0] - 2026-12-26

### Added

- **rsync transfers and one-way directory sync**: `ssh_transfer` accepts `method: "rsync"` for block-delta uploads and downloads, recursive sync, excludes, checksum-based change detection, conflict policies, bandwidth limits, retries and single-host background jobs. Preview mode leaves the destination unchanged; mirror deletion requires a single-use confirmation for a reviewed plan.
- **Additional SSH host authentication**: keyboard-interactive / OTP, FIDO2 security-key / agent (`fido`) and GSSAPI / Kerberos (`gssapi`) join password, key and agent authentication. These modes enforce strict host-key checking and ignore external SSH configuration. Keyboard-interactive is direct-only and needs either manual terminal login or a trusted local Askpass helper bound to the alias and endpoint. FIDO2 accepts only OpenSSH SK Ed25519 and SK ECDSA keys; GSSAPI uses an existing ticket with credential delegation disabled.
- **Remote size estimates for single-file uploads**: `upload_progress: true` samples the destination file size through at most one additional SSH session per attempt and reports estimated percentage, average rate and ETA after the first second. Sampling is unavailable for interactive authentication and Windows targets use PowerShell. Copy completion and optional digest verification remain authoritative.
- **Recovering an interrupted key rotation**: pending cleanup survives a failed replacement or interrupted revocation. Settings can verify again and finish cleanup using the new key, or explicitly dismiss the reminder after checking remote access. Changing the host endpoint or login is refused while cleanup is pending.

### Fixed

- **Windows rsync transport selection**: when `sshExecutable` is unset and `rsyncExecutable` is an absolute path, the paired `ssh.exe` from the same runtime is selected automatically instead of mixing MSYS2/Cygwin rsync with Windows system OpenSSH. Missing siblings produce an actionable error, and an explicit `sshExecutable` is always respected.
- **Unsupported rsync flatten option**: recursive sync rejects `flatten` even when set to `true`; directory sync always transfers contents. The directory restriction is explicit rather than relying on a truthiness check.
- **Portable POSIX verification**: SHA-256 verification and resume accept `sha256sum` or `shasum -a 256`; prefix checks also report missing `wc`/`head` tools distinctly. Key authorization updates use `flock` when available and a unique work directory otherwise. SFTP agent/FIDO2/GSSAPI authentication uses non-interactive mode.

### Verification

- **Release test totals:** On 2026-12-26 the local Windows regression passed **1003 checks in 17 groups** with 0 failures, including 71 new `rsync-unit` checks. Authorized VM runs contributed 20 matrix passes and 71 Windows 10 baseline checks; the new real-target probes added 107 counted passes (rsync 36, upload progress 13, additional authentication 10, key lifecycle 48). Across these runs, **1201 passing checks were counted with 0 failures**. Compatibility-only failures and uncounted observations are excluded.
- **rsync on real targets:** MSYS2 rsync 3.5.2 on the local Windows 10 host transferred with rsync 3.5.2 on the CentOS 7.9 VM. Uploads and downloads verified nested paths and binary digests; incremental uploads sent only changed files; default and checksum change detection, conflict policies, excludes, upload mirror preview and single-use deletion confirmation, and an interrupted throttled upload resumed from `.dsh-rsync-partial/` were exercised. The stock CentOS rsync 3.1.2 rejected `--mkpath` with an actionable error and no SCP fallback; the native Windows 10 target had no POSIX rsync and was explicitly rejected. The temporary 3.5.2 build used for validation was removed and CentOS restored to its stock package. These results establish the tested 3.5.2 pair, not a minimum version for every POSIX distribution.
- **Upload size estimates:** Throttled 128 MiB + 37 B uploads returned monotonic intermediate remote-size samples on both targets (20 on CentOS, 18 on Windows 10), with estimated percentage, average rate and ETA; independent checks confirmed both final lengths. A separate 100% progress line was not captured, and untrottled exploratory runs could produce sparse samples or none at all. These are opt-in estimates, not a delivery guarantee: use the copy result and optional digest for confirmation.
- **Additional authentication:** The stock CentOS sshd on port 22 had keyboard-interactive disabled and was left unchanged. A temporary isolated sshd on port 2222, using the same binary, host keys and PAM stack, passed real keyboard-interactive prompts with a test-only local Askpass helper. FIDO2 security-key hardware, a production OTP service and a Kerberos environment were not available; those modes were covered by automated option, policy and negative-validation checks only.
- **Key lifecycle on real authorization records:** With an isolated vault against CentOS, the release checks exercised key generation and deployment, rotation, forced interruption with pending cleanup, verified retry, explicit dismissal and revocation. Login success or refusal matched the active credentials, and password access remained available. The original `authorized_keys` was then restored and its bytes, SHA-256, size, owner and mode checked. Local private keys remained stored after revocation and dismissal. Keep an independent working backup login before rotating or revoking keys.
- **Other scope:** An earlier isolated WSL2 Ubuntu 22.04 check also verified automatic sibling rsync/ssh selection without an explicit `sshExecutable` (MSYS2 3.5.2 / Ubuntu 3.2.7) and a checksum-matching throttled upload. FTP / FTPS changes, browser click-through of Settings, manual OTP terminal interaction and download-direction mirror deletion were not re-exercised in this release run.

## [2.6.0] - 2026-12-26

### Added

- **Vault protection and lifecycle**: cross-process vault locking; master-password changes re-encrypt the data key; optional full encrypted backups carry hosts, sites, encrypted keys, trust and paused tunnel definitions. Migrated tunnels start paused.
- **Connection and terminal interoperability**: OpenSSH user certificate paths, manual terminal challenges, settings metadata in opt-in audit logs, `curlExecutable` for FTP / FTPS, and actionable TLS session reuse guidance.
- **Batch probes and verified resume**: `ssh_probe` accepts an alias list or tag selector. Resumed SSH copies verify SHA-256 by default with an explicit `verify: false` opt-out.
- **Reliable transfers and multi-host operations**: batch SSH transfers, prefix validation before resuming a partial file, download rate and ETA reporting, and PowerShell SHA-256 verification on Windows `cmd` targets.
- **Persistent tunnel identity**: tunnels keep the same ID after resume and reload. Operation audit can be enabled or disabled in Settings, filtered and exported as JSONL, and includes tunnel lifecycle events.
- **Key lifecycle and portable configuration**: newly generated keys remain manageable across restarts, with POSIX rotation and revocation plus sanitized OpenSSH connection export. The README documents plaintext upload boundaries, the audit and key-management scope, and querying the active tunnel ID after resume.

### Fixed

- **CI regression on clean checkouts**: the host-free suite now runs on `windows-latest`, matching the Windows-only plugin, instead of failing on unsupported DPAPI / cmd paths on Ubuntu.
- **Self-contained VM-control compatibility tests**: discovery is tested with a generated 1.x contract fixture instead of an untracked sibling checkout, and path expectations are native to the runner. This fixes the `vm-control-compat` crash that had affected CI since 2.4.0 and 2.5.1.

### Verification

- `npm run test:live:matrix` exercises authorized, pre-trusted `centos` and `win10` test VMs with a temporary vault and randomized files.
- On 2026-12-26, the local Windows 10 x64 regression passed 932 checks in 16 groups with 0 failures. All 8 `npm run test:loopback` scenario groups passed (`ssh2` was installed only in a separate temporary directory, adding no project dependency). The real Windows 10 x64 plus CentOS 7 VM matrix passed 20/20.
- The Windows 10 host used Windows PowerShell 5.1 and Win32-OpenSSH 7.7. Deployment after restart, preserved access after a failed replacement, rotation and revocation used an isolated vault and simulated authorization records without modifying a real server's `authorized_keys`.
- Real OTP, enterprise CA, FTPS session reuse and click-by-click DSH desktop interaction were not exercised. Uploads have no continuous remote percentage or ETA; `cmd` targets have no native hash backend, native Chinese output depends on their OEM code page, and SFTP-only targets cannot run remote verification.
## [2.5.1] - 2026-12-24

This release adds the SSH workflow capabilities below on top of the FTP / FTPS / SFTP site support from 2.5.0. Both feature sets are documented in full in this section and the 2.5.0 entry below.

### Added (SSH workflow enhancements)

- **Multi-host batch execution**: `ssh_run` now accepts a `hosts` array or a `tag` selector (up to 64 targets, `concurrency` 1–8, default 4). Duplicates are removed, results are reported per host in input order, and one host failing does not abort the rest. Batch runs are foreground-only.
- **Jump hosts**: a saved host can reference another vault alias through `jump`, up to 8 hops with cycle detection. `ssh_run`, `ssh_probe`, `ssh_transfer` and `ssh_tunnel` all authenticate hop by hop through the same ProxyCommand helper; passwords stay in askpass and never reach argv.
- **Remote and dynamic forwarding, plus persistence**: `ssh_tunnel` adds `-R` remote forwards and a `-D` loopback SOCKS5 proxy alongside `-L`. Reverse forwards preflight `AllowTcpForwarding` and `GatewayPorts`. `persist: true` stores a definition in the vault and restores it after reload or unlock; `stop` removes it. `list` now shows uptime and reconnect counts.
- **Transfer reliability**: `ssh_transfer` gains `verify` (single-file SHA-256 comparison on POSIX and PowerShell), `resume` (non-sudo single file via `sftp` `reput`/`reget`), `limit_kbps`, `retries` (0–3, transient transport errors only) and `run_in_background`. `ftp` also supports resume, rate limiting and retries, and downloads accept `expected_sha256`.
- **Live foreground preview**: `ssh_run` / `ssh_transfer` / `ssh_probe` / `ftp` emit incremental output while running; `POST /ssh-vault/progress` returns the latest 16,384 characters (discarded immediately on completion, no history retained), and the terminal card polls it.
- **Explicit `agent` authentication**: `authType` accepts `agent`, `password` or `key` in tools, the settings API and the settings form. Switching to `agent` clears any stored password, private key path, key passphrase and `credentialRef`.
- **Host keys and fingerprints**: new `known` / `scan` / `trust` / `forget` actions on `ssh_hosts` list stored fingerprints, compare live `ssh-keyscan` results, and require `confirm` plus the exact SHA-256 fingerprint to trust or remove a key. `trust`/`forget` keep hashed `known_hosts` storage and preserve unrelated lines. Per-host `hostKeyPolicy: "strict"` refuses unknown or changed keys; `accept-new` remains the default.
- **Key generation and deployment**: the settings `manageKey` action and the settings page generate passphrase-protected ed25519 or rsa-3072 keys under the vault `keys/` directory with hardened ACLs. After fingerprint confirmation, the public key is idempotently appended to a POSIX host's `authorized_keys`, permissions are corrected to 700/600 and key login is verified with the new key; the saved host authentication is left unchanged.
- **Standalone interactive terminal**: with `localTerminal: true`, the settings page can launch a separate Windows `ssh -tt` console window (not embedded; the user owns the window, and locking the vault does not close open windows).
- **Master password, idle lock and encrypted backup**: passphrase-protected vaults support `POST /ssh-vault/unlock`, `lock`, `lockState` and `idleLockMs` idle auto-lock (clearing in-memory keys and tunnels). `backup` encrypts host and site records under a separate password with AES-256-GCM; `restore` authenticates first, merges atomically, rejects alias conflicts as a whole and does not restore tunnels or include private key files / `known_hosts`.
- **Optional operation audit**: with `audit: true`, metadata is appended to `<vault dir>/audit/audit.jsonl` (tool, alias, action, owner, duration, exit code and status; rotates to `.1` at 1 MiB) without command output or passwords. `ssh_hosts action=audit` returns the latest 50 entries (optionally filtered by alias).
- **Per-host connection options and search**: new `connectTimeoutSec`, `serverAliveInterval`, `serverAliveCountMax` and `compression` fields; `ssh_hosts list` filters by `tag` / `query`; the settings page has a host search box.
- **OpenSSH config import**: `importConfig` previews and then imports plain `Host` entries with safe fields such as `HostName` / `User` / `Port` / `JumpHost`. Wildcard blocks (`Host *`) and entries containing executable directives such as `ProxyCommand` are skipped. Imported hosts default to `agent` authentication and no password is written.
- New modules: `lib/hosts.js` (option and jump-chain validation), `lib/identity.js` (known_hosts and key management), `lib/jump.js` (ProxyCommand hop helper), `lib/operations.js` (batch, audit, live preview), `lib/transfer.js` (resume/retry/verify validation) and `lib/terminal.js` (standalone terminal). `test/features.mjs` covers the offline behaviour; `test/ssh-loopback.mjs` is an optional loopback integration test that needs `ssh2` installed separately.

## [2.5.0] - 2026-11-26


### Added

- **FTP / FTPS / SFTP site support**: the vault gains a `sites` table protected by the same AES-256-GCM ciphertext as the SSH hosts, with a separate alias namespace — one machine's SFTP endpoint and its SSH record can share a name. Two new model-facing tools:
  - `ftp_sites`: `list` / `show` / `add` / `update` / `remove`, covering `ftp` (cleartext), `ftps` (explicit or implicit TLS) and `sftp`, plus an optional `rootPath` for relative paths, `caCert`, and `insecure` (self-signed labs only).
  - `ftp`: `list` / `stat` / `download` / `upload` / `delete` / `mkdir` / `rmdir` / `rename` / `chmod`, with a `files` array for batch transfers (each item fails independently and is reported separately).
- Transport selection: FTP and FTPS go through the system curl with **every variable parameter — password and URL included — passed on stdin as a config file**, so argv only ever holds `-K -` and the password never shows up in the process table. SFTP reuses the OpenSSH `sftp.exe`, the vault `known_hosts`, and the existing askpass mechanism, so the batch script contains no credentials either.
- Failure classification aimed at repair rather than description: TLS handshake, rejected login, missing path, blocked passive port range and insufficient permission each get their own actionable advice. curl's numeric error codes are matched before any message text, so a localized system cannot skew the verdict.
- New `lib/ftp.js` (protocol engine) and `lib/locales/ftp.js` (bilingual messages); the conversation gains an `ftp` terminal card.

### Added (settings UI)

- **A new FTP sites section in Settings → SSH Connections**: the site list, add / edit / delete and "Test connection", rendered separately from the host list. The form shows fields per protocol (`ftp` keeps the basics; `ftps` adds the mode selector, a CA certificate path and "skip certificate verification"; `sftp` adds key authentication with key upload).
- Four new settings actions: `saveSite`, `removeSite`, `revealSite` and `testSite`; the `list` response now carries a `sites` field (older clients can ignore it — the shape is otherwise unchanged).
- "Test connection" performs a real connection and **lists the directory** rather than merely handshaking: a misconfigured chroot, a wrong `rootPath` or a blocked passive port range all show up immediately, and a failure reuses the tool-side category attribution (auth / path / TLS …).
- Sites are not health-checked automatically: every check is a real handshake (plus TLS for FTPS), so auto-checking would be slow and would leave a trail of login records on the server. The dot reflects only what was tested during this session.

### Changed

- `client.js` registers one more `tool.call.toolview` key, `ftp`, rendered as the same terminal card as the SSH tools.

### Notes

- Cleartext `ftp://` sends both the password and the file contents unencrypted; `ftp_sites` warns when such a site is saved. Prefer TLS or SFTP when the server supports them.
- FTP has no recursive transfer of its own, so `recursive` only takes effect on `protocol=sftp` sites; other protocols refuse up front instead of appearing to succeed.
- A real-target run (CentOS 7.9 + vsftpd 3.0.2 + OpenSSH 7.4, `npm run test:live:ftp`, 53 checks) surfaced two defects that no offline test could catch:
  - **`sftp -b` is incompatible with password authentication.** Passing `-b` makes sftp add `BatchMode=yes` to the underlying ssh, and `BatchMode=yes` disables every interactive prompt — which is exactly the mechanism askpass uses to hand over a password. Password-authenticated SFTP sites therefore always failed with `Permission denied`. The fix puts `-o BatchMode=no` before `-b`, since ssh honours the first setting it sees.
  - **curl resolves FTP URL paths relative to the login directory.** `/a/b` is walked segment by segment from the login directory, so absolute paths returned 550. The fix sends `quote = "CWD /"` first, pinning the base to the server root.
- Two further findings are server configuration, documented under Known limitations: vsftpd without `pam_service_name` looks for `/etc/pam.d/ftp` (CentOS ships only `vsftpd`, so every account gets 530); and the default `require_ssl_reuse=YES` makes Windows Schannel curl fail the data channel with 522.
- Four new test files:`test/ftp-unit.mjs` (97 checks on parameters, URLs, escaping and classification), `test/ftp-e2e.mjs` (23 checks that drive a real curl against a built-in minimal FTP server), `test/ftp-host.mjs` (34 checks on `ftp_sites` against a real vault, including masking), `test/live-ftp.mjs` (53 checks against a real CentOS target covering SFTP, FTP and FTPS end to end), `test/live-settings-site.mjs` (33 checks driving the settings API against a real vault and a real FTP server), and `test/client-render.mjs` (16 checks that actually call the settings component and assert on the element tree).

## [2.4.0] - 2026-11-15

### Added

- **A compatibility layer for `dsh-vm-control`**: it recognizes the VM plugin in the same directory (or through `vmControl.dir` / `DSH_VM_CONTROL_DIR`) and checks its package name, `>=1.0.0 <2.0.0` version range, ESM shape, `engines.node`, and entry exports (`name` / `apply` / `inject: ['tools']`) — but **never activates** it. No `vm_*` tool, `/vm-control` route or `/vm` command is registered, so loading both plugins cannot collide and the load order does not matter.
- Two new settings actions, `POST /ssh-vault/vmStatus` and `POST /ssh-vault/vmImport`: the first reports discovery, contract problems and service availability; the second writes a VM's SSH access details into the vault under a field whitelist.
- Import conflict semantics: `reuse` (default: refuse and offer candidate aliases), `suffix` (avoid the clash automatically), `overwrite` (requires `confirm: true` and does not inherit the old record's sudo password, credential reference or bind address). Re-importing the same VM (`vmx`) updates it; importing it under a new alias returns `already-imported`.
- A "VM integration" row in the settings page showing the recognition state with a "Re-check" button, so installing the VM plugin needs no DSH restart.
- Missing optional services (`webServer` / `commands` / `settings`) are reported as hints only; several copies of the same plugin produce a `duplicate-install` warning that names the copy actually in use.

### Changed

- The `list` response gains an additive `vmControl` field (compatibility state); every existing field and shape is unchanged.

### Notes

- A compatibility failure only affects `vmStatus` / `vmImport`: the tools, `/hosts`, the settings page and the existing `/ssh-vault/save` are unaffected; `vmControl: false` turns the layer off entirely.

## [2.3.0] - 2026-11-13

### Added

- **An error log you can switch on and off**: a new “Error log” card at the bottom of the settings page. It is **off by default**; once enabled, tool failures, `/hosts` command exceptions, tunnel events and vault/settings warnings are written to `<vault>/logs/diagnostics.log` with their source and stack. The file rotates to `.1` past 512 KiB, and anything shaped like `password=…` is replaced by `***` before it lands on disk. The switch itself lives in `diagnostics.json` beside it, so a restart does not silently turn logging back off. The same card opens the log folder, clears the log, and shows the last 40 entries. `logging: true` or `logging: { enabled, dir, maxBytes }` sets the same thing from configuration.
- Four new settings-route actions: `/ssh-vault/diagnostics`, `setDiagnostics`, `clearDiagnostics`, `openLogs`.

### Changed

- The plugin no longer writes to the host logger unconditionally: all of its logging goes through the switch above, and nothing at all is written while it is off.

### Fixed

- **POSIX commands no longer put the command text in the remote argv**: the old `bash --norc -c '<command>'` made every `pkill -f` / `pgrep -f` / `ps aux | grep <word>` pattern match the shell carrying the command, killing the session (the symptom was no output plus exit code `-1`). The remote invocation is now the fixed `bash --norc -c 'eval "$(cat)"'`; the script arrives over stdin and is evaluated inside that shell, so the command text never appears in argv — and there is no temp file to leak or clean up. `sudoMode: "prime"` passwords, which used to travel in that argv too, no longer do.
- **A real session kill is still diagnosed**: killing sshd, restarting it or bouncing the network still produces `[exit code: -1]` with the raw `0xFFFFFFFF` value named and a connection-layer classification; the old "`pkill -f` may have killed itself" warning was removed because it is no longer true.
- **Timeouts and cancellations now label their output as incomplete**: the result starts with a localised `⚠ 输出不完整 / INCOMPLETE OUTPUT` notice, keeps the partial output, and is classified as `timeout` instead of a generic failure. This prevents a half-finished listing (for example a partially printed version table) from being read as a complete result.
- **`detach` no longer puts the command text in argv**: the detached command is base64-decoded into a 0600 command file under `/tmp` and executed from that file; the fixed `setsid sh -c` wrapper only sees the file path.

## [2.2.0] - 2026-11-07

### Added

- **`ssh_run`'s `workdir`**: run the command in a remote directory on POSIX and PowerShell targets. A `cd` or `Set-Location` is inserted into the same script; with `sudo` it happens **inside** the elevated context, so root-only directories work. A failed `cd` aborts the command instead of silently running in the login directory. cmd targets reject it with an explanation: Windows sshd wraps the command in another `cmd.exe /c "..."` layer, which tears the quotes out of a quoted `cd`.
- **`ssh_transfer`'s `flatten`** (default `true`): recursive copies move the source directory's **contents** into the target. Uploading `src/` to an existing `/root/app` now lands in `/root/app/*` instead of `/root/app/src/*`; downloads behave the same way, so the `cp -f src/* . && rm -rf src` cleanup is no longer needed. `flatten: false` keeps raw scp nesting.
- **Self-kill diagnosis**: a command that kills its own SSH session (for example `pkill -f` matching the shell that carries the command text) is now explained. Negative local exit codes render as `[exit code: -1]` instead of `[exit code: 4294967295]`, the raw `0xFFFFFFFF` value is named, the failure is classified as connection-layer, and the empty-output case gets a dedicated explanation with `pkill -x` / script-file advice. Commands containing `pkill -f` / `killall -f` also get a warning before they run.
- `test/live-tools.mjs`: a live regression for the model-facing tools (`ssh_run` / `ssh_transfer`) that executes the real tool definitions against a vault host; `npm run test:live:tools`.

### Changed

- **Truncated output keeps head and tail**: the in-memory excerpt is split between the beginning and the end of the stream, the omitted character count is printed in the middle, and the full stream is still written under `outputs/` with its absolute path. The output-saved note now reports characters, not bytes.
- **A `flatten` value without `recursive: true` fails loudly** instead of silently transferring a single file.

### Fixed

- **Windows exit codes were printed unsigned**: a remote `-1` surfaced as `4294967295`. Exit codes are normalised to signed 32-bit values everywhere, and the terminal card's status parser accepts negative codes.

## [2.1.1] - 2026-11-01

### Fixed

- **The cmd invocation was wrong (pre-existing defect)**: `cmd.exe /Q` enters interactive mode, mixing the Windows banner and the `DESKTOP-xxx C:\...>` prompt into stdout and corrupting every structured output. It now runs as `cmd.exe /Q /D /C <script>` — `/D` disables AutoRun, `/Q` disables echo, and the script travels as an argument instead of over stdin.
- **CRLF output made probe facts vanish silently**: `^##key##(.*)$` never matched on Windows targets, because the JS regex `.` does not match `\r` while cmd and PowerShell emit CRLF. Newlines are normalized before parsing; the helper moved to `lib/ssh.js` and is exported so the behaviour is pinned by unit tests.
- **`command_array` produced a wrong command on non-POSIX targets**: per-element single quoting is a POSIX rule; cmd does not accept single quotes and PowerShell treats `'x'` as a string literal. It is now rejected at the entry point with a hint to use the `command` string.

### Added

- **One host can declare several terminals (comma-separated)**: the `shell` field accepts values like `powershell,cmd` straight from the Settings form. Each call selects one with the new `shell` parameter (`ssh_run`, `ssh_probe`, `ssh_transfer` and `ssh_tunnel` all honour it) and defaults to the first; an explicitly requested shell that was not declared fails loudly instead of silently falling back — cmd and PowerShell share no syntax, so a silent fallback only produces harder-to-diagnose failures.
- `test/live-windows.mjs`: a full live regression against win10 (**68 cases**) covering PowerShell common commands and multi-line syntax, cmd common commands, exit codes, CJK and encoding, output truncation, timeout partial output, probe facts, the `command_array` rejection, multi-shell selection, and file upload/download. Adds `npm run test:live:windows`.
- The Linux side was re-verified as well: the POSIX `bash --norc -c` default wrapper, `command_array`, LF probe-fact parsing, `loginShell` and CJK output all behave unchanged.

### Known limitations

- **The command line on a cmd target cannot contain non-ASCII characters**: cmd parses the command line ssh hands it using the **system code page**, and `chcp 65001` only affects output produced afterwards, so CJK text in the command itself is already folded to `?` before it runs. Use a PowerShell target for CJK, or encode the payload as ASCII (PowerShell's `-EncodedCommand`).

## [2.1.0] - 2026-11-01

### Added

- **`ssh_tunnel` tool**: maintains local port forwards (`ssh -L`) with `start` / `list` / `stop`. Before opening a tunnel it reads the remote `sshd -T` policy and, when `AllowTcpForwarding no`, hands back a paste-ready per-user snippet (`Match User` + `AllowTcpForwarding local`) plus the `PermitOpen` explanation instead of making the caller hit `administratively prohibited`. Includes local port precheck, drop events, exponential-backoff reconnect, and cleanup on plugin unload. Adds `lib/tunnel.js` and `test/tunnel-unit.mjs` (133 assertions)
- **`ssh_run`'s `command_array`**: pass program and arguments as an array; each element is quoted so the remote shell performs no word splitting, globbing or variable expansion
- **`ssh_run`'s `login_shell`**: opt into a login shell (`bash -lc`); the default is the non-login `bash --norc -c`
- **`ssh_transfer`'s `sudo` / `normalize_eol` / `mode` / `owner` / `preserve_mode`**: move root-only files (remote staging plus cleanup), convert CRLF to LF before upload (binaries skipped), set remote permissions and ownership
- **`ssh_probe` records host metadata**: sudo capability, sshd forwarding policy, common tools, disk and memory, reused by `ssh_run`'s automatic sudo choice and by `ssh_tunnel`'s precheck; `ssh_hosts show` displays the summary
- **Error categories and large output on disk**: failures carry a category label (connection / auth / sudo / remote command / truncated); past the cap the full stream is written under `outputs/` in the vault directory and the absolute path is attached

### Changed

- **POSIX targets now use explicit shell wrapping**: `bash --norc -c '<command>'`. The command is parsed exactly once by bash and is no longer reinterpreted by the remote login shell (fish/zsh); `remoteShell` in the result states the actual form. `--norc` suppresses the stderr noise produced when RHEL/CentOS bash sources `~/.bashrc` inside an SSH session
- **`sudo` went from a single "prime" step to three forms**: `wrap` (`sudo -n bash -c '...'`), `script` (a temporary script executed as root, safe for heredocs, pipelines, background jobs and multi-line flows; the password reaches `sudo -S` through a base64 pipe and is invisible to both command lines and the remote `ps`), and `prime` (the previous behaviour, kept for compatibility). `sudo: true` picks automatically; `sudo_mode` forces one
- **sudo failure attribution**: distinguishes a needed password, not being in sudoers, and having no sudo, each with its fix
- **`ssh_transfer`'s sudo download now chowns the staged file to the connection account**: `$(id -un)` used to evaluate to root inside the root script, leaving a 600 root:root staging file that the following scp could not open
- **scp's `remote open: Permission denied` is no longer misreported as "wrong account or password"**

### Fixed

- The backticks in `buildDetachScript`'s hint line were executed by the remote shell as command substitution (actually creating the `.done` file and eating the hint text)
- `sudo -S` read the base64-decoded password without a trailing newline, so sudo 1.8.23 (CentOS 7) reported `sudo: no password was provided` and failed
- The RHEL/CentOS bash `SSH_SOURCE_BASHRC` patch added a `~/.bashrc` error line to the stderr of every command, which could derail failure diagnosis

### Documentation

- Both READMEs describe the contracts above and record that the Windows OpenSSH client does not support `ControlMaster` / `ControlPersist` (observed as `getsockname failed: Not a socket`), so connections cannot be reused



## [2.0.0] - 2026-10-25

### Removed

- **Linux and macOS support is gone — by declaration and by code.** The vault data key relies on
  Windows DPAPI and the `SSH_ASKPASS` helper is a Windows `.cmd`; off Windows the previous code
  silently wrote the data key to `key.json` as plaintext. That is a security downgrade, not support.
  The package now declares `os: ["win32"]`, so installation is rejected elsewhere, and both
  `apply()` and the `Vault` constructor refuse to run.

### Changed

- **Everything says Windows only**: `package.json` description and `meta`, `locale/{en,zh}.json`,
  the marketplace entry, and both READMEs (overview, requirements, limitations, FAQ).
- The new `lib/platform.js` owns the supported-platform list, friendly platform names, and the
  refusal message; `test/platform.mjs` pins the declaration to `package.json`.
- `test/host-apply.mjs` exercises the refusal path when the suite runs on a non-Windows host.
- Regression cover for the settings-route fence: the settings-API suite checks 401/403 bodies and
  no-store headers, that rejection happens **before** method and body handling, that a rejected
  request never writes to the vault, and that the integration wiring passes the host `connection`
  service through (`test/vault-api.mjs`, `test/host-apply.mjs`). 321 tests total.
- The marketplace entry points at the v2.0.0 tarball.

### Fixed

- **The README promised Linux/macOS while the implementation could only degrade there.** The
  documentation/code mismatch is closed in the honest direction: no plaintext fallback exists on
  any platform, and unsupported platforms fail loudly at install and at load.
- **The settings routes now cross the Host Connection trust fence.** Every `/ssh-vault/*` request
  first asks `ctx.connection.requestRejection(req)` — the same Host/Origin check and browser-
  session authentication used by `/api` — before it looks at the method, the body or the vault.
  Rejected requests get `401`/`403` and cannot read host data, trigger a probe, or even learn
  whether an action exists. A vault-and-credential endpoint should not rely solely on the
  surrounding server, as the review pointed out.
- **Re-uploading a private key for an existing host no longer fails on Windows.** The previous
  upload's copy is hardened with `icacls` into a user-read-only ACL, which also denies the write
  needed to overwrite it. The save path now resets the file's ACL (`icacls /reset` on Windows,
  chmod 0600 elsewhere) before rewriting, so the second upload lands.

## [1.15.0] - 2026-10-24

### Added

- **The plugin follows the DSH interface language.** With DSH switched to English, the
  Settings page, the `/` menu entries, the in-conversation SSH cards, `/hosts` results,
  transport diagnostics and Settings-API errors are English too; switching back changes them
  immediately, with no page reload or restart.
  - The Client half registers an `ssh-vault` dictionary with the host's locale service, so
    slot-rendered copy tracks the active locale.
  - The Host half reads `locale.preference` from the host settings document (the value the
    language picker persists) and follows `settings/document-updated`; `Accept-Language` is
    used only when no explicit preference exists.
  - Model-facing definitions — tool names, descriptions and parameter schemas — stay in
    English, because they are part of the model interface rather than the UI.
- `test/i18n.mjs`, `test/host-apply.mjs` and `test/client-smoke.mjs` cover dictionary
  completeness (placeholder parity, no untranslated English entries), the host activation and
  locale-switch path, and the client slot/dictionary wiring.

### Changed

- Host-side copy moved into `lib/i18n.js` plus `lib/locales/ssh.js`; the Chinese values are
  byte-for-byte the previous strings, so existing behaviour and tests are unchanged.
- **`/hosts` is re-registered only when the interface language changes.** The command's
  `description` and `input.hint` are static strings captured at registration; timers never
  touch the definition (that was the historical cause of a composer losing its command
  context mid-typing), but a locale switch is a deliberate Settings action with no command
  being typed, so replacing the definition there is safe.
- The `/hosts` hint now says that pressing Enter again lists the hosts, which makes the
  two-step menu-pick behaviour explicit.

### Fixed

- **A bare `/hosts` no longer appears to hang.** On a cold health cache the command used to
  probe every host sequentially with the 15s settings timeout, so five unreachable hosts meant
  up to 75 seconds of no visible result — and the result then landed above a message the user
  had sent in the meantime. Probes now run in parallel with a 4s budget for the list form.
- **`/hosts` results are visible before the first message.** DSH classifies a transcript
  containing only command rows as an inactive view, so in a brand-new conversation the command
  ran and logged its result but nothing rendered; the cards only appeared (above the new
  message) once the first prompt was sent. The plugin now mirrors those command nodes —
  including the running state — in the composer dock while the session is still blank, and
  steps aside as soon as the transcript has real content.

## [1.14.2] - 2026-10-19

### Fixed

- **PowerShell error output is plain text again.** -OutputFormat Text governs stdout only:
  powershell.exe still serialized the error stream as CLIXML onto stderr and echoed the
  entire script back as error context, burying real messages under XML. The script now merges
  the error stream into stdout itself and flattens each ErrorRecord to a single
  [error] … line, with Out-String -Stream keeping object and table output intact.

## [1.14.1] - 2026-10-19

### Fixed

- **PowerShell no longer floods stderr with CLIXML.** Once the script moved to
  `-EncodedCommand`, PowerShell serialized its progress stream into CLIXML and wrote that to
  stderr, burying real errors under a wall of XML. The script now sets
  `\Continue = 'SilentlyContinue'` and the invocation passes -OutputFormat Text.

## [1.14.0] - 2026-10-19

### Fixed

- **Multi-line PowerShell no longer fails silently.** `-Command -` reads stdin line by line,
  so a here-string (`@'…'@`) or a `foreach (…) {…}` block was split apart mid-parse. The
  resulting syntax errors did not come back as a non-zero exit, so the caller was told the
  command had run when it had not. PowerShell targets now receive the whole script through
  `-EncodedCommand` (Base64 UTF-16LE) and are parsed in one pass; `[Console]::OutputEncoding`
  is fixed at the head of the script so non-ASCII output stays readable.
- **`ssh_transfer` no longer misattributes a broken connection.** The path hint fired even
  when the transfer died on a connection reset, sending diagnosis toward the wrong layer.
- **Account lock is now a named cause.** Windows OpenSSH disconnects a locked account outright
  instead of returning `Permission denied`, so "port open, banner fine, still cannot connect"
  previously pointed only at firewalls. It now names account lock as a candidate and says how
  to check it (`net user` on Windows, `faillock` on Linux).

### Added

- **Connections to the same host are serialised.** Every call opens a fresh SSH connection; a
  burst of them, especially concurrent `scp`, trips sshd's connection limits and accumulates
  failed-auth counters toward an account lock. Background jobs stay outside the queue so a
  long task cannot block that host for everything else.
- `ssh_transfer` creates the local parent directory before a download.
- A warning before commands that change account state or lockout policy, since locking the
  management account also kills key-based login.

### Changed

- `shellArgv` takes the script and returns `-EncodedCommand` for PowerShell; POSIX and `cmd`
  targets still receive their script over stdin.

## [1.13.0] - 2026-10-17

### Added

- **`/hosts` distinguishes commands from prose.** Text after the semicolon that reads as
  natural language is no longer executed as shell; the command stops and hands the sentence
  back to the conversation, because command output never reaches the model.
- `scripts/dhcp-reserve-kali.ps1`, an idempotent helper that pins a VM's MAC to a fixed
  address in VMware's DHCP configuration.

### Changed

- **Documentation rewritten.** Both READMEs are now reference documents rather than a
  narrative of the build-out, with badges, a Mermaid data-flow diagram, and sections for
  architecture, extension points, lifecycle, limits and the security boundary.
- **English is the primary language for every top-level document.** `CHANGELOG`,
  `CONTRIBUTING` and `SECURITY` used to carry Chinese in the unsuffixed `.md` with English in
  an `.en.md`; all three now match the README convention — bare name is English, the
  translation carries the `.zh-CN` suffix.

## [1.12.3] - 2026-10-17

### Fixed

- The section label in a `/hosts` card is centred, instead of lining up with a failure badge
  on the right.

## [1.12.2] - 2026-10-17

### Fixed

- **Each `/hosts` card lights its own status.** Both cards previously read one flag derived
  from the whole command, so a reachable host with a failing command turned the connectivity
  card red as well.

## [1.12.1] - 2026-10-17

### Added

- `/hosts` output splits into two cards: reachability and command execution.

## [1.12.0] - 2026-10-17

### Added

- **The text after the semicolon is executed on every reachable host.** `/hosts kali; apt
  update` probes kali and then runs the command there. A command starting with `sudo` primes
  the sudo cache from the vault first, so a non-interactive session does not wait for a
  password until the timeout.

## [1.11.1] - 2026-10-17

### Fixed

- The full-width comma `，` separates host aliases, alongside the ASCII one.

## [1.11.0] - 2026-10-17

### Added

- **A connection can be renamed from the settings form.** Credentials, private-key path,
  note and tags move with it. The host writes the new record before removing the old one, so
  a failure in between leaves a duplicate rather than a lost configuration.

## [1.10.1] - 2026-10-17

### Changed

- The `/hosts` output is plain text again, and a single dot in the card header carries the
  outcome. Emoji circles duplicated what that dot already said, and read worse.

## [1.10.0] - 2026-10-17

### Added

- **`/hosts` has its own terminal row**, taken from the `conversation.chat.commandview` slot.
  The generic command card folded its output into an unstyled `<pre>` and hid it behind a
  disclosure.
- The full-width semicolon `；` ends the argument list, alongside the ASCII one.

## [1.9.6] - 2026-10-17

### Changed

- `/hosts` output uses coloured dots rather than check, cross and question marks, which read
  as verdicts instead of status.

## [1.9.5] - 2026-10-17

### Fixed

- **Arguments are parsed as comma-separated aliases ending at a semicolon.** Splitting on
  whitespace turned every word after the alias into a host lookup, so a trailing note
  produced several failed lookups and repeated the same error.
- Unknown aliases are resolved against the vault first and reported once, instead of being
  folded in with real connection failures.

## [1.9.4] - 2026-10-17

### Changed

- **The `/ssh` command is now `/hosts`.** The composer is a Lexical editor whose plain text
  nodes are subject to browser spellcheck; `ssh` is not a dictionary word and got underlined,
  while `hosts` is.

## [1.9.3] - 2026-10-17

### Fixed

- **The command is registered once and never re-registered.** Re-registering disposes the
  current definition, and the composer holds it while the user types arguments — swapping it
  out broke input (backspace stopped working) and needed a UI restart.

## [1.9.2] - 2026-10-17

### Fixed

- **The health dot follows every test.** The card's "Test connection" button updated only the
  detail area and never the dot, so a successful test left it red; editing a connection did
  not re-test it either, because the automatic sweep keyed off the alias list, which a change
  of address does not alter.

## [1.9.1] - 2026-10-17

### Fixed

- **The settings probe times out at 15 seconds, not 8.** A probe really connects over SSH, and
  a host that is up without a listening `sshd` burns the whole window in TCP connect.
- A timeout is reported as a timeout, naming the two likely causes (port closed, address
  changed) instead of surfacing as a bare `(no output)` that looks like a plugin failure.

## [1.9.0] - 2026-10-17

### Added

- The `/ssh` input hint lists the hosts that answered the last health check, and running it
  with no arguments prints the hosts split into online and offline.

## [1.8.0] - 2026-10-17

### Added

- **Each connection is probed when its card appears**, and the card carries a status dot:
  grey before the check, yellow while it runs, green on success, red on failure. Checks run
  serially so a batch of concurrent SSH connections cannot pile onto one unreachable host.

## [1.7.1] - 2026-10-17

### Fixed

- The terminal header shows the exit status. A non-zero remote exit is a normal return for
  these tools rather than an error, so a failed command looked identical to a successful one.

## [1.7.0] - 2026-10-17

### Added

- **SSH tool calls render as a scrollable terminal in the conversation**, registered on
  `tool.call.toolview` for `ssh_run`, `ssh_probe` and `ssh_transfer`. None of those key names
  were occupied, so nothing shipped is shadowed.

## [1.6.9] - 2026-10-17

### Fixed

- Tool output falls back to a `console`-fenced code block. `presentCall` / `presentResult` —
  the documented terminal-card hooks — turned out to have no consumer anywhere in the
  installed tree, so they cannot be the sole presentation path.

## [1.6.8] - 2026-10-17

### Added

- `presentCall` / `presentResult` hooks on the three terminal-style tools. See 1.6.9 and
  1.7.0: these hooks have no consumer in this DSH version, and real presentation arrived
  through a slot.

## [1.6.7] - 2026-10-17

### Added

- **Uploaded private keys are restricted and pre-checked.** The browser inspects the chosen
  file before uploading anything and rejects a public key, a PuTTY `.ppk`, a file without a
  PEM header, or an implausibly large file. The host requires an actual PEM header instead of
  merely containing the words `PRIVATE KEY`.
- The key form gained a passphrase field, for a key that is itself encrypted.

## [1.6.6] - 2026-10-17

### Fixed

- The result of "Open in file manager" is reported beside the button. The failure message used
  to appear only at the top of the page, so pressing the button looked like it did nothing.

## [1.6.5] - 2026-10-17

### Fixed

- The edit form expands under its own card instead of at the top of the page, which used to
  push the card being edited out of view.

## [1.6.4] - 2026-10-17

### Added

- The vault path sits on its own line with an "Open in file manager" button, backed by an
  `openVault` route that accepts no path argument at all — it can only open the plugin's own
  vault directory.

## [1.6.3] - 2026-10-17

### Fixed

- The vault metadata line no longer wraps at its full-width separators.
- The plugin version is read per request rather than cached, so a client-only change cannot
  leave the displayed version one release behind.

## [1.6.2] - 2026-10-17

### Fixed

- **The settings route is registered at `/ssh-vault` without a trailing slash.**
  `kind: 'prefix'` matches the registered path or that path plus a slash, so registering
  `/ssh-vault/` meant `/ssh-vault/list` matched neither and every request fell through to the
  fallback handler.

## [1.6.1] - 2026-10-17

### Fixed

- Secondary buttons use the host's own button tokens. The earlier version guessed at token
  semantics and produced light-on-light buttons in the dark theme.

## [1.6.0] - 2026-10-17

### Added

- **Connection management in Settings**: list, add, edit and delete hosts, with password or
  private-key authentication and a one-click connection test. A password entered there travels
  in a same-origin POST body and never enters the session log.
- **The `/ssh` command**: list hosts, or probe one or several by alias.
- `test/vault-api.mjs`, pinning the settings API's validation, masking and response shape.

## [1.5.0] - 2026-10-16

### Added

- Encrypted SSH host vault: AES-256-GCM with the data key protected by DPAPI on Windows or
  derived from a master passphrase via scrypt elsewhere.
- Model-facing tools `ssh_hosts`, `ssh_run`, `ssh_transfer` and `ssh_probe`, all addressing
  hosts by alias only.
- Background job support for commands that outlive one tool call.
- A private `known_hosts` inside the vault directory with `HashKnownHosts` enabled, so the
  user's `~/.ssh` is never touched.
- Offline password entry through `scripts/set-secret.mjs`.

### Security

- A password reaches the local ssh client only through `SSH_ASKPASS`, and a remote `sudo` is
  primed over stdin; neither appears on a command line or in a process list.
