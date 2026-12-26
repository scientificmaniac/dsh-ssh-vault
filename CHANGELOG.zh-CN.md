# 变更记录

[English](CHANGELOG.md) | **简体中文**

本文件记录所有值得注意的变更，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [2.8.0] - 2026-12-27

### 新增

- **双向目录同步**：`ssh_transfer` 支持 `method: "rsync"`、`direction: "bidirectional"` 与 `recursive: true`。只读的 `dry_run` 预览会列上传、下载、合并、归档及冲突；确认后的 `confirm_sync` 限用一次、五分钟过期，并与审阅过的计划核对。首次确认会在本机加密保险库保存 SHA-256 摘要基线；后续按内容比较，只传播单端修改，不按系统时钟决定覆盖方向。冲突默认人工处理，支持逐路径 `local`、`remote`、`skip`、`archive`，也可统一用 `prefer_local`、`prefer_remote` 或 `skip`。被覆盖的原件留在接收端 `.dsh-sync-backups/<批次>/replaced/`，主动归档的进入 `archived/`。
- **多主机批次与后台任务**：可用 `hosts` 或 `tag` 选择多个相互独立的配对，`{host}` 为每台指定独立本地目录，`concurrency` 控制并发。只有全部主机预览成功且没有未决冲突才签发一个整批确认码。每台维护自己的加密摘要及可选文本祖先，主机之间不转发文件。只读预览与获批执行均可用 `run_in_background: true` 注册为宿主后台任务；`job_output` 查看进度、计划与最终结果，`job_kill` 取消进行中的任务。某台后续失败或取消不回滚已同步的其他主机。
- **可选 UTF-8 文本三方合并**：`conflict: "merge_text"` 在本机加密保险库保存符合条件的共同文本，再分别比较两端相对该祖先的改动。不重叠的逐行修改在预览中列为 `merge`，确认后才写入双方，并在两端接收侧备份保留合并前原件。修改重叠或位置有歧义、重复行产生歧义、缺少文本祖先、单端删除、二进制或 NUL 内容、超过限制时仍留人工处理；不写入冲突标记。限制为每文件 64 KiB、2,000 行，每对目录 1 MiB 文本，每轮最多 64 次合并尝试，总历史 16 MiB，其中后 8 MiB 预留给摘要记录。

### 变更

- **不依赖 `--mkpath` 的 rsync 兼容模式**：新增 `rsyncMkpath` 配置，可强制要求 `--mkpath`、直接使用兼容模式，或保留默认自动回退。只有明确收到不支持该选项的错误才允许重试；已确认的镜像沿用预览时核对的模式。原生 Windows 目标仍不支持，单向递归操作也会排除保留目录 `.dsh-sync-backups/`。
- **更及时的上传估算进度**：开启实时预览时，上传约 250 ms 后即可开始尝试采样，前 12 次约间隔 250 ms，之后约每秒一次。即使没有中间样本，最终结果也会保留复制摘要。小文件或快速传输仍可能没有中间估算，是否送达以复制结果和可选摘要校验为准。
- **更明确的恢复与认证指引**：主机列表会标出待清理的旧密钥，轮换及清除提醒的确认文案明确警告旧密钥仍可能登录。额外 SSH 认证失败时，分别针对 keyboard-interactive、FIDO2 与 GSSAPI 给出排查提示。保险库导出不携带同步历史；删除主机或改变连接身份时会清除该主机的同步历史。

### 验证

- **免主机回归**：2026-12-27 在本机 Windows 10 运行 `npm test`，**17 组、1003 项全部通过，0 失败**。本次修改或新增的 11 个 JavaScript 文件通过 `node --check`，变更文件通过仓库的敏感信息与真实地址扫描模式。本次没有为三个新增双向模块另加免主机单元测试组，主要由下述真机套件覆盖。
- **真机同步专项**：`test/live-2.8.0.mjs` 以 **75 项断言全部通过、0 失败**结束（`SUMMARY 75 passed, 0 failed`，退出码 0）。测试在本机 Windows 10 使用隔离保险库，以 MSYS2 rsync 3.5.2 连接两台经授权的 CentOS 7.9 端点，远端使用各自库存的 `/usr/bin/rsync` 3.1.2；结束后移除了临时远端目录和本地工作目录。连同免主机回归，本轮计入 **1,078 项通过**。
- **双向同步、加密与合并**：验证了确认前预览不写入、确认码重放被拒、各配对基线独立加密保存、仅合格文本进入祖先且静止保险库不暴露明文路径或正文、单端上传与下载、两端 UTF-8/LF 合并结果逐字节一致、每次合并独立备份批次并保留两端合并前原件、重新加载插件后仍能依据持久化祖先完成第二次自动合并。尾行重叠修改与被编辑的二进制文件均不发确认码，保留两端工作副本和原祖先；仅在逐文件显式选择 `local` 或 `remote` 后完成，二进制的冲突原因是缺少文本祖先。还核对了人工选择时接收端 `replaced` 原件的位置，以及只有合格最终文本进入祖先。
- **后台与多主机**：经 `job_output` 观察到真实注册的后台预览、执行及进行中的清单扫描进度；`job_kill` 后任务到达终止状态，获批的新文件未写入、基线未推进、本地源完整。按标签选中两台不同 CentOS，一台有未决冲突时整批被阻断；显式主机列表确认后核对每台独立历史、无跨主机文件泄漏、整批确认码限用一次，以及并发时各自依据自己的祖先自动合并出不同结果。CentOS 与原生 Windows 混合批次不发码，两台 CentOS 均无改动。原生 Windows 的双向预览被明确拒绝，后台请求先注册任务，随后以相同的 POSIX/rsync 要求明确失败。
- **范围和剩余限制**：Windows 虚拟机本轮验证的是原生不支持 rsync 的目标及对本地 Windows 主机的背靠背测试，双向 POSIX 远端是两台 CentOS 虚拟机。本轮未重跑 2.7.0 的额外认证、FTP、上传采样真机探针与密钥生命周期真机项，也未逐项实测三种 `rsyncMkpath` 配置或 `--mkpath` 被拒后的自动重试。自动合并只保证所测文本编辑可无冲突组合，不保证业务语义正确；后台任务依赖当前宿主进程。
- **分发状态**：GitHub 发行版发布打包的 tarball 与 SHA-256 校验文件。**应维护者要求，本轮暂缓 npm 发布，因为需要交互式 2FA 认证**；本文不声明 2.8.0 已上架 npm，也不将镜像或其它渠道记为已验证。

## [2.7.0] - 2026-12-26

### 新增

