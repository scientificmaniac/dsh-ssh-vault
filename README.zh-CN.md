<div align="center">

# dsh-ssh-vault

![DSH-SSH-Vault 横幅，展示本地与远端双栏文件管理、远端工作区和系统图标](assets/banner.png)

**简体中文** | [English](README.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)
[![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-4f7cff.svg)](https://github.com/deepseek-ai)
[![Version](https://img.shields.io/badge/version-2.13.0-informational.svg)](package.json)
[![Tests](https://img.shields.io/badge/tests-regression-brightgreen.svg)](test)

</div>

在 Windows 上用 DeepSeek Harness 管理 SSH 主机和 FTP、FTPS、SFTP 站点。通过别名执行远端命令、传输文件、同步目录和管理隧道。请在设置页录入凭据。

## 近期更新

| 功能 | 从哪里开始 |
| --- | --- |
| [双栏远端文件管理](#远端文件和工作区) | 从侧栏打开「远端文件」，或点击连接旁的文件夹图标。在本地与远端之间批量传输文件，并通过队列查看进度或取消。 |
| [远端工作区](#添加远端工作区) | 在会话的「环境」中添加远端目录，或为该目录新建工作区。下一轮可通过 SSH Vault 工具访问关联目录。 |
| [主机系统图标](#设置界面) | 测试连接后自动识别系统，内置 49 种图标。可在编辑页手动选择，主机离线时仍能看到上次的识别结果。 |
| [统一连接编辑页](#设置界面) | SSH 主机与 FTP、FTPS、SFTP 站点共用表单，按认证方式或协议显示所需字段。主机指纹和密钥管理可在编辑页展开。 |
| [终端结果卡片](#模型调用工具) | 卡片显示命令输出和失败状态，智能体收到的完整工具结果还包含插件生成的诊断建议。 |

2.13.0 新增多行 POSIX 脚本执行、可脱离会话的长任务及恢复提示与 `detach_status` 查询；主机核对结果显示上次核对状态，系统信息采集不完整时给出更准确的探测诊断；大文件传输需显式确认后才放行。详见[变更记录](CHANGELOG.zh-CN.md)。

## 简介

**仅支持 Windows。** 保险库数据密钥由 Windows DPAPI 保护，`SSH_ASKPASS` 辅助程序是 Windows 的 `.cmd` 包装器；插件声明了 `os: ["win32"]`，在其它平台上直接拒绝启动，而不是把密钥退化成明文。

## 功能概览

- **模型面向的工具** —— `ssh_hosts`、`ssh_run`、`ssh_transfer`、`ssh_probe` / `ssh_tunnel`，让智能体按别名操作远端主机；另有 `ftp_sites` 与 `ftp` 管理并操作 FTP / FTPS / SFTP 站点。
- **设置界面** —— 在「设置 → SSH 连接」里增删改主机、测试连通性。口令经 HTTP body 提交，不进入会话日志。
- **`/hosts` 命令** —— 人类直接在对话里探测主机、执行命令，不必经过模型。

底层调用本机 OpenSSH 客户端（`ssh` / `scp` / `sftp`）与系统 `curl`，不自带 SSH 或 FTP 协议实现。

## DSH 会话模式与审批

在 Desktop 0.4.1-alpha.1 中，智能体模式通过 `run_code` 内的 `tools.ssh_run(...)` 等接口调用插件。传统模式直接提供八个工具。聊天模式的默认工具白名单不包含 SSH Vault。

- **仅可查看**允许列出连接、固定诊断、查看工作区文件等只读操作，禁止任意命令、上传下载、修改配置和启停隧道。下载会写入本机文件。
- **工作区内修改**会把上述受限操作交给 DSH 逐次审批。自定义权限预设也走审批。**完全权限**和**自动审查**沿用宿主决定。所有模式都保留连接权限、锁库和工具本身的确认要求。
- 子代理继承的本地工作目录不会单独授予远端关联。后台输出和终止操作由原会话的 DSH 任务服务管理。用户在设置、任务中心或 `/hosts` 中直接操作时，仍适用各自的人工操作规则。
- 主口令锁库会关闭内嵌终端和远端编辑器。请先保存草稿。可续传任务暂停后可在解锁时继续，普通下载需重新开始。停止本机 SSH 客户端不能保证远端进程已结束。

## 远端文件和工作区

- 选中文件后可在线编辑 UTF-8 文本（最多 192 KiB、8,000 行）。先预览差异，再保存。远端版本变化时保留草稿并阻止覆盖。校验与重命名之间仍存在短暂的并发写入窗口。
- 任务中心会恢复历史记录。Host 意外退出后，未完成的命令标记为中断，不自动重放。超过 32 MiB 自动分块，单文件最多 64 GiB。续传时按提示重新选择源文件。Host 在 transfers 目录暂存明文，校验需要额外空间，下载还需浏览器私有存储。放弃续传时请丢弃任务。
- 支持 PTY 的 DSH 可从连接菜单打开内嵌终端。工作区目录树和 ssh_workspace 直接访问远端，工具仅能使用当前会话关联的目录。DSH 内置文件工具仍使用本地暂存目录。
- 在连接菜单的「连接安全」中限制模型、读写、命令、终端等权限，按 UTC 日期设置密钥提醒。默认沿用原权限。允许任意命令或终端仍可使用远端账号的权限。已启动的外部进程不会被回收。启用审计后可按别名、关键字、日期和结果查询，每页 50 条。

安装并重启 DSH 后，从左侧「远端文件」（可能在「更多」中）打开双栏文件管理器。也可以从「设置 → SSH 连接」点击主机或站点旁的文件夹图标，直接查看对应目录。

![DSH 远端文件双栏，左侧显示本地演示文件，右侧显示测试 FTP 目录，下方是传输队列](assets/screenshot-remote-files.png)

截图来自 Windows 上实际运行的 DSH Web 界面，文件和连接均使用演示数据。

- 左侧选择本地文件夹或文件，也可将文件拖到左栏。右侧选择已保存的连接。SSH 主机使用 SFTP，站点按已保存的 FTP、FTPS 或 SFTP 配置连接。目录树显示上级和当前子目录，两栏都可按名称筛选，远端地址栏可输入绝对路径。
- 双击打开目录或传输单个文件，也可以勾选多个文件后上传或下载。底部队列支持取消，浏览器传输进度与远端读写阶段分开显示。浏览器没有目录写入权限时由浏览器保存下载。需要递归同步目录时，可使用 [`ssh_transfer` 的 rsync 模式](#rsync-增量传输与单向目录同步)。
- 远端工具栏支持新建文件夹、重命名、删除文件和空目录。覆盖需要确认。上传先写临时文件再改名，目标权限由服务器决定，部分服务器拒绝替换。中断可能留下 `dsh-*.part`。不操作符号链接、特殊文件、SFTP 通配符路径或无法识别的目录列表。

### 添加远端工作区

![添加远端工作区窗口，已连接到演示站点，正在浏览 /project，右下角可选择当前目录](assets/screenshot-add-remote-workspace.png)

- 在提供工作区功能的 DSH 中，从会话「环境 → 添加远端工作区」将选中的远端目录追加到当前环境，或新建独立工作区。追加时保留原默认目录。使用 DSH 标准目录选择器时，也可从「编辑工作区 → 添加远端工作区」选中目录，随原表单一起保存。
- DSH 工作区要求本机目录。插件在保险库的 `workspaces` 子目录为每个关联准备独立暂存目录，并把别名与远端路径的映射加密保存在本机。目录名包含别名和末级目录名。取消编辑或移除目录不会清除暂存文件，也不会删除远端内容。
- 会话在下一轮通过 SSH Vault 工具访问关联目录。每个别名只关联一个目录时，`ssh_run` 默认使用该工作目录（不含 cmd），`ftp` 的相对路径以此目录为基准。多个目录请明确指定工作目录或绝对路径，`ssh_transfer` 使用远端绝对路径。内置本地文件工具和终端仍在本机运行，暂存目录不会自动同步。关联不会授予额外的远端访问权限，也不会限制账号本身已有的权限。

## 安装

从 npm 安装。插件已发布为 [`dsh-ssh-vault`](https://www.npmjs.com/package/dsh-ssh-vault)；下面这种只写包名的形式会自动解析到 npm registry：

```bash
dsh plugin --profile desktop install dsh-ssh-vault
```

需要固定版本或离线安装时，先用 npm 拉取 tarball，再把文件交给同一条命令：

```bash
npm pack dsh-ssh-vault        # 在当前目录生成 dsh-ssh-vault-<version>.tgz
dsh plugin --profile desktop install ./dsh-ssh-vault-<version>.tgz
```

从本地目录安装。参数是路径，已经在插件目录里时直接用 `.`：

```bash
# 在插件目录内执行
dsh plugin --profile desktop install .

# 或从别处指向该目录
dsh plugin --profile desktop install ../dsh-ssh-vault

# 或从打包好的 tarball 安装
dsh plugin --profile desktop install ./dsh-ssh-vault-<version>.tgz
```

**需要 `--profile`。** DSH 按 profile 隔离插件集，同一台机器可以有多个 profile（如 `desktop` 与 `cli`）。不指定时取决于当前默认 profile，容易出现「装到了别处」。装完用下面的命令确认落点：

```bash
dsh plugin --profile desktop list
```

安装完成后**重启 DSH**。Host 侧的工具与路由在重启后才会加载。

**本插件仅支持 Windows。** `package.json` 声明了 `os: ["win32"]`，因此在 Linux / macOS 上 `dsh plugin ... install` 会直接拒绝安装；从源码加载也会因为同样的原因拒绝启动（见[已知限制](#平台与认证)）。

### 环境要求

| 项 | 要求 |
| --- | --- |
| Node | ≥ 20 |
| 本机 | Windows 10 / 11，且启用 OpenSSH 客户端（`ssh -V` 能输出版本） |
| 平台 | **仅 Windows**（`win32`）——Linux / macOS 上安装与加载都会被拒绝 |

## 快速开始

1. **安装并重启 DSH。**
2. 打开 **设置 → SSH 连接**，点「添加连接」，填别名、地址、端口、账号，选择口令、私钥或 SSH Agent 认证。使用证书时，在私钥下方填写配套用户证书路径。开启 `localTerminal: true` 后可用「手动验证（OTP）」在独立窗口输入验证码。
   卡片上的圆点会自动体检：灰=未检测、黄=检测中、绿=连通、红=不通。
3. 在对话里说一句话，例如：

   ```
   用 kali 跑一下 uptime
   ```

   模型会调用 `ssh_run`，结果以终端卡片出现在对话中。

口令不要写在对话里。设置界面录入的口令直接进加密保险库，不经过模型上下文。

## 使用方式

### 模型调用工具

| 工具 | 用途 | 典型说法 |
| --- | --- | --- |
| `ssh_hosts` | 管理保险库（list / show / add / update / remove / known / scan / trust / forget / audit） | 「有哪些主机」「改一下 kali 的备注」 |
| `ssh_run` | 在主机上执行命令，返回 stdout 与 stderr | 「在 kali 上看看磁盘占用」 |
| `ssh_transfer` | 单机或按列表、标签批量上传下载 | 「把这份配置发到 lab 标签的主机，逐台校验」 |
| `ssh_probe` | 按别名、列表或标签探测主机，逐台保存能力信息 | 「检查标签 lab 的所有主机」 |
| `ssh_tunnel` | 维护本地、反向和动态转发 | 「把 kali 的 8787 映射到本地 18787」 |
| `ftp_sites` | 管理 FTP / FTPS / SFTP 站点（list / show / add / update / remove） | 「加个 FTP 站点，匿名登录 ftp.example.com」 |
| `ftp` | 在站点上列举、上传、下载、删除、改名、改权限 | 「把 dnf.log 传到那个 FTP 的 pub 目录」 |

终端卡片将非零退出码或终止信号放在标题旁，将实际输出留在正文。失败时插件生成的诊断建议仍随完整工具结果提供给智能体。

### 核对主机与跟踪长任务

先用 `ssh_probe` 核对账号、主机名和系统。`ssh_hosts` 的 `list`、`show` 会显示当前插件进程中该版本记录的最近一次验证结果和时间。锁库或修改记录后要重新验证。TCP 连接成功仍可能等不到 SSH banner。遇到这种情况，可对照 VM Control 中虚拟机网卡的 MAC 和本机 ARP 缓存，再独立核对主机密钥。已绑定虚拟机请通过 VM Control 检查地址变化。确认旧记录不再使用后，可在连接安全设置里关闭智能体访问。插件不会根据相似别名或一次超时改写地址。

`ssh_run` 前台默认等待 120 秒。普通后台任务可用 `run_in_background: true` 配合 `job_output`。需要在 SSH 断开后继续的 Linux 任务可用 `detach`，需要远端有 `nohup`、`setsid` 和 `base64`。先选好一个任务 ID，下面两次调用分别启动和查看任务。

```json
{"host":"lab","workdir":"/srv/app","detach":true,"detach_id":"install-042","script":"pnpm install\nrc=$?\necho \"INSTALL_EXIT=$rc\"\nexit \"$rc\""}
```

```json
{"host":"lab","detach_status":"install-042"}
```

- `script` 将多行文本按 LF 写入私有临时文件，交给选定的 POSIX shell 执行。直接写脚本即可，避免再包一层 `sh -c`。无需给长任务追加 `&`。`command`、`script`、`command_array`、`wait_for`、`detach_status` 每次只选一项。
- 用相同主机和提权方式查状态。`state=started` 表示已启动，`running` 表示进程仍在，`finished` 时以 `exit_code` 判断成败。查询会附上最后 40 行日志，最多 16 KiB。遇到超时或 `unknown`，先核对日志、进程和容器，再决定是否重试。
- ID 支持 1–64 位英文字母、数字、下划线或连字符，省略时生成 UUID。只要远端 `/tmp/.dsh-ssh-<UID>-<ID>` 目录仍在，同一账号重复提交该 ID 就会被拒绝。脚本正常结束后移除，日志、PID 和退出码留在该目录，核验完可手动清理。系统清理临时目录后无法再查，也无法防止重启同一任务。
- 对于镜像，优先让远端直接从可信来源拉取并校验。`ssh_transfer` 单文件上传会检查本地大小，下载使用调用方提供的 `expected_bytes`。达到 256 MiB 时，默认在传输前提示选择模式。单机推荐 `run_in_background: true` 配合 `verify: true`，明确选择前台可传 `run_in_background: false` 或正数 `timeoutMs`。仅对同一文件的部分副本使用 `resume: true`。大文件上传请关闭 `normalize_eol`，避免整文件读入内存。目录和 rsync 不做此检查。

### 命令执行约定

- **显式 shell 包装。** POSIX 目标默认用 `bash --norc -c 'eval "$(cat)"'`：脚本经 stdin 传入、由目标 shell 里的 `eval` 执行——仍然只由 bash 解析一次，不会落到远端登录 shell（fish/zsh）上被改写；但命令文本不再进入 argv，`pkill -f` 的模式串匹配不到承载它的 shell，也不会有临时文件残留。`login_shell: true` 改用 `bash -l -c`（需要 profile 里定义的 PATH 时）。返回里的 `remoteShell` 会说明这次实际用了什么。
  `--norc` 不是可有可无的：RHEL/CentOS 的 bash 打了 `SSH_SOURCE_BASHRC` 补丁，SSH 会话里**非交互** bash 也会 source `~/.bashrc`，用户 .bashrc 里一条失败的 source 就会让每条命令的 stderr 多一行噪声，进而干扰失败诊断。
- **命令数组。** `command_array: ["find", ".", "-name", "*.log"]` 会逐元素引号化，远端 shell 不做分词、通配或变量展开，彻底避开双层 shell 的引号陷阱。
- **工作目录。** `workdir: "/srv/app"` 让命令在该目录执行：`cd`（POSIX）或 `Set-Location`（PowerShell）被并进同一段脚本；用 `sudo` 时先提权再进入目录，因此 root-only 目录也能进。`cd` 失败会直接终止命令，不会悄悄落到登录目录里执行。cmd 目标会明确拒绝 `workdir`：Windows sshd 会把整段命令再包一层 `cmd.exe /c "..."`，带引号的 `cd` 会被拆开——这类目标请自己在 command 里写 `cd /D <目录> && <命令>`。
- **sudo 三态。** `sudo: true` 自动选形态；`sudo: "wrap"` 把 `sudo -n` 前置到固定的 `eval "$(cat)"` 调用，脚本以 root 执行而命令文本仍不进 argv；`sudo: "script"` 写临时脚本再以 root 执行——heredoc、管道、后台任务、多行流程都不会在提权边界上变形，脚本执行完即删，口令经 base64 管道喂给 `sudo -S`，两端命令行与远端 `ps` 都看不到；`sudo: "prime"` 只预热缓存，命令里照旧自己写 sudo。口令始终来自保险库。用了任一形态后**不要**在命令里再写 sudo。
- **错误分类。** 失败时附一行类别标签（连接 / 认证 / sudo / 远端命令 / 输出截断）；sudo 失败还会细分「需要密码 / 不在 sudoers / 没有 sudo」并给出修复命令。
- **杀死自己会话的命令：常见成因已根治，真实会话终止仍会诊断。** 命令文本不再进入 argv，所以 `pkill -f` / `pgrep -f` / `ps aux | grep <词>` 的模式串匹配不到承载命令的 shell；真正的会话终止（杀掉 sshd、重启 sshd 或网络）仍显示为 `[exit code: -1]`，标明原始值 `0xFFFFFFFF` 并归入连接层。
- **输出不完整会被明确标注。** 超时或被取消时，结果第一行就是本地化的 `⚠ 输出不完整 / INCOMPLETE OUTPUT`：内容只是部分输出，远端命令可能仍在运行；类别也单独归为「执行超时」，不再被当成普通的远端失败。
- **大输出落盘。** 超过上限时响应保留**开头与结尾**，正文中间标出省略了多少字符；完整内容写进保险库目录下的 `outputs/`，并把绝对路径附在结果里。

`ssh_transfer` 在 scp 之上补了四件事：`sudo: true` 读写 root-only 文件（远端临时文件中转 + 自动清理）；`normalize_eol: true` 上传前把 CRLF 规范成 LF（Windows 上写的脚本在远端不会报 `$'\r': 未找到命令`，二进制文件自动跳过）；`mode` / `owner` / `preserve_mode` 设置远端权限与属主；目录复制默认按**内容**语义——`flatten`（默认 `true`）把源目录的内容放进目标目录，目标已存在就合并，因此 `src/` → `/root/app` 落在 `/root/app/*` 而不是 `/root/app/src/*`，也不用再 `cp -f src/* . && rm -rf src` 收拾。需要 scp 原本的嵌套语义时传 `flatten: false`。

### 新功能速查

- `ssh_run`、`ssh_transfer` 和 `ssh_probe` 用 `host`、`hosts` 或 `tag` 选择目标，批量前台执行最多 64 台，`concurrency` 默认 4，最大 8。主机的 `jump` 填跳板别名，最多 8 跳。设置页可搜索主机、预览导入 OpenSSH 的普通 Host 条目。
- `ssh_tunnel` 启动时可传 `forwards: ["8080:127.0.0.1:80", "D:1080", "R:8030:127.0.0.1:3000"]`，依次为本地、SOCKS、反向转发。`persist: true` 的隧道在插件重新加载或解锁后自动恢复，停止会删除定义；普通隧道不跨重载保存。反向端口的实际监听范围受 [GatewayPorts](https://man.openbsd.org/sshd_config.5#GatewayPorts) 影响。新建、暂停、恢复、重载和停止沿用同一个持久 ID；从备份导入另一个保险库时会分配新 ID，请先 `list`。恢复后的暂停 ID 可直接用于 `resume` 和 `stop`。
- `ssh_transfer` 支持批量上传和下载，每台主机独立汇报结果。批量上传共用一个本地源，批量下载要为各主机分开路径，例如 `{"tag":"lab","direction":"download","remote":"/tmp/app.log","local":"logs/{host}/app.log","verify":true}`。遇到同名冲突会在开始前拒绝整批。单向批量传输限前台，双向同步可以在后台执行。
- 单文件续传 `resume: true` 默认先只读核对已有前缀，再在完成后做整文件 SHA-256 校验。已有前缀损坏，或下载目标大于源文件时，插件会在写入前拒绝。请使用确切文件名；续传不支持 sudo，目标也须能运行校验命令。下载进度显示平均速度，已知总大小时还显示百分比与预计剩余时间。上传默认只报告源文件大小。`expected_bytes` 只是总长度估计，用于进度，不是完整性验收；SSH 校验续传下载会自动取得总长。`ftp` 单文件下载可传 `expected_sha256`。
- `ssh_transfer` 单文件上传可启用 `upload_progress: true`。请填写完整目标文件名。开启实时预览时，复制持续约 250 毫秒后开始尝试采样，每次上传尝试最多增加一个 SSH 会话。前 12 次约每 250 毫秒采样一次，之后约每秒一次，最多 3600 次。POSIX 需要 `stat`，Windows 需要 PowerShell。快速复制可能没有中间样本，最终结果会保留复制摘要。预分配、旧文件和缓存会影响估算，复制达到 100% 时摘要校验或安装仍可能失败。下列三种认证方式及经过它们的跳板链不支持额外采样。
- 设置页可生成密钥、确认部署公钥到 POSIX 主机并验证登录，原认证保持不变。此版本起新生成并登记在库内的密钥绑定主机账号，重启后仍可部署，也可在确认后轮换或撤销（见下文「管理 POSIX 主机的登录密钥」）。早期未登记的私钥仍可按路径使用。`localTerminal: true` 启用独立 Windows 交互窗口，锁库后已打开的窗口仍需手动关闭。
- 在「操作审计」可开启或关闭记录、按完整别名查询最近 50 条匹配事件并导出这些结果。日志只记工具、别名、操作者、动作、耗时和结果等元数据，不记命令输出、口令或密钥内容。覆盖命令、探测、传输、站点操作、隧道启动/重载/恢复/停止，以及设置页密钥管理、备份恢复、改密等操作。首次默认取插件 `audit` 配置，设置页的选择保存在库内 `audit/settings.json`。关闭期间不记新事件，已有日志文件保留；停用期间设置页和 `ssh_hosts` 查询不返回历史，重新开启后可读取。新库可设置 `keyProtection: "passphrase"` 和正数 `idleLockMs`。
- 「导出 SSH 配置」需确认。导出的是含明文地址、账号、端口、跳板和连接参数的 OpenSSH `Host` 条目，不含口令、密钥路径、证书、指纹或任意扩展选项，不是开箱即用的完整客户端配置。请单独配置认证与信任，并让跳板别名对应导出的主机。
- SSH 主机和 SFTP 站点选择私钥认证后，可填 `certificatePath` 指向配套 OpenSSH 用户证书，例如 `C:\keys\id_ed25519-cert.pub`。留空清除显式证书。插件交给 OpenSSH 选择凭据，未限制为只能用证书登录。
- 开启 `localTerminal: true` 后，选择「手动验证（OTP）」即可在目标主机的 OpenSSH 窗口逐次输入口令、私钥口令或验证码。此模式跳过目标主机保存的口令。跳板、后台任务、自动探测和模型工具仍使用原认证方式。

### rsync 增量传输与单向目录同步

在 `ssh_transfer` 中选择 `method: "rsync"`。本机需安装 Cygwin 或 MSYS2 的 rsync，远端需要 POSIX shell 和 rsync。省略 `rsyncExecutable` 时从 PATH 调用 `rsync`，也可将其设为可信的 `rsync.exe` 绝对路径。`rsyncPathStyle` 默认为 `cygwin`，MSYS2 请设为 `msys`。

2.9.0 真机复测由本机 Windows 10（MSYS2 rsync 3.5.2）驱动 CentOS 7.9（库存 rsync 3.1.2）和 Windows 10 目标。专项 40 项实测覆盖了旧端拒绝 `--mkpath` 后的自动回退、显式的三种兼容配置、镜像预览与确认、真实后台任务的成功／退出／取消，以及重复锚点文本的自动合并与歧义拒绝；原有 2.8.0 综合回归 75 项、Windows 基线 71 项和双机矩阵 20 项也全部重跑通过。原生 Windows 远端仍不支持 rsync 同步。

| 插件配置 | 创建父目录的方式 |
| --- | --- |
| 省略 `rsyncMkpath` | 优先用 `--mkpath`。仅明确收到该选项不受支持、且没有非空标准输出、输出截断、超时或中止等混合失败信号时，重试一次兼容模式。镜像预览可自动回退，确认执行沿用预览核对的模式；交互认证不自动切换。 |
| `rsyncMkpath: false` | 直接使用兼容模式。正式上传通过远端 POSIX shell 的 `mkdir -p` 创建父目录，正式下载在本地创建。预览不会创建目录，旧版若无法预览缺失的父目录，请提前准备好目录。 |
| `rsyncMkpath: true` | 始终要求支持 `--mkpath`，拒绝时直接报错。 |

未配置 `sshExecutable` 且 `rsyncExecutable` 是绝对路径时，插件自动使用 rsync 同目录下的 `ssh.exe`；该文件不存在会明确报错。通过 PATH 使用 rsync，或所用版本没有同目录 `ssh.exe` 时，请将 `sshExecutable` 设为兼容的绝对路径。要明确使用 Windows 系统 OpenSSH，请设 `sshExecutable: "ssh"`。缺少依赖时不会改用 SCP。

```json
{"host":"lab","method":"rsync","direction":"upload","local":"./dist","remote":"/srv/app","recursive":true,"dry_run":true,"exclude":[".git/","*.log"]}
```

先查看预览，确认后将 `dry_run` 改为 `false` 执行。`recursive: true` 同步目录内容，默认保留目标端独有文件。反向传输用 `direction: "download"`。单文件省略 `recursive`，两端填具体文件名。远端使用绝对路径。

- 默认按大小、修改时间筛选，变化文件使用块级差分。`checksum: true` 会读取双方内容比较。`conflict` 默认 `source`，也可用 `skip_newer` 或 `skip_existing`。`resume: true` 保留 `.dsh-rsync-partial/` 供重跑使用。支持 `limit_kbps`、`retries` 和单机后台任务。
- 镜像删除需先用 `delete_extra: true` 和 `dry_run: true` 预览。经用户确认后，保留其他参数，改为 `dry_run: false` 并传入返回的 `confirm_delete`。确认码五分钟内限用一次，执行前重新比对清单。仅支持单主机前台执行，关闭重试。避免同步期间并发改动，删除无法自动回滚。
- 单向同步仅复制普通文件和目录，跳过符号链接。请勿混用 `sudo`、`verify`、`normalize_eol`、权限设置或 `upload_progress`。同步根目录的 `.dsh-sync-backups/` 保留给双向同步，单向镜像也会排除它。

### 双向目录同步与逐文件冲突处理

在 `ssh_transfer` 中先预览。以下示例将本地 `work` 与主机 `lab` 的 `/srv/work` 配对。两端目录需要已经存在。预览只读取两端内容。

```json
{"host":"lab","method":"rsync","direction":"bidirectional","recursive":true,"local":"./work","remote":"/srv/work","dry_run":true,"exclude":[".git/","node_modules/","*.log"]}
```

首次同步会合并两端各自独有的文件。后续同步会与上次成功核对的 SHA-256 摘要比较。只有一端修改时从该端复制，两端内容一致时跳过。不会根据系统时钟决定覆盖方向。

| 预览结果 | 可选操作 |
| --- | --- |
| `upload` 或 `download` | 确认方向和相对路径。空目录也会合并，目录删除不会自动传播。 |
| `different initial files` 或 `both edited` | 默认 `conflict: "manual"`。按文件选择 `local`、`remote` 或 `skip`。也可统一设置 `conflict` 为 `prefer_local`、`prefer_remote` 或 `skip`。 |
| `deleted` 或 `deleted vs edited` | 保留仍存在的一端即可恢复另一端。选择 `archive` 会将剩余文件移入备份，工作目录两端都不再保留该文件。也可选 `skip` 暂缓处理。 |
| 同名文件与目录冲突、Windows 大小写冲突或链接 | 停止同步，先整理名称或排除相应条目。 |

例如两端都修改了 `docs/plan.md`，而本地已删除 `old.txt`。要保留本地文档并归档远端旧文件，在原请求中加入下面的字段，保留 `dry_run: true` 再预览。路径必须与清单一致。

```json
{"resolutions":[{"path":"docs/plan.md","keep":"local"},{"path":"old.txt","keep":"archive"}]}
```

没有未决冲突时，预览返回一次性确认码。核对清单并同意后，在五分钟内保留全部选项，将 `dry_run` 改为 `false` 并加入 `confirm_sync`，值为返回的确认码。首次即使两端相同也应确认一次以保存基线。预览后内容发生变化会中止执行。跳过的冲突保留上次共同版本的摘要，下次仍会比较。

#### 多主机和后台同步

下例在后台预览两台主机，分别使用已有的 `work/lab-a` 和 `work/lab-b` 目录。也可以把 `hosts` 换成 `"tag":"lab"`。每个主机和本地目录独立配对，主机之间不互相转发文件。批量请求中的 `{host}` 必须是独立目录名。

```json
{"hosts":["lab-a","lab-b"],"method":"rsync","direction":"bidirectional","recursive":true,"local":"./work/{host}","remote":"/srv/work","exclude":[".git/","node_modules/",".env"],"conflict":"merge_text","concurrency":2,"dry_run":true,"run_in_background":true}
```

1. 用 `job_output` 查看进度和每台主机的清单，`job_kill` 可以取消任务。同机排队等待中的任务取消后不会启动，已启动的任务负责中止并释放队列，后续任务可以继续；取消不保证撤销已经写入的部分数据。单主机也支持后台预览和执行。后台任务依赖当前宿主进程，重启后需要重新预览。
2. 有冲突时按主机和路径指定选择，例如 `"resolutions":[{"host":"lab-a","path":"config.ini","keep":"remote"}]`，再预览。所有主机预览成功且没有未决冲突时才返回一个整批确认码。
3. 核对并同意后，将 `dry_run` 改为 `false`，加入 `confirm_sync`。整批写入前会先复核所有主机，成员、选项或内容变化时需要重新预览。每台主机执行前还会复核自身清单。执行中某台失败或取消任务不会回滚已同步的主机。

#### 文本三方合并

从首次同步开始设置 `conflict: "merge_text"`。插件在本机保险库内加密保存符合条件的共同文本，用它比较本地和远端的逐行改动。不同位置且对齐无歧义的改动可自动合并，预览中标为 `merge`，确认后才写入双方。仍需人工核对合并后的业务逻辑。

没有共同文本、修改重叠、单端删除、二进制内容或超过限制时，保留冲突供手动处理。插件不会写入冲突标记。`resolutions` 中的逐文件选择优先。已有的纯摘要基线无法还原历史文本，需先完成一次启用合并的同步。

仅处理不超过 64 KiB、2,000 行的 UTF-8 文本。重复行导致改动位置有歧义时，需手动选择；存在多个同等最优对齐时不会自动合并，只有对齐唯一的改动才可自动合并。每对目录最多保存 1 MiB 文本，每轮最多尝试合并 64 个文件。同步历史总上限 16 MiB，其中后 8 MiB 预留给摘要记录。请用 `exclude` 排除不希望保留正文的文件。未启用 `merge_text` 的同步只保存摘要。

**恢复与范围**

- 被覆盖的旧文件保存在接收端 `.dsh-sync-backups/<批次>/replaced/`，文本合并会保留两端原件。主动归档的文件在 `archived/`。备份留在工作目录内，需限制访问，尤其注意网站公开目录。执行期间请避免并发编辑。中断后可能已有部分改动，请检查备份并重新预览。插件仅在核对通过后更新对应主机的基线。
- 基线加密保存在本机保险库，按主机、两端目录和排除规则区分。它不会随保险库备份迁移。更改排除规则会采用另一份基线。双向模式支持按名称排除，`*` 匹配名称内任意字符，`.git/` 也排除名为 `.git` 的文件。
- 双方需安装 rsync，远端需 POSIX `sh`、`find` 和 `sha256sum` 或 `shasum`。使用规范的远端绝对路径。每端最多 10,000 个条目，远端清单和预览输出另有大小限制。扫描、传输和复核会分别建立 SSH 连接，可能多次要求认证。后台任务也可能需要触摸安全密钥或提供有效票据。不要组合 `delete_extra`、`resume` 或自动重试。大目录可调高 `timeoutMs`。

### SSH 主机的其他认证方式

在主机设置中选择下列模式前，请独立核对并信任服务器指纹。它们强制严格检查，忽略外部 SSH 配置，跳过列表自动体检。手动命令、重试、摘要校验、持久隧道恢复和重连仍可能触发认证。

- **Keyboard-interactive / OTP** 只支持直连。打开手动验证终端，或在插件配置中为指定别名绑定可信的本地 OpenSSH Askpass 程序。下例中的别名、地址、端口和账号必须与主机记录一致。程序需要校验提示来源和内容，可读取 `DSH_SSH_ALIAS`，通过标准输出返回应答。不要将验证码写入工具参数或日志。插件不生成 OTP，也不处理任意推送审批。
- **FIDO2 / SSH Agent** 仅允许 OpenSSH 的 SK Ed25519 和 SK ECDSA 密钥。需预先配置安全密钥和代理，设备可能要求触摸。插件不负责注册设备或采集 PIN。
- **GSSAPI / Kerberos** 使用已有票据，关闭凭据委派。要求本机 OpenSSH 和服务端支持该方式。

2.7.0 的登录成功记录来自独立 PAM 端点和测试用 Askpass 程序。实物 OTP、FIDO2 设备和企业 Kerberos 票据仍需在对应环境中验证。配置示例中的应答程序需自行提供。

```yaml
config:
  keyboardInteractive:
    lab:
      host: lab.example.org
      port: 22
      username: alice
      executable: 'C:\Tools\askpass.exe'
```

### 迁移与修改主口令

1. 在设置页「加密备份与恢复」输入独立备份口令（至少 12 个字符）。默认 v1 包只含配置记录，包括已保存的口令。迁移时可勾选「完整备份」并再次确认，v2 包会加入库内 `keys/` 的密钥文件、库内 `known_hosts` 与持久隧道。最多 512 个密钥文件，文件合计上限 8 MiB，拒绝链接。库外文件、自定义指纹文件及外部凭据需另行迁移。
2. 在空库导入自己的可信备份。别名、密钥文件重名或指纹文件内容冲突会中止导入。库内路径会改为目标目录。主机列表可能触发连接测试。隧道默认暂停，用 `ssh_tunnel` 的 `list` 查 ID，再用 `action: "resume"` 和 `id` 重新启用持久转发，或用 `stop` 删除。暂停、恢复、重载和停止共用同一持久 ID。
3. 主口令库解锁后可输入旧口令并两次输入新口令。改密会用新口令重新保护同一数据密钥，更新 `key.json`。其他实例下次读库需要重新解锁。请先升级全部实例，旧版无法读取改密后的密钥文件。若配置过 `masterPassword`，需同步更新。旧密钥文件和旧备份仍须妥善保管。

### 管理 POSIX 主机的登录密钥

在主机编辑页展开「指纹与密钥」，选择已有密钥或生成新密钥。此版本起，生成记录与主机账号绑定，重启后仍可部署，完整备份可携带。更改地址、端口、账号或跳板会解除绑定。早期版本的未登记密钥仍可通过私钥路径使用。

轮换时先选新密钥、输入其保护口令，再选要替换的旧指纹。插件先部署并验证新密钥登录，再通过新连接精确移除旧条目。使用旧密钥登录时会先保存新认证，使用口令登录时保留原认证。若新登录失败，旧授权保留，新公钥可能已写入。单独撤销要求先切到可用的口令登录。只移除带插件标记且唯一匹配的行，拒绝修改有歧义的条目。本地私钥始终保留。

如果新密钥已经验证但清理中断，重新打开主机编辑页并展开「指纹与密钥」，输入新密钥口令并选择「重新验证并清理旧公钥」。插件会重新登录并核对两个指纹对应的授权行。旧行已删除且新行唯一匹配时可完成清理。若旧版本已切换凭据但没有待办，可重新选择同一对新旧密钥执行轮换。仅在人工核实远端状态后使用「仅清除待办」，该操作不会回滚凭据或撤销授权。

密钥管理仅支持 POSIX 目标，且只管理本版本起生成并登记的库内密钥。2026-12-26 的发布验证使用隔离保险库，在真实 CentOS 测试服务器的 `authorized_keys` 上验证了部署、轮换、轮换中断后的清理、重试和撤销，并在结束后恢复原文件且核对一致。首次轮换或撤销前，请保留独立可用的备用登录方式。「仅清除待办」不会撤销密钥；撤销会移除服务器授权，但不会擦除本地私钥。

**在哪里看到效果：** `ssh_run` / `ssh_probe` / `ssh_transfer` / `ssh_tunnel` 与 `ftp` 的调用会渲染成**终端卡片**——标题栏是「主机 · 命令」加一个状态点，下方是可滚动的等宽输出区。状态点：蓝=运行中、灰=成功、红=失败（含非零退出码）。

### FTP / FTPS / SFTP 站点

站点与 SSH 主机存在同一份加密保险库里，但**分表存放**（`vault.sites`）：别名空间互不干扰，所以同一台机器的 SFTP 端点和它的 SSH 记录可以共用一个名字。凭据（口令、私钥口令、`credentialRef`）与主机记录一样整体加密，工具输出里的地址与账号默认脱敏。

```text
ftp_sites action=add    alias=web host=ftp.example.com protocol=ftps ftps_mode=explicit username=deploy password=…
ftp_sites action=add    alias=share host=192.0.2.20 protocol=ftp username=anonymous
ftp_sites action=add    alias=nas  host=192.0.2.30 protocol=sftp username=root privateKeyPath=C:\keys\id_rsa rootPath=/volume1/web
```

| 协议 | 传输层 | 默认端口 | 说明 |
| --- | --- | --- | --- |
| `ftp` | 系统 `curl` | 21 | 明文；口令与内容都不过加密，保存时会提示 |
| `ftps` + `explicit` | 系统 `curl` | 21 | 先明文连接再用 `AUTH TLS` 升级，最常见 |
| `ftps` + `implicit` | 系统 `curl` | 990 | 一上来就是 TLS |
| `sftp` | OpenSSH `sftp` | 22 | 复用保险库的 `known_hosts` 与 askpass，可用密钥认证 |

`ftp` 工具的动作分三类：

- **看**：`list`（目录内容）、`stat`（大小与时间；FTP 上走 `SIZE`/`MDTM`，不下载内容）。
- **搬**：`upload` / `download`。除了单个 `local`+`path`，还能用 `files` 数组一次传多个（最多 64 个，每项独立成败、逐条列出结果）。`local` 的相对路径按会话工作目录解析，远端相对路径按站点的 `rootPath` 解析。
- **改**：`delete` / `mkdir` / `rmdir` / `rename`（`path` → `to`）/ `chmod`（部分 FTP 服务端才支持 `SITE CHMOD`）。

几条实现上的取舍：

- **口令不进 argv。** FTP 与 FTPS 的每次调用都是 `curl -K -`：账号、口令、URL、本地路径、`--quote` 指令全部经 stdin 以配置文件形式传入，命令行上只有 `-K -`。这一点与「用 `curl --user user:pass`」有本质区别——后者会把口令留在进程表里，同机的任何用户都能看到。SFTP 侧沿用 SSH 的 askpass 方案，批处理脚本里也没有凭据。
- **curl 的无参开关独占一行。** 配置文件里写 `silent = true` 会得到 `had unsupported trailing garbage` 并让整份配置解析失败；`silent`、`show-error`、`noproxy`、`ssl-reqd`、`insecure`、`ftp-create-dirs`、`head`、`list-only` 都必须单独成行。
- **列举目录的 URL 以 `/` 结尾。** 少了这个斜杠 curl 会先把它当成文件去 `SIZE`，失败信息与真实原因无关；而 `stat` 恰恰不能带斜杠，否则 curl 会尝试 `CWD` 一个文件。
- **`recursive` 只在 `sftp` 站点上生效。** FTP 协议本身没有递归传输，其余协议会**提前拒绝**并说明原因，而不是静默只传一个空目录。
- **批量上传的 `to` 是目标目录**，文件名沿用本地 basename；批量下载的每个 `local` 会先建好父目录。
- `create_dirs` 支持 FTP、FTPS 和 SFTP 上传。
- **错误分类指向「该改什么」**：TLS 握手、登录被拒、路径不存在、被动模式端口段被封、权限不足各有独立文案。curl 的数值错误码（`60` 证书校验、`67` 登录、`78` 远端不存在、`9` 进不了目录）先于文案匹配——Schannel 的英文消息随系统语言变化，只靠文字会漏判。

`ftp` 的管理动作（`list` / `stat` / `delete` / `mkdir` / `rmdir` / `rename` / `chmod`）与上传下载共用同一条执行路径：站点解析 → 口令解析（`credentialRef` 优先）→ 协议分发 → 失败分类。**SFTP 的批处理以 stdin 传入**（`-b -`），因此磁盘上不会留下任何临时脚本；批处理末尾固定补一条 `bye`，否则 `sftp` 读完 EOF 就退出、退出码永远是 0，失败会被彻底吞掉。

`ftp_sites` 的卫生细节：`ftps` 用自签证书时要么 `caCert` 指向 PEM，要么显式 `insecure: true`（会再提示一次风险）；`rootPath` 让「用户口中的 `/pub`」落在服务器 chroot 之内；`credentialRef` 可以从 DSH 凭据服务取口令，避免口令进会话日志。

### 设置界面

![新版 SSH 连接设置总览，展示主机搜索与筛选、系统图标、连接状态和 FTP 站点分区](assets/screenshot-settings.png)

「设置 → SSH 连接」使用独立的终端图标，页脚保留 GitHub 与 npm 项目外链。管理页包含：

- **主机概览与查找**：显示主机总数与当前可达数量，可手动刷新、按文字搜索，并按状态、认证方式或标签筛选。进入多选模式后，可批量测试当前列表中允许自动体检的主机；手动验证（OTP）专用主机不会被选中。
- **系统图标**。主机列表内置 49 种[本地 SVG 图标](assets/os-icons.md)。首次成功体检时，插件将识别结果存入加密主机记录。悬停查看系统名称和版本。自动体检复用缓存，点击「测试」、批量测试、刷新列表或运行 `ssh_probe` 可重新识别。连接失败时保留上次的图标。仅允许手动验证的主机仍需手动测试。
- **识别依据**。Linux 按顺序读取 `/etc/os-release`、`/usr/lib/os-release` 或旧版 `/etc/redhat-release`。优先匹配 `ID`，再按 `ID_LIKE` 的顺序匹配，悬停提示优先显示 `PRETTY_NAME`。其他平台读取 `uname -s`。Windows 主机请将远程 shell 设为 `cmd` 或 `powershell`，分别用 `ver` 或 CIM 读取版本。识别无需 root，也不会从别名、地址、账号或标签推断系统。未知系统显示通用终端。
- **手动指定**。在「编辑 → 高级连接设置 → 系统图标」选择图标，顶部可预览。部分 NAS 和虚拟化平台会上报基础发行版，可在这里指定设备图标。手动选择始终优先，切回「自动识别」即可使用最近的探测结果。图标不会改变远程 shell 或登录方式。卡片状态圆点独立显示连通性，悬停可看详情。
- **添加与编辑连接**共用独立表单。点击「添加连接」，或在主机的「更多操作」里选择「编辑」。先填写连接信息和登录认证，按需展开「指纹与密钥」（已保存的主机）、「高级连接设置」或「备注与标签」。已存密码默认保留，点击「更换密码」才需要输入新密码。改名时凭据随别名迁移。保存或取消后，列表保留原搜索和筛选条件。按 Esc 可取消，有未保存的修改时会先询问。
- **主机操作**中，测试按钮直接显示在列表里。「更多操作」还提供交互终端、手动验证（OTP）和删除。指纹与密钥在主机编辑表单内展开。删除前需要确认。
- **FTP 站点**单独列在最后一台 SSH 主机下方，支持添加、编辑、测试和删除 FTP、FTPS 与 SFTP 站点。添加或编辑站点与主机共用同一独立表单，编辑期间隐藏连接列表。主机搜索和筛选不影响站点列表。保存时仍会提示明文 FTP 或跳过证书校验的风险。
- **管理面板**通过顶部齿轮打开。「系统信息」显示插件版本、保险库保护方式和目录，可打开目录、重新检查虚拟机联动。「保险库管理」将 SSH 配置的「导入」「导出」并排显示。加密备份与恢复、操作审计、错误日志按需展开。
- **认证与密钥**：支持口令、私钥和 SSH Agent；可生成或上传私钥，由宿主写入保险库并收紧权限，也可对支持的 POSIX 主机制作公钥部署、轮换及撤销。
- **锁定与窄栏**：锁定后仍显示解锁入口与项目外链，但不显示主机、站点与保险库目录；窄侧栏下工具条、卡片及表单会换行重排。

![新版 SSH 连接编辑页，选用 SSH Agent 认证，高级连接设置中显示 Ubuntu 系统图标](assets/screenshot-connection-editor.png)

主机与站点共用同一编辑表单，站点按所选协议显示相应字段。

| 选择 | 会出现的字段 |
| --- | --- |
| 协议 `ftp` | 别名、地址、端口、账号、口令、远端根目录、备注、标签 |
| 协议 `ftps`（显式 TLS，或 990 端口的隐式 TLS） | 以上 + 「高级连接设置」里的 CA 证书路径、跳过证书校验 |
| 协议 `sftp` | 以上 + 登录认证方式：口令、私钥（可整份上传）或 SSH Agent |

端口留空就按协议默认值走（ftp 21、显式 FTPS 21、隐式 FTPS 990、sftp 22）；切换协议时默认端口会跟着切换，自定义端口保持不变——否则从 `ftp:21` 改成隐式 FTPS 会继续停在 21 上，握手必然失败而错误只说「TLS 失败」。

**站点卡片不自动体检。** 普通主机卡片一出现就各自探一次，站点则**只在点「测试连接」时才连**：每次测试都要真握手（FTPS 还要走 TLS），给一堆站点自动体检既慢，也会在服务器上留下成串的登录记录。因此站点卡片的圆点只反映本次会话里手动测过的结论，没测过时是中性灰，不会假装它可用。

**「测试连接」测的是「能列目录」。** 只握手不列目录的话，chroot 配错、`rootPath` 写错、被动端口段被封这几类最常见的现场故障都会漏报；列一次目录还顺手证明了数据通道真的通。

编辑站点时表单会先通过 `revealSite` 取回真实地址与根目录（列表里是脱敏值），否则一保存就把 `192.168.*.*` 写回保险库。凭据、`rootPath` 等字段「留空 = 保留原值」，只有显式清空才会删掉——任何一次不经过完整表单的保存都不该悄悄改变相对路径的含义。

### 界面语言

插件显示的所有文字都跟随 **设置 → 常规 → 语言**，这里没有另一套开关。

- 设置页与对话内的 SSH 卡片从宿主的 locale 服务取词，语言一换立刻跟着变。
- `/hosts` 输出、连接诊断、设置接口错误、保险库错误与后台任务状态都由 Host 生成；它们读取同一个持久偏好（`locale.preference`）并跟随之后的切换，只有在从未选择过语言时才退回请求的 `Accept-Language`。
- **面向模型的定义保持英文**：工具名、描述与参数 schema 属于模型接口，而不是界面。

### `/hosts` 命令

在输入框里以 `/` 开头，命令**不经模型**直接执行。

```
/hosts                    列出全部主机，按在线 / 离线分组
/hosts kali               探测一台
/hosts kali,win10         探测多台（中英文逗号都行）
/hosts kali; apt update   在 kali 上执行命令
/hosts kali,win10; uptime 在每台可达主机上执行
```

- 分隔符支持中英文：`,` 与 `，`、`;` 与 `；`
- 分号后如果写的是自然语言（例如「帮我看看磁盘」），命令**不会执行**，会提示你直接把它发给对话——命令的产出不回流给模型，这类请求不能走命令
- 输出渲染为**两张卡片**：连接状态、命令执行，各自独立亮灯
- **在 `/` 菜单里选中 `/hosts` 只是「认领」这个命令**：输入框里出现命令 token 与提示。再按一次回车＝无参执行（列出主机）；或者接着输入 `别名; shell 命令` 作为它的参数。想回到普通提示词，删掉这个命令 token 即可——在那之前输入的内容都会被当作命令参数
- **首条消息之前，结果显示在输入框上方。** DSH 把「整段记录只有命令行」的会话视为非活跃视图，所以全新会话里单独跑 `/hosts` 以前看起来像「什么都没发生」，要等发出第一条消息才看到卡片。插件现在会在会话仍空白时把这些 `/hosts` 卡片（含运行中状态）镜像到输入框上方的 dock；首条消息发出后由对话区接管，不会重复显示
- 无参执行只在体检缓存为空时现测，且并行、总预算 4 秒；即使多台主机不可达也能在几秒内给出结果

## 架构

### 双端形态

这是 **Host + Client 双端插件**，两半由不同机制加载：

| 半边 | 入口 | 加载方式 |
| --- | --- | --- |
| **Host** | `index.js` | Cordis 插件，经 `cordis.patch.yml` 插入 Loader |
| **Client** | `client.js` | 浏览器模块，经 `package.json` 的 `dsh.client` 声明后由宿主注入页面 |

Host 承担全部敏感操作：保险库加解密、调用本机 `ssh`、Web 路由、命令与工具注册。
Client 只做呈现与表单，不直接执行任何命令。

### 数据流

```mermaid
flowchart TB
    subgraph entry [入口]
        chat[对话 / 模型工具调用]
        settings[设置页表单]
        cmd["/hosts 命令"]
    end

    subgraph host [Host 半边 index.js]
        resolve[解析别名 → 取凭据 → 组装 ssh 参数]
        vault[(保险库<br/>AES-256-GCM 密文)]
        api["Web 路由 /ssh-vault/*"]
        exec[spawn 本机 ssh / scp]
    end

    subgraph client [Client 半边 client.js]
        toolcard[工具终端卡片]
        cmdcard["/hosts 双卡片"]
        form[连接管理表单]
    end

    proxy[远端主机]

    chat --> resolve
    cmd --> resolve
    settings -->|POST JSON| api
    form -->|同源 document-relative| api
    api --> vault
    resolve --> vault
    resolve --> exec
    exec -->|stdout / stderr| toolcard
    exec -->|stdout / stderr| cmdcard
    exec <--> proxy
```

三条约束贯穿整条链路：

1. **口令从不出现在命令行**——本地 ssh 经 `SSH_ASKPASS` 取口令；远端 sudo 经 stdin 预置缓存
2. **主机与站点记录加密存储**。`vault.json` 使用 AES-256-GCM。私钥文件、主机指纹、输出文件和日志单独存放。
3. **主机指纹默认保存在库内**。可通过 `knownHostsFile` 更改位置。

## 配置

插件默认**不需要任何配置**：`cordis.patch.yml` 里的 `config: {}` 可以保持空对象，Loader 条目的 `id` 固定为 `ssh-vault`。

行为受以下因素影响：

| 项 | 说明 |
| --- | --- |
| 保险库目录 | 默认 `$DSH_HOME/ssh-vault`；`DSH_HOME` 由 DSH 决定 |
| 密钥保护方式 | `dpapi`（Windows DPAPI，默认）或 `passphrase`（scrypt 派生，改密后保存受保护的数据密钥）。`file` 会把密钥以明文保存，只能显式选择，且不会被当作回退 |
| 超时 | `ssh_run` 默认 120 秒，可调，上限 30 分钟；`/hosts` 内的命令固定 120 秒 |
| 连通性体检 | 设置页与 `/hosts` 用 15 秒探测超时；后台每 5 分钟刷新缓存 |
| 诊断日志 | **默认关闭**。开启后（顶部齿轮 → 保险库管理 → 错误日志，或配置 `logging: true`）把工具与设置接口的报错写进 `<保险库目录>/logs/diagnostics.log`：带来源与堆栈、超过 512 KiB 轮转为 `.1`、形如 `password=…` 的口令字段自动替换成 `***`。开关状态保存在同目录的 `diagnostics.json`，重启后保持。需要改位置或大小写 `logging: { enabled, dir, maxBytes }` |
| 虚拟机联动 | 默认启用。通过 Cordis 管理关联。设置 `vmControl: false` 可关闭。 |

## API 与扩展点

宿主侧通过 `ctx.inject` 按可选依赖接入；缺失的服务不会导致插件报错，只是对应能力不启用。

### 模型工具（`ctx.tools.register`）

| 工具名 | 参数要点 |
| --- | --- |
| `ssh_hosts` | `action` 必填（list / show / add / update / remove / known / scan / trust / forget / audit）；`reveal` 控制地址与账号是否脱敏 |
| `ssh_run` | `host` / `hosts` / `tag` + `command` / `script` / `command_array` / `wait_for` / `detach_status`, `detach`, `detach_id`, `concurrency`, `sudo`, `timeoutMs`, `run_in_background` |
| `ssh_transfer` | `host` / `hosts` / `tag`, `direction`, `local`, `remote`, `concurrency`, `recursive`, `flatten`, `verify`, `resume`, `limit_kbps`, `retries`, `expected_bytes`, `method`, `dry_run`, `conflict`, `resolutions`, `confirm_sync` |
| `ssh_probe` | `host` / `hosts` / `tag`, `concurrency`, `timeoutMs`, `bindAddress`, `shell` |
| `ssh_tunnel` | `action` (start / list / resume / stop), `host`, `forwards`, `persist`, `id` |
| `ftp_sites` / `ftp` | FTP / FTPS / SFTP |

前台卡片定时读取最近 16,384 个字符，模型在结束时收到结果。

### 客户端槽位（`ctx.slots.register`）

| 槽位 | key | 作用 |
| --- | --- | --- |
| `settings.section` | `id: ssh-vault`、`order: 20`、`label` | 设置面板里的「SSH 连接」页 |
| `settings.section.icon` | `id: ssh-vault` | 该设置页的导航图标，以内联 SVG 绘制 |
| `sidebar.panellist` / `main` | `ssh-vault.files` | 侧栏入口和双栏文件管理器 |
| `conversation.session.panel.environment.row` | `id: ssh-vault.files` | 会话环境中的远端工作区入口 |
| `workspace.dialogs.directoryFlow` | `priority: -1` | 标准工作区目录选择流程中的远端目录入口 |
| `tool.call.toolview` | `ssh_run`、`ssh_probe`、`ssh_transfer` / `ssh_tunnel` / `ftp` | 把工具调用渲染成终端卡片 |
| `conversation.chat.commandview` | `hosts` | 把 `/hosts` 输出渲染成两张终端卡片 |



卡片注册都带 `locale: 'ssh-vault'`——也就是向宿主 locale 服务注册的命名空间——语言切换时卡片才会重新渲染、重新取词。

### 人类命令（`ctx.commands.register`）

| 命令 | 说明 |
| --- | --- |
| `/hosts` | 探测主机 / 在主机上执行命令。格式 `别名[,别名][; shell 命令]` |

命令的 `description` 与 `input.hint` **只在界面语言切换时重新注册**。`commands.register` 返回的 disposer 会销毁当前定义；在用户输入参数期间替换定义，输入框会失去命令上下文（退格失灵，需重启界面）。所以注册绝不由定时器或体检结果驱动；切语言是设置页里的主动操作、当时没有正在输入的命令，是唯一安全的替换时机。

### HTTP 路由（`ctx.webServer.register`）

挂载在 `/ssh-vault`（`kind: 'prefix'`，**无尾斜杠**），仅接受 `POST`。常规请求与响应使用 JSON，响应信封为 `{ ok: true, value }` 或 `{ ok: false, error }`。文件内容通过二进制流传输。

| 路径 | 作用 |
| --- | --- |
| `/ssh-vault/list` | 主机和站点列表（地址账号脱敏，不含口令） |
| `/ssh-vault/…` | `progress`, `identity`, `manageKey`, `terminal`, `lock`, `lockState`, `unlock`, `changePassword`, `backup`, `restore`, `importConfig`, `exportConfig`, `audit` |
| `/ssh-vault/vmLinks` / `/ssh-vault/vmCreate` | 关联管理与原生新建表单 |
| `/ssh-vault/save` | 新增 / 更新 / 改名 |
| `/ssh-vault/remove` | 删除 |
| `/ssh-vault/test` | 连接自检 |
| `/ssh-vault/reveal` | 返回未脱敏的地址与账号 |
| `/ssh-vault/files` | JSON 请求，用于浏览和修改远端条目，或关联远端目录。下载成功时返回文件流。 |
| `/ssh-vault/fileUpload` | 用 `application/octet-stream` 上传文件，元数据以 URI 编码的 JSON 放在 `X-SSH-Vault-File` 请求头。 |
| `/ssh-vault/remoteFolders` | 列出当前保险库保存的远端目录关联。 |
| `/ssh-vault/openVault` | 用系统文件管理器打开保险库目录 |
| `/ssh-vault/diagnostics` | 诊断日志状态与最近 40 条记录 |
| `/ssh-vault/setDiagnostics` | 开 / 关诊断日志（只接受布尔 `enabled`） |
| `/ssh-vault/clearDiagnostics` | 清空日志文件与内存缓冲 |
| `/ssh-vault/openLogs` | 用系统文件管理器打开日志目录 |
| `/ssh-vault/vmStatus` | 虚拟机兼容层的发现结果与契约校验（`refresh: true` 强制重新探测） |
| `/ssh-vault/vmImport` | 按白名单与冲突策略导入一台虚拟机的 SSH 接入信息 |

`openVault` 与 `openLogs` **不接受任何路径参数**，只能打开插件自己的目录。

每个请求都会在真正处理之前先过宿主 Connection 的信任栅栏：调用 `ctx.connection.requestRejection(req)`，与 `/api` 使用同一套 Host/Origin 校验与浏览器登录认证。被拒绝的请求得到 `401` / `403`，既不会接触保险库，也无法探测动作是否存在，因此 DNS rebinding 或跨站调用读不到主机数据、也触发不了探测。

### 关于 `ctx.systemPrompt.section`

**本插件未使用该扩展点。** 工具都在定义里自带 `description`，没有向系统提示词注入任何段落，因此不影响提示词长度或顺序。

## 与 `dsh-vm-control` 的兼容

在 DSH 中启用两个插件，打开虚拟机详情或「… → SSH 连接」。选已有主机并确认，或点「新建并关联」使用 SSH Vault 原生表单。重名（包括大小写差异）不会覆盖。旧导入的来源只作提示，需要手动选择。可随时更改或解除关联，原主机和凭据保留。

列表显示别名、最近一分钟的 SSH 检查结果和 VMware Tools 状态。Tools 状态缓存约 30 秒。刷新列表不连接 SSH。普通启动保持原样，「启动并检查 SSH」或「等待并检查 SSH」最多等待两分钟，可取消检查，电源状态不回滚。诊断只检查服务和主机密钥，不能证明账号能登录。

诊断要求 `vmrun list` 确认虚拟机正在运行。优先使用该 VMX 在 `staticIps` 配置的单个 IP，否则只取 VMware Tools 当前返回的地址。缺少 Tools 和静态地址时停止，不尝试旧地址、邻居或其他端口。仅支持直接连接。启用 Vault 的 `localTerminal: true` 后，可确认打开 DSH 所在 Windows 桌面的交互终端。

首次信任仅限地址未变时，请先在虚拟机控制台独立核对 SHA256 指纹。DHCP 变化时，先检查旧地址、新地址、端口和身份结果。旧密钥匹配且无冲突才可确认更新，确认有效两分钟且限用一次。提交时重新检查 VM、地址来源、指纹和记录版本。保留旧信任，新增匹配的密钥，清除原端点的远端目录关联、同步基线和探测缓存。身份不符、缺旧指纹、目标被占用或正在轮换密钥时不会迁移。

关联保存在 Vault 自己的加密主机记录中，使用独立关联 ID、规范化 VMX 路径摘要和可用的 VM UUID 摘要。改显示名、SSH 别名或 IP 不影响关联。同路径 UUID 改变需重新核实，移动 VMX 前请先解除关联。删除后重建同名主机、从备份恢复均不继承关联。手动更改主机地址、端口或跳板会要求确认解除关联。

联动要求同一 DSH 内的 Cordis `vmControlSsh` 和 `sshVaultVmEditor` 接口。`POST /vm-control/sshTools` 只读 Tools。`POST /ssh-vault/vmLinks` 处理列表、查看、关联、解绑、诊断、信任、迁移和连接，不接受凭据或指定网络目标。`POST /ssh-vault/vmCreate` 仅由 Vault 表单创建并关联。写入需宿主鉴权、VM 可写、`permissions.config` 和用户确认，启动另需 `permissions.power`。锁库请先解锁。Vault 缺失、版本过旧或 `vmControl: false` 时仍可复制 SSH 命令并独立管理虚拟机。

下文的目录探测、缓存、别名策略及 `vmImport` 仅用于旧版单次导入。新联动无需嵌套源码。运行 `npm test` 可验证 `test/vm-links.mjs` 和 `test/vm-editor.mjs`。

### 兼容范围

| 做 | 不做 |
| --- | --- |
| 识别 `<包根>/dsh-vm-control`、相邻目录、`-main` 源码检出，以及 `vmControl.dir` / `DSH_VM_CONTROL_DIR` | 不加载、不激活对方插件，也不调用它的 `apply` |
| 读清单、校验版本区间 `>=1.0.0 <2.0.0`、入口导出（`name` / `apply` / `inject: ['tools']`）、ESM 与 `engines.node` | 不注册 `vm_*` 工具、`/vm-control` 路由或 `/vm` 命令 |
| 提供 `POST /ssh-vault/vmStatus` 与 `POST /ssh-vault/vmImport` | 不代替虚拟机侧探测 VMware Tools 或客户机 IP |
| 把白名单字段写进本插件自己的加密保险库 | 不向外暴露保险库密钥、密文格式或口令 |
| 检测别名冲突，提供后缀与显式覆盖策略 | 不改写对方的源码、数据目录或设置 |

**边界一句话**：本插件只承认对方「整理好的 SSH 字段」，并以保险库主人的身份决定是否写入；对方的工具、路由与命令仍由宿主自己的 Loader 行加载。

### 加载顺序与命名空间

- 两边都由宿主按各自的 `cordis.patch.yml` 激活，**顺序无关**。兼容层第一次被查询时才读文件（惰性），结果缓存 30 秒；未找到时 5 秒后即可重试，因此「先装 SSH、后装虚拟机」不需要重启 DSH。
- 命名空间按前缀隔离：`ssh_*` / `/ssh-vault` / `/hosts` / `ssh-vault` 对 `vm_*` / `/vm-control` / `/vm` / `vm-control`。兼容层从不占用对方的名字，宿主同时加载两者不会出现「工具已存在」。
- 同一插件的多份副本被识别为 `duplicate-install` 警告（状态降级为 `degraded`，仍可导入），并明确列出实际使用的那一份。

### 识别失败的处置

| 状态 | 含义 | 导入接口 |
| --- | --- | --- |
| `ready` | 目录、版本、入口导出都符合契约 | 可用 |
| `degraded` | 可用，但有警告（多副本、可选服务缺失等） | 可用，结果带 `warnings` |
| `unavailable` | 没找到；或显式目录不存在 / 包名不符 | `compat-unavailable`，附已检查路径与手工添加的降级方式 |
| `incompatible` | 找到了，但版本越界、入口缺 `apply`、`inject` 缺 `tools`、模块 import 失败等 | `compat-incompatible`，附具体原因 |
| `disabled` | `vmControl.enabled: false` | `compat-disabled` |

无论哪种状态，`ssh_hosts` / `ssh_run` / `ssh_transfer` / `ssh_probe` / `ssh_tunnel` / `/hosts` / 设置页 / 原来的 `/ssh-vault/save` 都不受影响。兼容层失败不会抛到 `apply`，也不会阻止插件启动。

### 导入的字段与冲突语义

`vmImport` 只接受这些字段（其余忽略）：`alias`、`host`、`port`、`username`、`shell`、`description`、`tags`、`authType`、`password`、`privateKeyPath`、`passphrase`，外加兼容层自用的 `vmx`（虚拟机身份）、`aliasPolicy`、`confirm`。`sudoPassword`、`credentialRef`、`bindAddress` 与私钥上传**不在范围内**——那些需要用户在主机编辑表单里决定。

`aliasPolicy` 三种取值：

| 值 | 行为 |
| --- | --- |
| `reuse`（默认） | 目标别名已被占用且不是同一台虚拟机时**拒绝**，返回 `alias-conflict`，`details.suggestions` 给出 `-2` / `-3` 候选 |
| `suffix` | 自动改用第一个可用后缀，并在 `warnings` 里说明 |
| `overwrite` | 需要请求带 `confirm: true`（且 `vmControl.allowOverwrite` 不为 `false`）；成功后**不继承**旧记录的 `sudoPassword` / `credentialRef` / `bindAddress`，并删除同一台虚拟机挂在旧别名下的记录 |

同一台虚拟机（`vmx` 相同、别名相同）重复导入是**更新**而不是新增；换别名再导入会得到 `already-imported` 与既有别名，避免一台机器在保险库里出现两个入口。

### 配置

```yaml
vmControl:
  enabled: true          # false 时兼容层完全休眠
  dir: ''                # 显式插件目录；设置后排他，不再探测其它副本
  searchRoots: []        # 额外搜索根（每个根下找同名目录）
  aliasPolicy: reuse     # reuse | suffix | overwrite
  allowOverwrite: true   # overwrite 仍要求请求带 confirm: true
  cacheTtlMs: 30000      # 命中后的缓存时长
  retryTtlMs: 5000       # 未找到 / 不兼容时的重试间隔
  probeModule: true      # 是否 import() 入口模块校验导出
```

环境变量 `DSH_VM_CONTROL_DIR` 与 `vmControl.dir` 等价（配置优先）。

## 生命周期

### 启动

1. Loader 读 `cordis.patch.yml`，以 `id: ssh-vault` 插入插件条目
2. 宿主 `import` `index.js`，调用 `apply(ctx, config)`
3. `apply` 内完成：打开保险库、注册七个工具、（服务可用时）注册 Web 路由与 `/hosts` 命令、启动后台体检定时器；同时订阅 Host 设置文档，用于读取界面语言并跟随之后的切换
4. Client 半边由宿主按 `dsh.client` 声明注入页面，`apply` 里注册槽位，并向 locale 服务注册 `ssh-vault` 字典

### 卸载与资源回收

异步资源都包在 `ctx.effect` 里，Cordis 在销毁时逆序调用返回的清理函数：

- 工具与命令的 disposer（含切语言后的新命令定义）
- Web 路由的 disposer
- 设置文档订阅与启动重试定时器
- 后台体检的 `setTimeout` / `setInterval`
- 保险库句柄
- Client 的 locale 字典与槽位注册

保险库数据**不会因卸载而删除**，重新安装后仍可用。

### 热更新

两个半边的更新语义不同，这点容易踩坑：

| 改动位置 | 生效方式 |
| --- | --- |
| `client.js` 及槽位渲染 | 重装 bundle 后**刷新页面** |
| `index.js` / `lib/**` | **必须重启 DSH**，模块不会因重装而换代 |
| `package.json` 的 `version` | 设置页显示的版本号来自 Host 每次读取该文件 |

**不要用「槽位 id 没变」推断浏览器已加载新代码**——槽位注册状态反映的是宿主侧，不是页面里实际运行的模块。

## 已知限制

### 平台与认证

- **仅支持 Windows。** 数据密钥由 Windows DPAPI 保护，`SSH_ASKPASS` 辅助程序是 Windows 的 `.cmd`；因此仓库声明 `os: ["win32"]`。没有 Linux/macOS 模式：在那类平台上继续运行只能把密钥退化成明文 `key.json`，所以插件直接拒绝加载。SSH 的目标仍可以是 Linux/Unix 主机——限制的是运行 DSH 的这台机器。
- **默认 `dpapi`，也支持 `passphrase`**（主口令经 scrypt 派生密钥）。`file` 会把密钥以明文保存，只能显式选择，不是回退路径。
- 设置页支持口令、私钥和 SSH Agent 认证。
- **远端 shell 支持 bash / sh / cmd / powershell，且一台主机可声明多个。** 设置界面的「远程 shell」用逗号分隔，例如 `powershell,cmd`：同一个 Windows 主机既能用 PowerShell 跑结构化命令，也能用 cmd 跑只有 cmd 才认的老工具。每次调用用 `shell` 参数选择（`ssh_run` / `ssh_probe` / `ssh_transfer` / `ssh_tunnel` 都支持），省略时用第一个；显式指定未声明的 shell 会报错，不会静默换成别的。sudo 三态仅对 POSIX shell 生效；cmd / powershell 目标上 `sudo: true` 会直接报错而不是静默降级
- **sudo 的形态由目标状态决定，不是一种风格。** `wrap` 要求 `sudo -n` 本来就通（root 或 NOPASSWD）；需要口令时走 `script`，因此保险库里必须有该账号的 sudo 口令（`sudoPassword`，缺省复用登录口令）。`sudo: true` 的自动选择会参考 `ssh_probe` 最近一次的探测结论
- **cmd 目标的命令行不能含非 ASCII 字符。** ssh 传来的命令行由 cmd 按**系统代码页**解析，`chcp 65001` 只影响它之后的输出，命令行里的中文在解析阶段就已折成 `?`。需要中文请用 PowerShell 目标，或把载荷编码成 ASCII（PowerShell 的 `-EncodedCommand`）。PowerShell 目标上插件已固定输出编码为 UTF-8，中文可正常往返。反过来，`cmd` 原生命令的中文输出也受目标当前 OEM 代码页限制：在 CP437 主机上直接输出中文可能只收到 `????`；需要可靠中文或结构化输出时请选 PowerShell 目标，或在 cmd 中经 ASCII 编码的载荷调用 PowerShell。
- **cmd 目标统一用 `cmd.exe /Q /D /C <script>`。** 不带 `/C` 的 cmd 会进交互模式，Windows banner 与 `DESKTOP-xxx C:\...>` 提示符会混进 stdout；`/D` 关 AutoRun、`/Q` 关回显

### 并发

- **同一主机的连接在进程内串行化。** 每次调用都新建 SSH 连接，短时间一批——尤其并发 `scp`
  ——会触发 sshd 的连接数限制，并累积失败认证计数把账户推向锁定。后台任务不进这条队列，
  否则一个长任务会把该主机上其他调用全部堵死
- **每次调用都新建 SSH 连接，无法复用。** Windows 的 OpenSSH 客户端不支持
  `ControlMaster` / `ControlPersist`：`-G` 会照常回显这些配置项，但真正建连时报
  `getsockname failed: Not a socket`。所以每次调用都要重新握手；同一主机的串行化队列正是为此而设。
  确实需要连接复用，只能改用 WSL 里带 Unix domain socket 的 Linux ssh 客户端
- 保险库使用本机跨进程目录锁。同目录的新版实例会串行读写加密记录，等待上限 15 秒，可回收已退出进程的锁。仅适用于本地磁盘。并发编辑同一条记录仍可能以最后保存的内容为准。
- 同一 profile 内多个会话的写入串行化到事件循环，但仍不建议高频并发修改同一主机

### 账户锁定

Windows OpenSSH 对**已锁定**的账户是直接断开连接，而不是回 `Permission denied`，所以锁定
看起来像网络问题：端口通、banner 正常、然后被重置。遇到"端口通、banner 正常、就是连不上"，
先查账户再查防火墙——Windows 用 `net user <账号>`，Linux 用 `faillock --user <账号>`。
管理账号被锁会连密钥登录一起失效，做锁定策略实验时请保留第二条管理通道；`ssh_run` 在执行
会改动账户状态的命令前会给出警告。

### 主机密钥

默认 `accept-new` 会自动信任首次连接。需要核验时，连接前先设置 `hostKeyPolicy: "strict"`，通过可信渠道核对 SHA256 指纹后再确认信任。扫描仅支持直连主机。

### FTP / FTPS / SFTP

- FTP 和 FTPS 默认调用系统 `curl`。可通过插件配置 `curlExecutable` 指定可信的本机绝对路径，例如 `C:\Tools\curl\bin\curl.exe`。该程序会经 stdin 收到凭据，插件不会代为下载或自动替换。
- **FTP 没有递归传输。** 协议本身只认单文件 `RETR`/`STOR`，`recursive` 因此只在 `sftp` 站点上生效；其余协议提前拒绝，不会假装传完。需要整目录时可先在本地打包再上传。
- `create_dirs` 支持 FTP、FTPS 和 SFTP 上传。
- **绝对路径靠一条 `CWD /` 指令兜底。** curl 的 FTP URL 把 `/a/b` 当成**相对登录目录**的路径，而用户和模型说的 `/pub` 是从服务器根算起的。插件在每次调用前先用 `--quote "CWD /"` 把基准点挪到根，URL 与 `DELE`/`MKD` 指令里的绝对路径才与直觉一致。少了这一行，绝对路径会 550（`curl: (9) Server denied you to change to the given directory`）。
- FTPS 若报告 `522 SSL connection failed; session reuse required`，可指定支持 TLS 会话复用的 OpenSSL 版 curl，再测试列目录和传输。请保留证书校验。
- **`chmod` 依赖服务器实现。** 走 `SITE CHMOD`；不少服务器（尤其 Windows 上的 IIS FTP 与部分 NAS 固件）不认这个指令，会返回 `500`/`502`。这是服务器能力问题，不是路径问题。
- **列举的格式由服务器决定。** `list` 默认要长格式（`LIST`），输出列数与时间格式随服务器而变；`list_long: false` 可退到纯文件名列表。
- **没有站点级并发锁。** 同一个站点上多个调用会并发连上去（与 SSH 主机按别名排队不同）：FTP 站点普遍允许多连接，但被动端口段紧张的小型服务器上并发大文件传输可能被拒；批量传输本身是串行的。
- **明文 FTP 的信任边界与 SSH 不同。** `ftp://` 的口令和内容都明文过网，`ftp_sites` 在保存时会提示；`ftps` 的证书校验默认开启，`insecure: true` 才会关闭（保存时也会再提示一次风险）。

### 传输校验与续传

- POSIX 目标需要 `sha256sum` 或 `shasum -a 256`。续传读取长度需要 `wc -c`，校验下载前缀还需要 `head -c`。Windows 使用 PowerShell 和 .NET。`cmd` 目标通过 ASCII 编码命令调用 `powershell.exe`，不改变普通 cmd 命令的代码页限制。仅允许 SFTP 的目标无法执行校验命令。
- 默认校验续传会拒绝损坏前缀和大于源的目标。同长同内容时跳过数据复制。校验与写入之间请勿并发修改文件。显式 `verify: false` 会直接走 `reput` 或 `reget`，同长上传可能被客户端拒绝，较短的损坏文件可能续接后报告成功。`expected_bytes` 仅用于进度估算，不能替代校验。

### 输出与超时

- `ssh_run` 单次输出默认上限 200000 字符；超出上限时响应保留**开头与结尾**并在中间标出省略了多少字符——完整 stdout / stderr 会写进保险库目录下的 `outputs/`，响应里附上绝对路径，摘要与证据都不丢
- 命令超时或被取消时，结果首行是 **输出不完整** 的明确提示：部分输出照常保留，但会标明命令未跑完、远端进程可能仍在运行
- `ssh_run` 的脚本经 ssh 的 stdin 传入，不再受远端命令行长度限制；远端 argv 里只有固定的 `eval "$(cat)"`，命令文本不会出现在 `ps` 里
- `/hosts` 里每条命令最多回显 40 行
- `/hosts` 的命令超时固定 120 秒，不可配置
- 前台卡片定时读取最近 16,384 个字符，模型在结束时收到结果。

### 界面

- 「SSH 连接」的**导航图标由插件通过 `settings.section.icon` 槽位注册并用内联 SVG 绘制**，仍由宿主决定该槽位的呈现；界面不请求外部图片
- 命令参数**没有候选列表机制**（`CommandInputDescriptor` 只有 `hint` 和 `attachments`），因此 `/hosts` 无法弹出主机名补全
- 带 `input` 提示的命令从 `/` 菜单里选中时是**被认领而不是立即执行**：这是 DSH 的行为，插件绕不过去。提示（已双语）会写明再按一次回车即无参执行
- **DSH 不会把「只有命令行」的记录当作活跃视图。** `/hosts` 用上面说的输入框上方 dock 镜像补上了这个空档；这条内置规则对其余插件的命令依然成立
- **界面语言读自共享的 Host 设置**，因此同一 Host 接了多个浏览器时，最后写入的偏好生效；DSH Desktop 是单用户界面，这正是预期行为

### 待确认问题

以下内容本次未逐一验证，如需依赖请查源码或上游文档：

- DSH 是否有面向插件的统一「命令结果结构化字段」，用于替代当前 `─── 连接状态:ok ───` 这类文本分节标记
- 宿主是否会在未来版本为 `presentCall` / `presentResult` 接上消费方

## 安全边界

### 访问范围

| 类别 | 是否访问 | 说明 |
| --- | --- | --- |
| 文件系统 | **是** | 保险库目录（`vault.json`、`key.json`、`known_hosts`、上传的私钥副本）与用户指定的私钥路径；**不写** `~/.ssh` |
| 网络 | **是** | 出站 SSH（本机 `ssh` / `scp` 进程）；本机 HTTP 路由（同源，受 Host Connection 信任栅栏保护） |
| 终端 | **是** | spawn 本机 OpenSSH 客户端；`openVault` 会启动系统文件管理器 |
| 外部 API | **否** | 不请求任何第三方服务 |
| 用户数据 | **是** | 主机地址、端口、账号、口令、私钥、备注、标签 |

### 口令处理

- **本地 SSH**：经 `SSH_ASKPASS` 传给 ssh，不进命令行、不进进程列表
- **远端 sudo**：经 stdin 预置 sudo 缓存，不进远端命令行或 `ps`
- **落盘**：只有 AES-256-GCM 密文；数据密钥由 DPAPI 或 scrypt 派生密钥保护
- **模型上下文**：口令从不进入工具参数或返回值；设置界面录入的口令走 HTTP body，不进会话日志
- **`credentialRef`**：若主机记录指向 Harness 凭据存储的条目，口令在连接时读取，从不经过本插件

### 信任边界

Web 路由由 DSH 的 Web 服务器承载，并在处理前向 Host Connection 服务询问是否拒绝（与 `/api` 同一套 Host/Origin 栅栏与浏览器登录认证）。除此之外插件不做自己的鉴权，因此**不要把 DSH 的 Web 端口暴露到不可信网络**。

### 报告安全问题

见 [SECURITY.zh-CN.md](SECURITY.zh-CN.md)。

## 常见问题

**装完后在设置里看不到「SSH 连接」？**
先确认装对了 profile：`dsh plugin --profile <name> list`。然后重启 DSH——Client bundle 在页面引导时注入，仅刷新页面不够。

**工具调用报「路由不可用」，或设置页说「宿主进程仍在运行旧代码」？**
Host 侧代码已更新但进程没重启。重启 DSH。

**设置页的圆点一直是红的，但主机能 ping 通？**
圆点检测的是 **SSH 22 端口**，不是 ICMP。检查 `sshd` 是否运行、防火墙是否放行，以及保险库里的地址是否仍是当前地址。

**测试连接报「连接在 15000ms 内未建立」？**
同样指向网络层：地址变了、防火墙拦截，或主机活着但没起 `sshd`。与登录凭据无关。

**`/hosts` 输入时某个词下面有红色波浪线？**
命令名选 `hosts` 正是为此——输入框是 Lexical 编辑器，普通文本节点受浏览器拼写检查约束，`hosts` 是词典词而 `ssh` 不是。

**输入 `/hosts kali,win10` 后提示「未找到」？**
确认别名拼写与保险库里的完全一致（区分大小写）。`/hosts` 不带参数可列出全部有效别名。

**私钥上传被拒？**
三种常见原因：传了 `.pub` 公钥、传了 PuTTY 的 `.ppk`（需先 `puttygen` 转换）、文件没有 `BEGIN … PRIVATE KEY` 头。

**多台主机的命令输出混在一起看不清？**
用 `/hosts kali; 命令` 的形式，输出会分成「连接状态」和「命令执行」两张卡片。

**DSH 切成英文了，插件里还有中文？**
从 1.15.0 起所有界面文字都跟随 DSH 语言。升级后需要刷新一次页面（Client 半边）并重启一次 DSH（Host 半边）以加载新代码；之后在设置里切语言立即生效，不用再刷新。面向模型的工具定义按设计保持英文。

**Linux / macOS 能用吗？**
不能。数据密钥由 Windows DPAPI 保护，`SSH_ASKPASS` 辅助程序是 Windows 的 `.cmd`；非 Windows 上继续跑只能把密钥以明文落盘，所以插件直接拒绝加载。`package.json` 声明了 `os: ["win32"]`，在其它平台上安装会被拒绝。**远端**主机当然可以是 Linux/Unix——限制的只是运行 DSH 的这台机器。

**改了客户端代码但界面没变？**
刷新页面。改了 Host 代码则需重启 DSH。

## 贡献

见 [CONTRIBUTING.zh-CN.md](CONTRIBUTING.zh-CN.md)。核心红线：**零运行时依赖**（Host 侧只用 Node 内置模块，Client 侧只 require 宿主提供的 `react`）、不提交真实凭据与真实地址、口令不得进入命令行或会话日志。

```bash
npm test            # 免主机的回归
npm run test:live   # 需要真实主机的端到端用例
```

## 许可证

[MIT](LICENSE)

## 速查：启动 · 使用 · 停止 · 卸载

```bash
# 安装（指定 profile）
dsh plugin --profile desktop install dsh-ssh-vault
dsh plugin --profile desktop install .        # 在本地插件目录内执行

# 确认装在哪
dsh plugin --profile desktop list

# 重装以刷新已安装副本
dsh plugin --profile desktop remove dsh-ssh-vault
dsh plugin --profile desktop install dsh-ssh-vault

# 卸载
dsh plugin --profile desktop remove dsh-ssh-vault
```

**启动与停止**由 DSH 进程统一管理：启动 DSH 即加载，退出 DSH 即卸载。插件自身没有独立进程，也不常驻后台服务。

卸载**不会删除保险库**。数据仍在 `$DSH_HOME/ssh-vault`，重新安装后继续可用；如需彻底清除，手工删除该目录。

日常使用速查：

```
设置 → SSH 连接                管理主机、测试连通、打开保险库目录
/hosts                         列出主机与在线状态
/hosts kali                    探测一台
/hosts kali,win10; uptime      在多台上执行命令
（直接说话）                    让模型自己选主机并调用工具
```
