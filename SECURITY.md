# Security Policy

**English** | [简体中文](SECURITY.zh-CN.md)

## Reporting a vulnerability

Please do **not** open a public issue. Use **Security → Report a vulnerability** on the GitHub repository and
include reproduction steps and impact. Confirmed reports are fixed as quickly as possible and credited in the
CHANGELOG.

## What this plugin protects

In one sentence: it protects **credentials at rest**, not a machine that has already been compromised.

| Protected | Not protected |
| --- | --- |
| Address, port, account, and password are stored as AES-256-GCM ciphertext | A malicious process already running as the current Windows user |
| The data key is bound to the current user by Windows DPAPI; another machine or user cannot decrypt it | A password you typed into the conversation — that enters the session log |
| The password reaches `ssh` through an askpass environment variable, never a command line or the remote `ps` | The remote host's own logs, auditing, and process environment |
| Host names in `known_hosts` are hashed, so addresses are not written in the clear | Anything that happens after the target is fully controlled |
| Private keys are validated on entry (`.pub`, PPK and non-key files are rejected) | The permissions on the key file itself — that is the operating system's job |

## VM and SSH Vault trust boundary

VM Control passes only public suggestions and opaque inventory identifiers to Vault. Only Vault handles credentials. Linked hosts skip automatic login probes. Integration never runs guest commands and always uses strict host-key checking for terminal sessions.

First trust is available only for an unchanged endpoint. Verify the SHA256 fingerprint independently on the VM console. After a DHCP change, review both addresses, port and identity. Only a matching old key without conflicts allows migration. Approval expires after two minutes and works once. Vault rechecks the VM, address source, fingerprint and record revision. It keeps the old pin, adds the matching key and clears the previous endpoint’s remote folder mappings, sync baselines and probe cache. Different keys, missing old trust, occupied targets and pending key rotation block migration.

## Known trade-offs

- **Windows only, by construction.** The data key depends on Windows DPAPI and the askpass helper is a
  Windows `.cmd`; there is no non-Windows key store, and the plugin refuses to load elsewhere instead of
  falling back to a plaintext key file.
- **`credentialRef` points at a plaintext file.** `%DSH_HOME%\.credentials.yaml` is not encrypted. It buys
  "no password in the conversation", not "encrypted at rest". To get both, use the offline entry channel
  `scripts/set-secret.mjs`.
- **The remote host keeps artifacts.** `detach` and background tasks write log files under `/tmp`
  (`.dsh-ssh-*.log`) that may contain command output. Judge the target's accessibility accordingly and clean
  up after the task.
- The default `accept-new` trusts first contact. Set `hostKeyPolicy: "strict"` before connecting and verify the SHA256 fingerprint independently before confirming trust. Scanning requires direct access.
- Live previews and final output can contain sensitive data. Default backups include saved passwords. Full backups also contain managed private keys and host trust. Store the password separately. Changing the master password does not revoke prior backups or data keys.
- **A timeout is not a stop.** When the local client is interrupted the remote command may still be running.
  The plugin says so explicitly; prefer `detach` where the conditions allow.

## Dependency surface

Zero runtime dependencies. It only drives the system OpenSSH client (`ssh` / `scp`).