- **rsync 传输与单向目录同步**：`ssh_transfer` 支持 `method: "rsync"`，可用于块级差分上传与下载、递归同步、排除规则、按校验和检测变化、冲突策略、限速、重试及单机后台任务。预览不会修改目标；镜像删除须先审阅计划，再用一次性确认码执行。
- **更多 SSH 主机认证方式**：在口令、密钥和 agent 之外新增 keyboard-interactive / OTP、FIDO2 安全密钥 / agent（`fido`）与 GSSAPI / Kerberos（`gssapi`）。这些模式强制严格核对主机密钥并忽略外部 SSH 配置。keyboard-interactive 仅限直连，需要手动终端登录，或为确切别名和端点绑定可信的本地 Askpass 程序。FIDO2 只接受 OpenSSH SK Ed25519 和 SK ECDSA 密钥；GSSAPI 使用已有票据并关闭凭据委派。
- **单文件上传的远端大小估算**：`upload_progress: true` 在首次采样延迟后，每次尝试最多通过一个额外 SSH 会话读取目标文件大小，报告估算的百分比、平均速率和预计剩余时间。交互式认证不支持采样，Windows 目标需要 PowerShell。最终以复制是否完成及可选摘要校验为准。
- **中断后的密钥轮换恢复**：替换失败或撤销中断后保留待清理记录。设置页可用新密钥重新验证并完成清理，也可在核实远端访问后明确清除提醒。待清理期间拒绝修改主机的连接端点或登录方式。

### 修复

- **Windows rsync 传输程序选择**：未配置 `sshExecutable` 且 `rsyncExecutable` 为绝对路径时，自动选用同一运行时同目录的 `ssh.exe`，避免把 MSYS2/Cygwin 的 rsync 与 Windows 系统 OpenSSH 混用。同目录缺少 `ssh.exe` 时给出可操作的错误；显式设置的 `sshExecutable` 始终优先。
- **拒绝不支持的 rsync `flatten`**：递归同步即使传入 `flatten: true` 也会拒绝；目录同步始终传输目录内容，不再仅依赖真假值检查。
- **兼容更多 POSIX 环境**：SHA-256 校验与续传同时支持 `sha256sum` 和 `shasum -a 256`，前缀校验也会更明确地提示缺少 `wc` 或 `head`。密钥授权更新优先用 `flock` 串行化，环境不支持时改用唯一工作目录。SFTP 的 agent、FIDO2 与 GSSAPI 认证使用非交互模式。

### 验证

- **发布测试总计**：2026-12-26 本地 Windows 完整回归 **17 组 1003 项通过、0 失败**，其中 `rsync-unit` 新增 71 项，覆盖参数构造、同目录传输程序选择、外部认证选项、远端校验命令、上传大小监控和密钥脚本行为。经授权的虚拟机复测另计入实机矩阵 20 项与 Windows 10 基线 71 项；新增真机专项 107 项（rsync 36、上传进度 13、额外认证 10、密钥生命周期 48）。合计 **1201 项通过、计入项 0 失败**；仅作兼容性对照的失败与不计入的观察不在总数内。
- **rsync 真机验证**：本机 Windows 10 的 MSYS2 rsync 3.5.2 与 CentOS 7.9 虚拟机的 rsync 3.5.2 实际上传、下载，核对嵌套路径和二进制摘要；真正增量上传只传变更文件，验证默认与校验和变更判定、冲突策略、排除规则、上传方向镜像预览和一次性删除确认，以及限速上传中断后的 `.dsh-rsync-partial/` 续传。CentOS 库存 rsync 3.1.2 不识别 `--mkpath`，给出可操作的错误且不回退 SCP；原生 Windows 10 目标没有 POSIX rsync，被明确拒绝。验证用的临时 3.5.2 已移除，CentOS 已恢复库存版本。结果只证明所测两端 3.5.2 可用，不代表所有 POSIX 发行版的默认版本都满足要求。
- **上传估算进度**：限速上传 128 MiB + 37 B 文件时，两端都取得单调递增的真实中间远端大小采样（CentOS 20 个、Windows 10 18 个），含估算百分比、平均速率和 ETA；独立核对确认两端最终长度一致。未单独捕获到 100% 终态进度行，较早不限速探索中采样可能稀疏甚至没有。这是显式启用的估算，不是送达保证；是否成功仍以复制结果和可选摘要校验为准。
- **额外认证方式**：CentOS 原 22 端口的库存 sshd 未启用 keyboard-interactive，本次未改动它。临时隔离的 2222 端口实例沿用同一程序、主机密钥和 PAM 栈，配合仅测试用的本地 Askpass helper，经真实 keyboard-interactive 提示完成正向验证。未具备 FIDO2 安全密钥硬件、生产 OTP 服务或 Kerberos 环境，这些方式只由自动化选项、策略与负向校验覆盖。
- **真实授权记录上的密钥生命周期**：以隔离保险库在 CentOS 上验证生成与部署、轮换、强制中断留下待清理记录、重新验证并完成清理、显式清除提醒及撤销；登录是否成功与当前有效凭据一致，口令访问保留。随后恢复原 `authorized_keys`，核对字节、SHA-256、大小、属主和权限一致。撤销和清除提醒后本地私钥仍保留。「仅清除待办」不撤销密钥；撤销会移除服务器授权，但不会擦除本地私钥。首次轮换或撤销前仍应保留独立可用的备用登录方式。
- **其他范围**：较早的隔离 WSL2 Ubuntu 22.04 验证还覆盖了省略 `sshExecutable` 时自动配对同目录 transport（MSYS2 3.5.2 / Ubuntu 3.2.7），以及摘要一致的限速上传。本轮未复测 FTP / FTPS 变更、浏览器逐项点击设置页、手动 OTP 终端交互或下载方向的镜像删除。

## [2.6.0] - 2026-12-26

### 新增

- **保险库保护与生命周期**：新增本机跨进程保险库锁、主口令修改和可选完整加密备份；备份包含主机、站点、加密密钥、信任记录与暂停的隧道定义。迁移后的隧道默认暂停。
- **连接与终端互操作**：SSH 与 SFTP 支持 OpenSSH 用户证书路径；独立终端支持手动完成验证提示；可选审计记录设置操作元数据；FTP / FTPS 可指定 `curlExecutable`，并针对 TLS 会话复用错误给出可执行的修复建议。
- **批量探测与续传校验**：`ssh_probe` 接受别名列表或标签选择器。SSH 续传默认校验 SHA-256，可用 `verify: false` 显式关闭。
- **可靠传输与多主机操作**：支持 SSH 批量传输；部分文件续传前先校验已有前缀，不匹配时拒绝继续拼接；下载提供速率与预计剩余时间；Windows `cmd` 目标可通过 PowerShell 校验 SHA-256。
- **持久隧道身份**：隧道在恢复和重载后保持同一 ID。操作审计可在设置页开启或关闭、筛选并导出为 JSONL，覆盖包括隧道生命周期在内的事件。
- **密钥生命周期与可移植配置**：新生成的密钥在重启后仍可管理，支持 POSIX 轮换与撤销，并可导出经过清理的 OpenSSH 连接参数。README 说明明文上传的边界、审计与密钥管理范围，以及恢复暂停隧道后如何查询正在运行的隧道 ID。

### 修复

- **干净检出上的 CI 回归**：免主机回归改为在 `windows-latest` 上运行，与该插件仅支持 Windows 的事实一致，不再因 Ubuntu 不支持 DPAPI、cmd 等路径而失败。
- **自包含的 VM-control 兼容测试**：发现逻辑改用临时生成的 1.x 契约样本验证，不再依赖未入库的旁路仓库；路径断言使用运行平台的原生形式。修复了自 2.4.0 和 2.5.1 起影响 CI 的 `vm-control-compat` 崩溃。

### 验证

- `npm run test:live:matrix` 仅用于已授权并预先信任的 `centos`、`win10` 测试虚拟机，使用临时保险库与随机测试文件。
- 2026-12-26 本地 Windows 10 x64 回归共 16 组 932 项通过、0 失败；`npm run test:loopback` 的 8 组场景全部通过（`ssh2` 仅装在独立临时目录，不增加项目依赖）；真实 Windows 10 x64 与 CentOS 7 虚拟机联合矩阵 20/20 通过。
- Windows 10 主机使用 Windows PowerShell 5.1 与 Win32-OpenSSH 7.7。密钥跨重启部署、替换失败后保留旧授权、轮换与撤销均在隔离保险库中结合模拟授权记录验证，未修改真实服务器的 `authorized_keys`。
- 未实测真实 OTP、企业 CA、FTPS 会话复用或 DSH 桌面逐项点击。上传没有连续的远端进度百分比或 ETA；`cmd` 目标没有原生哈希后端，原生中文输出受其 OEM 代码页限制；仅开放 SFTP 的目标无法执行远端校验。
## [2.5.1] - 2026-12-24

本版在 2.5.0 的 FTP / FTPS / SFTP 站点支持之上，补齐以下 SSH 工作流能力；两部分完整说明分别列于本节与下方的 2.5.0 条目。

### 新增（SSH 工作流增强）

- **多主机批量执行**：`ssh_run` 可用 `hosts` 数组或按 `tag` 选择目标，单次最多 64 台，`concurrency` 1–8（默认 4）。结果去重、按输入顺序逐台分段报告，单台失败不影响其余主机；批量仅前台执行。
- **跳板机 / 代理链**：主机新增 `jump` 字段，引用保险库中另一台主机的别名，最多 8 跳并自动检测循环；`ssh_run`、`ssh_probe`、`ssh_transfer` 与 `ssh_tunnel` 都经同一 ProxyCommand 辅助进程逐跳认证，口令仍经 askpass，不进入命令行。
- **三类端口转发与持久化**：`ssh_tunnel` 在 `-L` 之外新增 `-R` 远程转发与 `-D` 本机回环 SOCKS5；`-R` 开前校验 `AllowTcpForwarding` 与 `GatewayPorts`。`persist: true` 把定义保存进保险库，插件重载或解锁后自动恢复，`stop` 会删除定义；`list` 增加运行时长与重连次数。
- **传输可靠性**：`ssh_transfer` 新增 `verify`（单文件 SHA-256 比对，支持 POSIX 与 PowerShell）、`resume`（非 sudo 单文件经 `sftp` 的 `reput`/`reget` 续传）、`limit_kbps`、`retries`（0–3，仅瞬时传输错误重试）与 `run_in_background`；`ftp` 同样支持续传、限速与重试，下载可传 `expected_sha256` 校验。
- **前台流式预览**：`ssh_run` / `ssh_transfer` / `ssh_probe` / `ftp` 执行期间产生增量输出，设置接口 `POST /ssh-vault/progress` 可读取最近 16,384 个字符（结束后立即失效，不保留历史）；对话内终端卡片定时读取。
- **显式 `agent` 认证**：`ssh_hosts` 的 `authType` 支持 `agent`、`password`、`key`，可在工具、设置接口与设置页三选一；切到 `agent` 会清除已存口令、私钥路径、私钥口令与 `credentialRef`；新增显式选择后此前「无法改回 agent」的问题消失。
- **主机密钥与指纹管理**：`ssh_hosts` 新增 `known` / `scan` / `trust` / `forget` 动作：列出已知指纹、用 `ssh-keyscan` 比对实时指纹、要求 `confirm` 与精确 SHA-256 指纹确认信任或移除；`forget`/`trust` 保持 `known_hosts` 哈希存储并保留无关行。主机新增 `hostKeyPolicy: "strict"`（只信任既有条目，缺失或变化即拒绝；默认仍 `accept-new`）。
- **密钥生成与部署**：设置接口 `manageKey` 与设置页可生成 ed25519 或 rsa-3072 口令保护密钥（写入保险库 `keys/` 并收紧 ACL），设置页确认指纹后把公钥幂等追加到 POSIX 主机的 `authorized_keys`、修正 700/600 权限并用新密钥验证登录；完成后主机已保存认证不变。
- **独立交互终端**：配置 `localTerminal: true` 后，设置页可打开独立的 Windows `ssh -tt` 控制台窗口（不内嵌；关闭窗口由用户负责，锁库不会自动关闭已打开窗口）。
- **主口令、空闲锁定与加密备份**：`keyProtection: "passphrase"` 的保险库支持 `POST /ssh-vault/unlock`、`lock`、`lockState` 与 `idleLockMs` 空闲自动锁定（锁定时清理内存密钥与隧道）；`backup` 以独立口令用 AES-256-GCM 加密封装主机与站点记录，`restore` 先验证再合并，别名冲突整体拒绝且不恢复隧道、不包含私钥文件与 `known_hosts`。
- **可选操作审计**：`audit: true` 时把元数据写入 `<保险库目录>/audit/audit.jsonl`（工具、别名、动作、操作者、耗时、退出码、状态，超 1 MiB 轮转 `.1`），不含命令输出与口令；`ssh_hosts action=audit` 返回最近 50 条（可按别名过滤）。
- **主机级连接参数与检索**：新增 `connectTimeoutSec`、`serverAliveInterval`、`serverAliveCountMax`、`compression`；`ssh_hosts list` 支持 `tag` / `query` 过滤；设置页可搜索主机。
- **OpenSSH 配置导入**：设置接口 `importConfig` 可先预览再导入普通 `Host` 条目（含 `HostName` / `User` / `Port` / `JumpHost` 等安全字段映射；`Host *` 等通配与含 `ProxyCommand` 等可执行指令的条目被跳过），导入默认使用 `agent` 认证且不写入任何口令。
- 新增模块：`lib/hosts.js`（参数与跳板链校验）、`lib/identity.js`（known_hosts 与密钥管理）、`lib/jump.js`（ProxyCommand 跳板辅助）、`lib/operations.js`（批量、审计、流式预览）、`lib/transfer.js`（续传/重试/校验校验器）、`lib/terminal.js`（独立终端）；`test/features.mjs` 覆盖上述离线能力，`test/ssh-loopback.mjs` 为可选的本机回环集成测试（需另行安装 `ssh2`）。

## [2.5.0] - 2026-11-26


### 新增

- **FTP / FTPS / SFTP 站点支持**：保险库新增 `sites` 表，凭据与 SSH 主机同一份 AES-256-GCM 密文保护，别名空间互不干扰——同一台机器的 SFTP 端点和它的 SSH 记录可以用同一个名字。新增两个模型工具：
  - `ftp_sites`：`list` / `show` / `add` / `update` / `remove`，支持三种协议（`ftp` 明文、`ftps` 显式或隐式 TLS、`sftp`），可选 `rootPath` 作为相对路径的基准、`caCert` 指定 CA、`insecure` 关闭证书校验（仅自签实验环境）。
  - `ftp`：`list` / `stat` / `download` / `upload` / `delete` / `mkdir` / `rmdir` / `rename` / `chmod`，上传下载支持 `files` 数组批量执行（每项独立失败、逐条报告结果）。
- 传输层选择：FTP 与 FTPS 交给系统 curl，**所有会变的参数（含口令与 URL）都经 stdin 以配置文件形式传入**，argv 里只有 `-K -`，因此口令不会出现在进程表里；SFTP 复用 OpenSSH 的 `sftp.exe`、保险库的 `known_hosts` 与既有的 askpass 方案，批处理脚本里不含任何凭据。
- 失败分类细化到「该改什么」：TLS 握手、登录被拒、路径不存在、被动模式端口被封、权限不足分别给出可执行的修复方向；curl 的数值错误码优先于文案匹配，以免受系统语言影响。
- 新增 `lib/ftp.js`（协议引擎）与 `lib/locales/ftp.js`（双语文案），对话内新增 `ftp` 终端卡片。

### 新增（设置界面）

- **「设置 → SSH 连接」新增 FTP 站点分区**：站点列表、添加 / 编辑 / 删除、「测试连接」，与主机列表分开渲染。表单按协议显示字段（`ftp` 只有基本项；`ftps` 多出模式选择、CA 证书与「跳过证书校验」；`sftp` 多出密钥认证与私钥上传）。
- 设置接口新增四个动作：`saveSite` / `removeSite` / `revealSite` / `testSite`；`list` 的响应附带 `sites` 字段（老客户端忽略它即可，形状不变）。
- 「测试连接」真连一次并**列一次目录**，而不是只握手：chroot 配错、`rootPath` 写错、被动端口段被封都会因此直接暴露；失败时沿用工具侧的类别归因（认证 / 路径 / TLS …）。
- 站点不自动体检：每次测试都要真握手（FTPS 还要走 TLS），自动体检既慢又会在服务器上留下成串登录记录。圆点只反映本次会话手动测过的结论。

### 变更

- `client.js` 的 `tool.call.toolview` 多注册一个 `ftp` key，渲染与 SSH 工具相同的终端卡片。

### 说明

- 明文 `ftp://` 会以明文传输口令与内容，`ftp_sites` 在保存此类站点时给出提示；能上 TLS 或 SFTP 时优先用后两者。
- FTP 协议本身没有递归传输，`recursive` 只在 `protocol=sftp` 的站点上生效，其余协议会提前拒绝而不是「传完却没传」。
- 真实靶场验证（CentOS 7.9 + vsftpd 3.0.2 + OpenSSH 7.4，`npm run test:live:ftp`，53 项）暴露并修掉两个只有实机才现形的问题：
  - **`sftp -b` 与口令认证不兼容。** 给了 `-b` 之后 sftp 会给底层 ssh 补 `BatchMode=yes`，而 `BatchMode=yes` 关掉一切交互式提示——askpass 正是靠「假装交互式提示」交口令的，于是口令认证的 SFTP 站点必定 `Permission denied`。修法是把 `-o BatchMode=no` 放在 `-b` 之前（ssh 选项先设置者生效）。
  - **curl 的 FTP 路径是相对登录目录的。** URL 里的 `/a/b` 会被逐段 `CWD`，从登录目录算起，绝对路径因此 550。修法是每次调用先 `quote = "CWD /"`，把基准点挪到服务器根。
- 另有两条属服务端配置，已写进 README「已知限制」：vsftpd 的 `pam_service_name` 缺省会找 `/etc/pam.d/ftp`（CentOS 只有 `vsftpd`，导致所有账号 530）；`require_ssl_reuse=YES`（默认）会让 Windows Schannel 的 curl 在数据通道收到 522。
- `test/ftp-unit.mjs`（97 项，参数/URL/转义/分类）、`test/ftp-e2e.mjs`（23 项，内置最小 FTP 服务端真跑 curl）、`test/ftp-host.mjs`（34 项，`ftp_sites` 在真保险库上的增删改查与脱敏）、`test/live-ftp.mjs`（53 项，真实 CentOS 靶场上 SFTP/FTP/FTPS 全链路）、`test/live-settings-site.mjs`（33 项，设置接口打真保险库并真连 FTP 服务器）、`test/client-render.mjs`（16 项，真正调用设置页组件并断言元素树）。

## [2.4.0] - 2026-11-15

### 新增

- **与 `dsh-vm-control` 的兼容层**：识别同目录（或 `vmControl.dir` / `DSH_VM_CONTROL_DIR`）下的虚拟机插件，校验包名、版本区间（`>=1.0.0 <2.0.0`）、ESM 形态、`engines.node` 与入口导出（`name` / `apply` / `inject: ['tools']`），但**不激活**它——不注册 `vm_*` 工具、`/vm-control` 路由或 `/vm` 命令，因此宿主同时加载两者不会撞名，加载顺序也无关。
- 新增设置接口 `POST /ssh-vault/vmStatus` 与 `POST /ssh-vault/vmImport`：前者返回发现结果、契约问题与服务可用性，后者按白名单字段把虚拟机的 SSH 接入写进保险库。
- 导入的冲突语义：`reuse`（默认，拒绝并给出候选别名）、`suffix`（自动避让）、`overwrite`（需 `confirm: true`，且不继承旧记录的 sudo 口令 / 凭据引用 / 绑定地址）；同一台虚拟机（`vmx`）重复导入是更新，换别名会得到 `already-imported`。
- 设置页新增「虚拟机联动」一行，显示识别状态并可「重新检查」；装完虚拟机插件无需重启 DSH。
- 可选服务（`webServer` / `commands` / `settings`）缺失时只做提示；同一插件出现多份副本时给出 `duplicate-install` 警告并列出实际使用的那一份。

### 变更

- `list` 响应新增附加字段 `vmControl`（兼容状态）；原有字段与形状不变。

### 说明

- 兼容层失败只影响 `vmStatus` / `vmImport`：工具、`/hosts`、设置页与原来的 `/ssh-vault/save` 均不受影响；`vmControl: false` 可完全关闭。

## [2.3.0] - 2026-11-13

### 新增

- **可开关的错误日志**：设置页底部新增「错误日志」卡片，**默认关闭**。打开后，工具失败、`/hosts` 命令异常、隧道事件，以及保险库与设置接口的告警都会写进 `<保险库目录>/logs/diagnostics.log`，带来源与堆栈；文件超过 512 KiB 轮转为 `.1`，`password=…` 之类的口令字段在落盘前就被替换成 `***`。开关状态保存在同目录的 `diagnostics.json`，重启后不会被悄悄关掉。同一张卡片还能打开日志目录、清空日志、查看最近 40 条记录。配置里用 `logging: true` 或 `logging: { enabled, dir, maxBytes }` 也能达到同样效果。
- 设置接口新增四个动作：`/ssh-vault/diagnostics`、`setDiagnostics`、`clearDiagnostics`、`openLogs`。

### 变更

- 插件不再无条件写宿主 logger：所有日志都经过上面的开关，关闭时一条都不写。

### 修复

- **POSIX 命令不再把命令文本放进远端 argv**：旧实现 `bash --norc -c '<command>'` 会让 `pkill -f` / `pgrep -f` / `ps aux | grep <词>` 的模式串匹配到承载命令的 shell，把会话杀掉（表现是无输出 + 退出码 `-1`）。现在远端 argv 只有固定的 `bash --norc -c 'eval "$(cat)"'`，脚本经 stdin 传入并在该 shell 里 eval，命令文本不再出现在 argv 里，也没有临时文件需要清理。`sudoMode: "prime"` 的口令过去也会随脚本进入 argv，现在同样不会。
- **真正的会话终止仍会被诊断**：杀掉 sshd、重启 sshd 或网络时仍得到 `[exit code: -1]`，标明原始值 `0xFFFFFFFF` 并归入连接层；原先「`pkill -f` 可能杀了自己」的提示已删除，因为前提不再成立。
- **超时/取消会明确标注输出不完整**：结果第一行是本地化的 `⚠ 输出不完整 / INCOMPLETE OUTPUT`，部分输出照常保留，类别单独归为「执行超时」而不是普通失败。这样半截输出（例如只打印到一半的版本表）不会被当成完整结果。
- **`detach` 不再把命令文本放进 argv**：被脱离的命令先 base64 解码到 `/tmp` 下 0600 的命令文件再执行；固定的 `setsid sh -c` 包装只看到文件路径。

## [2.2.0] - 2026-11-07

### 新增

- **`ssh_run` 的 `workdir`**：在远端目录里执行命令（POSIX 与 PowerShell 目标）。`cd` 或 `Set-Location` 并进同一段脚本；用 `sudo` 时先提权再进入目录，root-only 目录也能进。`cd` 失败会直接终止命令，不会悄悄落到登录目录里执行。cmd 目标会明确拒绝：Windows sshd 会把命令再包一层 `cmd.exe /c "..."`，带引号的 `cd` 会被拆开。
- **`ssh_transfer` 的 `flatten`**（默认 `true`）：目录复制按**内容**语义——把源目录的内容放进目标目录，目标已存在就合并。上传 `src/` 到已存在的 `/root/app` 现在落在 `/root/app/*` 而不是 `/root/app/src/*`；下载同理，不用再 `cp -f src/* . && rm -rf src` 收拾。传 `flatten: false` 保留 scp 原本的嵌套语义。
- **会话自伤诊断**：命令杀死自己的 SSH 会话（例如 `pkill -f` 的模式串匹配到承载命令的 shell）时不再只留一个费解的数字。负的本地退出码渲染为 `[exit code: -1]` 而不是 `[exit code: 4294967295]`，并标明原始值 `0xFFFFFFFF`、归入连接层；「无输出」的情况另有专门说明与 `pkill -x` / 改用脚本文件两条改法。命令里出现 `pkill -f` / `killall -f` 时，执行前还会先提醒一次。
- `test/live-tools.mjs`：面向模型工具（`ssh_run` / `ssh_transfer`）的真机回归，直接执行真实的工具定义；`npm run test:live:tools`。

### 变更

- **截断改为保留头尾**：内存里的摘录一半给开头、一半给结尾，正文中间标出省略了多少字符；完整内容仍写进 `outputs/` 并附绝对路径。落盘说明里的单位从「字节」改为「字符」。
- **`flatten` 与 `recursive` 不匹配时明确报错**，不再静默地只传一个文件。

### 修复

- **Windows 退出码按无符号显示**：远端 `-1` 会显示成 `4294967295`。现在统一归一化为有符号 32 位；终端卡片的状态解析也接受负退出码。

## [2.1.1] - 2026-11-01

### 修复

- **cmd 目标的调用方式错误（既有缺陷）**：`cmd.exe /Q` 会进入交互模式，Windows banner 与 `DESKTOP-xxx C:\...>` 提示符混进 stdout，把结构化输出全部污染。改为 `cmd.exe /Q /D /C <script>`——`/D` 关 AutoRun、`/Q` 关回显，脚本作为参数传入，不再依赖 stdin。
- **CRLF 输出让探测 facts 静默丢失**：`^##key##(.*)$` 在 Windows 目标上永远匹配不上，因为 JS 正则的 `.` **不匹配 `\r`**，而 cmd / PowerShell 的输出是 CRLF。解析前先归一化换行；该函数已移到 `lib/ssh.js` 并导出，便于单测固定行为。
- **`command_array` 在非 POSIX 目标上会产出错误命令**：逐元素单引号化是 POSIX 规则，cmd 不认单引号、PowerShell 会把 `'x'` 当成字符串字面量。现在在入口直接报错，并提示改用 `command` 字符串。

### 新增

- **同一主机可声明多个终端（逗号分隔）**：`shell` 字段接受 `powershell,cmd` 这种多值写法，设置界面里直接填即可。每次调用可用 `shell` 参数选择其中一个（`ssh_run` / `ssh_probe` / `ssh_transfer` / `ssh_tunnel` 都支持），省略时用第一个；显式指定未声明的 shell 会明确报错而不是静默回落——cmd 与 PowerShell 的语法没有交集，静默回落只会产生更难查的失败。
- `test/live-windows.mjs`：win10 真实环境全量回归（**68 项**），覆盖 PowerShell 常用命令与多行语法、cmd 常用命令、退出码、中文与编码、超长截断、超时保留输出、探测 facts、`command_array` 拒绝、多 shell 选择、文件上传/下载。新增 `npm run test:live:windows`。
- 顺带回归了 Linux：POSIX 路径的默认 `bash --norc -c` 包装、`command_array`、LF 下的 facts 解析、`loginShell`、中文输出均保持原样。

### 已知限制

- **cmd 目标的命令行不能含非 ASCII 字符**：ssh 传来的命令行由 cmd 按**系统代码页**解析，`chcp 65001` 只影响它之后的输出，命令行里的中文在解析阶段就已折成 `?`。需要中文时请用 PowerShell 目标，或把载荷编码成 ASCII（PowerShell 的 `-EncodedCommand` 即是）。

## [2.1.0] - 2026-11-01

### 新增

- **`ssh_tunnel` 工具**：维护本地端口转发（`ssh -L`），含 `start` / `list` / `stop`。开隧道**之前**先读远端 `sshd -T`，`AllowTcpForwarding no` 时直接给出按用户放行（`Match User` + `AllowTcpForwarding local`）的可粘贴片段与 `PermitOpen` 说明，而不是让调用方撞上 `administratively prohibited`。含本地端口占用预检、断线事件、指数退避重连，插件卸载时自动清理。新增 `lib/tunnel.js` 与 `test/tunnel-unit.mjs`（133 项）
- **`ssh_run` 的 `command_array`**：以数组传程序与参数，逐元素引号化，远端 shell 不做分词、通配或变量展开
- **`ssh_run` 的 `login_shell`**：显式选择登录 shell（`bash -lc`）；默认是非登录的 `bash --norc -c`
- **`ssh_transfer` 的 `sudo` / `normalize_eol` / `mode` / `owner` / `preserve_mode`**：读写 root-only 文件（远端临时文件中转 + 自动清理）、上传前 CRLF→LF（二进制自动跳过）、设置远端权限与属主
- **`ssh_probe` 写入主机元数据**：sudo 能力、sshd 转发策略、常用工具、磁盘内存，供 `ssh_run` 的 sudo 自动选择与 `ssh_tunnel` 的预检复用；`ssh_hosts show` 会显示这份摘要
- **错误分类与大输出落盘**：失败时附类别标签（连接 / 认证 / sudo / 远端命令 / 截断）；输出超限时完整内容写进保险库目录下的 `outputs/`，响应里给出绝对路径

### 变更

- **POSIX 目标改为显式 shell 包装**：`bash --norc -c '<command>'`。命令固定由 bash 解析一次，不再落到远端登录 shell（fish/zsh）上被改写；返回里的 `remoteShell` 说明实际形态。`--norc` 用于抑制 RHEL/CentOS bash 在 SSH 会话中 source `~/.bashrc` 产生的 stderr 噪声
- **`sudo` 从单一「预热」改为三态**：`wrap`（`sudo -n bash -c '...'`）、`script`（临时脚本以 root 执行，heredoc / 管道 / 后台 / 多行流程都安全，口令经 base64 管道喂给 `sudo -S`，两端命令行与远端 `ps` 均不可见）、`prime`（原有预热行为，保留兼容）。`sudo: true` 自动选择，`sudo_mode` 可强制
- **sudo 失败归因**：区分需要密码 / 不在 sudoers / 没有 sudo，并给出修复命令
- **`ssh_transfer` 的 sudo 下载暂存文件改为 chown 给连接账号**：此前 `$(id -un)` 在 root 脚本里求值为 root，暂存文件 600 root:root 导致随后的 scp 打不开
- **scp 的 `remote open: Permission denied` 不再被误归因为「账号或口令不正确」**

### 修复

- `buildDetachScript` 提示行里的反引号在远端被当作命令替换执行（会真的创建 `.done` 文件并吃掉提示文本）
- `sudo -S` 读取 base64 解码后的口令时缺少结尾换行，sudo 1.8.23（CentOS 7）报 `sudo: no password was provided` 并失败
- RHEL/CentOS bash 的 `SSH_SOURCE_BASHRC` 补丁让每条命令的 stderr 多出 `~/.bashrc` 报错噪声，可能干扰失败诊断

### 文档

- 中英 README 补充上述行为契约，并记录 Windows OpenSSH 客户端不支持 `ControlMaster` / `ControlPersist`（实测报 `getsockname failed: Not a socket`），因此连接无法复用

## [2.0.0] - 2026-10-25

### 移除

- **Linux 与 macOS 支持被移除——既在声明上，也在代码里。** 保险库数据密钥依赖 Windows DPAPI，
  `SSH_ASKPASS` 辅助程序是 Windows 的 `.cmd`；此前的代码在非 Windows 上会静默把数据密钥以明文
  写进 `key.json`。那是安全降级，不是「支持」。现在包声明 `os: ["win32"]`，其它平台上安装会被
  拒绝；`apply()` 与 `Vault` 构造函数也会拒绝运行。

### 变更

- **所有地方都写明仅 Windows**：`package.json` 的 description 与 `meta`、`locale/{en,zh}.json`、
  市场条目，以及中英 README（简介、环境要求、已知限制、FAQ）。
- 新增 `lib/platform.js`，集中维护支持平台列表、平台显示名与拒绝加载的错误文案；
  `test/platform.mjs` 把代码声明与 `package.json` 的 `os` 字段钉在一起。
- `test/host-apply.mjs` 在非 Windows 主机上运行时会覆盖「拒绝加载」路径。
- 为信任栅栏补了回归：设置接口测试覆盖 401/403 响应体与 no-store 头、拒绝发生在方法与请求体
  处理**之前**、被拒请求绝不写入保险库，以及集成接线确实把宿主的 `connection` 服务传了进来
  （`test/vault-api.mjs`、`test/host-apply.mjs`）。全套 321 项。
- 市场条目的 tarball 指向 v2.0.0。

### 修复

- **README 曾承诺 Linux/macOS，而实现只会在那里降级。** 这次按诚实的方向消除文档与代码的不一致：
  任何平台上都不存在明文回退，不受支持的平台在安装与加载两个阶段都会明确失败。
- **设置接口现在会先过 Host Connection 的信任栅栏。** 每个 `/ssh-vault/*` 请求都会先调用
  `ctx.connection.requestRejection(req)`——与 `/api` 相同的 Host/Origin 校验与浏览器登录
  认证——之后才会看方法、请求体或保险库。被拒绝的请求得到 `401`/`403`，既读不到主机数据、
  触发不了探测，也无法探测动作是否存在。正如评审指出的，保管凭据的接口不该只依赖外层服务器。
- **Windows 上对同一主机重复上传私钥不再失败。** 上一次上传的副本已被 icacls 收紧成
  当前用户只读的 ACL，连覆盖写入所需的权限也被一并剥夺。保存路径现在会在重写前先恢复
  该文件的 ACL（Windows 上 `icacls /reset`，其余平台 chmod 0600），第二次上传即可落盘。

## [1.15.0] - 2026-10-24

### 新增

- **插件跟随 DSH 的界面语言。** DSH 切成英文后，设置页、`/` 菜单项、对话内的 SSH 卡片、
  `/hosts` 结果、连接诊断与设置接口错误都会变成英文；切回中文立即生效，不需要刷新页面
  或重启。
  - Client 半边向宿主的 locale 服务注册 `ssh-vault` 字典，slot 渲染的文案随当前语言刷新。
  - Host 半边从 Host 设置文档读取 `locale.preference`（就是语言选择器写入的那个值），并
    跟随 `settings/document-updated`；只有在没有显式偏好时才用请求的 `Accept-Language`。
  - 面向模型的定义——工具名、描述与参数 schema——保持英文：它们属于模型接口而不是界面。
- 新增 `test/i18n.mjs`、`test/host-apply.mjs`、`test/client-smoke.mjs`：分别覆盖字典完整性
  （占位符一致、英文条目没有漏译）、Host 激活与切语言路径、Client 槽位与字典接线。

### 变更

- Host 侧的文案集中到 `lib/i18n.js` 与 `lib/locales/ssh.js`；中文值与改动前的字符串逐字一致，
  所以既有行为与测试不受影响。
- **`/hosts` 只在界面语言切换时重新注册。** 命令的 `description` 与 `input.hint` 是注册时
  捕获的静态字符串；定时器绝不碰命令定义（历史上正是它让输入框在打字途中失去命令上下文），
  而切语言是设置页里的主动操作、当时没有正在输入的命令，所以在那一刻替换定义是安全的。
- `/hosts` 的输入提示现在写明「再按一次回车即列出主机」，把菜单选中后的两步行为讲清楚。

### 修复

- **无参 `/hosts` 不再看起来像「回车没反应」。** 体检缓存为空时，命令原先按 15 秒设置超时
  逐台串行探测——五台不可达主机就是最多 75 秒没有任何可见结果，结果还会迟到地落在用户
  随后发出的消息上方。现在列表形态改为并行探测、总预算 4 秒。
- **首条消息之前也能看到 `/hosts` 结果。** DSH 把「整段记录只有命令行」的会话判定为非活跃
  视图，于是全新会话里命令虽然执行并记下了结果，界面却什么都不渲染；卡片要等发出第一条
  消息后才出现在新消息上方。插件现在会在会话仍空白时把这些命令节点（含运行中状态）镜像到
  输入框上方的 dock，对话区有真实内容后自动让位。

## [1.14.2] - 2026-10-19

### 修复

- **PowerShell 的错误输出恢复为纯文本。** -OutputFormat Text 只作用于 stdout：
  powershell.exe 仍会把 error 流序列化成 CLIXML 写进 stderr，并把整段脚本当作错误
  上下文回显，真正的信息被 XML 埋掉。现在脚本内部就把 error 流并入 stdout，并把每个
  ErrorRecord 压成一行 [error] …，Out-String -Stream 保留对象与表格输出。

## [1.14.1] - 2026-10-19

### 修复

- **PowerShell 不再用 CLIXML 灌满 stderr。** 脚本改用 `-EncodedCommand` 之后，PowerShell
  把进度流序列化成 CLIXML 写进 stderr，真正的错误被一整段 XML 淹没。现在脚本开头设置
  `\Continue = 'SilentlyContinue'`，调用时加 -OutputFormat Text。

## [1.14.0] - 2026-10-19

### 修复

- **多行 PowerShell 不再静默失败。** `-Command -` 按行读取标准输入，here-string（`@'…'@`）
  与 `foreach (…) {…}` 这类多行块会在解析途中被拆散；拆散后的语法错误不会以非零退出码
  回传，于是调用方被告知命令"执行了"，实际什么都没发生。PowerShell 目标现在通过
  `-EncodedCommand`（Base64 UTF-16LE）一次传入完整脚本、一次解析；脚本开头固定
  `[Console]::OutputEncoding`，非 ASCII 输出不会变成乱码。
- **`ssh_transfer` 不再把连接中断误判成路径问题。** 传输因连接重置而失败时，路径提示仍会
  弹出，把排查引向外层。
- **账户锁定成为被点名的原因。** Windows OpenSSH 对已锁定账户是直接断开连接，而不是回
  `Permission denied`，所以原先的"端口通、banner 正常、就是连不上"只指向防火墙。现在会
  把账户锁定列为可能原因，并给出检查方法（Windows `net user`，Linux `faillock`）。

### 新增

- **同一主机的连接串行化。** 每次调用都新建 SSH 连接，短时间一批——尤其并发 `scp`——会触发
  sshd 的连接数限制，并累积失败认证计数把账户推向锁定。后台任务不进这条队列，否则一个
  长任务会把该主机上其他调用全部堵死。
- `ssh_transfer` 下载前自动创建本地父目录。
- 执行会修改账户状态或锁定策略的命令前给出警告——管理账号被锁会连密钥登录一起断掉。

### 变更

- `shellArgv` 接收脚本内容，PowerShell 目标返回 `-EncodedCommand`；POSIX 与 `cmd` 仍走 stdin。

## [1.13.0] - 2026-10-17

### 新增

- **`/hosts` 区分命令与自然语言。** 分号后读起来像自然语言的文字不再被当成 shell 执行；
  命令会停下并把这句话交还给对话，因为命令的产出不会回流给模型。
- `scripts/dhcp-reserve-kali.ps1`：把虚拟机的 MAC 固定到指定地址的幂等脚本，改写 VMware
  的 DHCP 配置后重启服务。

### 变更

- **文档重写。** 两份 README 从「实现过程叙述」改为参考手册，加入徽章、Mermaid 数据流图，
  以及架构、扩展点、生命周期、已知限制与安全边界等章节。
- **所有顶层文档改为英文为主。** `CHANGELOG`、`CONTRIBUTING`、`SECURITY` 原先把中文放在
  不带后缀的 `.md` 里、英文放在 `.en.md` 里；现在三者都跟随 README 的约定——不带后缀的是
  英文，译文用 `.zh-CN` 后缀。

## [1.12.3] - 2026-10-17

### 修复

- `/hosts` 卡片头部的段名居中，不再和右侧的「有失败」徽章对齐。

## [1.12.2] - 2026-10-17

### 修复

- **两张 `/hosts` 卡片各自亮灯。** 原先两张卡读同一个取自整条命令的成败标志，导致主机
  连通但命令失败时，连接状态卡也被染红。

## [1.12.1] - 2026-10-17

### 新增

- `/hosts` 的输出拆成两张卡片：连接状态与命令执行。

## [1.12.0] - 2026-10-17

### 新增

- **分号后的文字会在每台可达主机上执行。** `/hosts kali; apt update` 先探测 kali，再在
  它上面执行该命令。以 `sudo` 开头的命令会先从保险库预置 sudo 缓存，否则非交互会话会
  一直等密码直到超时。

## [1.11.1] - 2026-10-17

### 修复

- 全角逗号 `，` 与半角逗号一样可以分隔主机别名。

## [1.11.0] - 2026-10-17

### 新增

- **可以在设置表单里给连接改名。** 凭据、私钥路径、备注与标签随之搬迁。宿主先写新记录
  再删旧记录，中途失败最坏是留下一条副本，而不是配置丢失。

## [1.10.1] - 2026-10-17

### 变更

- `/hosts` 输出回归纯文本，由卡片头部的一个圆点承担状态。emoji 色点重复表达了同一个
  信息，也比圆点难看。

## [1.10.0] - 2026-10-17

### 新增

- **`/hosts` 有了自己的终端行**，接管 `conversation.chat.commandview` 槽位。通用命令行卡片
  会把结果塞进无样式的 `<pre>` 并默认折叠。
- 全角分号 `；` 与半角分号一样可以结束参数列表。

## [1.9.6] - 2026-10-17

### 变更

- `/hosts` 输出用彩色圆点替代勾、叉、问号——后者读起来像判决而不是状态。

## [1.9.5] - 2026-10-17

### 修复

- **参数按「逗号分隔、分号结束」解析。** 原先按空格拆分，会把别名之后的每个词都当成主机
  去查，于是一句备注产生多次查找失败，并重复同一条错误。
- 未知别名先对保险库查一遍再单独报告，不再混进真正的连接失败里。

## [1.9.4] - 2026-10-17

### 变更

- **命令由 `/ssh` 改名为 `/hosts`。** 输入框是 Lexical 编辑器，普通文本节点受浏览器拼写
  检查约束；`ssh` 不是词典词会被标红，`hosts` 是。

## [1.9.3] - 2026-10-17

### 修复

- **命令只注册一次，不再重注册。** 重注册会销毁当前定义，而输入框在用户打字期间正持有
  它——定义被换掉会让输入失效（退格失灵），只能重启界面恢复。

## [1.9.2] - 2026-10-17

### 修复

- **状态圆点跟随每一次测试。** 卡片上的「测试连接」按钮原先只更新下方结果区、从不更新
  圆点，所以测试成功也留着红点；编辑连接后也不会重测，因为自动体检的触发条件只有别名
  列表，而改地址并不会改变别名。

## [1.9.1] - 2026-10-17

### 修复

- **设置页探测超时改为 15 秒（原 8 秒）。** 探测是真的建立 SSH 连接，主机活着但 22 端口
  没有监听时，TCP 连接会把整个窗口耗光。
- 超时按超时报告，点名两种可能（端口不通、地址已变），而不是退化成一句 `(no output)`
  让人以为插件坏了。

## [1.9.0] - 2026-10-17

### 新增

- `/ssh` 的输入提示列出上一次体检中在线的主机；不带参数执行时按在线/离线分组打印主机。

## [1.8.0] - 2026-10-17

### 新增

- **卡片一出现就各自体检一次**，并显示状态圆点：灰=未检测、黄=检测中、绿=连通、红=不通。
  体检串行执行，避免一批并发 SSH 连接一起挤在一台不通的主机上。

## [1.7.1] - 2026-10-17

### 修复

- 终端标题行显示退出状态。对这些工具而言非零退出码属于正常返回而非错误，所以失败的
  命令与成功的命令原先看起来一模一样。

## [1.7.0] - 2026-10-17

### 新增

- **SSH 工具调用在对话里渲染成可滚动终端**，注册在 `tool.call.toolview` 上，覆盖
  `ssh_run`、`ssh_probe`、`ssh_transfer`。这三个 key 原本都未被占用，不覆盖任何内置 UI。

## [1.6.9] - 2026-10-17

### 修复

- 工具输出退回到 `console` 围栏代码块。`presentCall` / `presentResult` 这组「终端卡片」
  钩子在整棵安装树里没有任何消费方，因此不能作为唯一的呈现路径。

## [1.6.8] - 2026-10-17

### 新增

- 三个终端类工具注册了 `presentCall` / `presentResult` 钩子。参见 1.6.9 与 1.7.0：这组钩子
  在当前 DSH 版本没有消费方，真正的呈现由槽位实现。

## [1.6.7] - 2026-10-17

### 新增

- **上传的私钥做了限制与预检。** 浏览器在真正上传之前先读一遍文件，拒绝公钥、PuTTY 的
  `.ppk`、缺少 PEM 头的文件，以及大到不像私钥的文件。宿主侧要求真正的 PEM 头，而不是
  仅包含 `PRIVATE KEY` 这几个词。
- 密钥表单增加口令字段，用于本身带密码的私钥。

## [1.6.6] - 2026-10-17

### 修复

- 「用资源管理器打开」的结果显示在按钮旁边。原先失败信息只出现在页面顶部，按下去像是
  没有任何反应。

## [1.6.5] - 2026-10-17

### 修复

- 编辑表单在对应卡片下方就地展开，而不是出现在页面顶部把正在编辑的卡片挤出视野。

## [1.6.4] - 2026-10-17

### 新增

- 保险库路径独占一行，并带一个「用资源管理器打开」按钮，背后是 `openVault` 路由——它
  不接受任何路径参数，只能打开插件自己的保险库目录。

## [1.6.3] - 2026-10-17

### 修复

- 保险库元信息行不再在分隔用的全角空格处折行。
- 插件版本改为每次读取而非缓存，避免只改客户端时版本号停留在上一版。

## [1.6.2] - 2026-10-17

### 修复

- **设置路由注册为 `/ssh-vault`，不带尾斜杠。** `kind: 'prefix'` 按「路径本身」或「路径 + `/`」
  匹配，注册成 `/ssh-vault/` 时 `/ssh-vault/list` 两者都不命中，所有请求落到 fallback。

## [1.6.1] - 2026-10-17

### 修复

- 副按钮改用宿主自己的按钮 token。此前凭 token 名字猜语义，在深色主题下产生了浅底浅字。

## [1.6.0] - 2026-10-17

### 新增

- **设置界面的连接管理**：列出、添加、编辑、删除主机，支持口令或私钥认证与一键测试连接。
  在此输入的口令经同源 POST body 提交，不进入会话日志。
- **`/ssh` 命令**：列出主机，或按别名探测一台或多台。
- `test/vault-api.mjs`，钉住设置接口的校验、脱敏与响应形状。

## [1.5.0] - 2026-10-16

### 新增

- 加密 SSH 保险库：AES-256-GCM，数据密钥在 Windows 上由 DPAPI 保护，其它平台由主口令经
  scrypt 派生。
- 模型面向工具 `ssh_hosts`、`ssh_run`、`ssh_transfer`、`ssh_probe`，全部只用别名寻址主机。
- 比一次工具调用活得更久的命令支持后台任务。
- 保险库目录内私有的 `known_hosts`，启用 `HashKnownHosts`，从不触碰用户的 `~/.ssh`。
- 通过 `scripts/set-secret.mjs` 离线录入口令。

### 安全

- 口令只经 `SSH_ASKPASS` 传给本地 ssh，远端 `sudo` 经 stdin 预置；两者都不出现在命令行或
  进程列表中。
