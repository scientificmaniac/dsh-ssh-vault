/**
 * SSH 保险库的浏览器半边：设置界面的连接管理页。
 *
 * 与 Host 侧一样保持零依赖、零构建——这里手写 React 元素，只 require 宿主提供的 'react'。
 * 数据经同源、document-relative 的 POST 走 `/ssh-vault/*`（见 lib/vault-api.js）。
 * 文案交给宿主的 locale 服务：注册 `ssh-vault` 命名空间的中英字典，slot 组件用宿主注入的 t，
 * 所以 DSH 里切换语言后设置页与对话内卡片会立刻跟着变；没有 locale 服务的老宿主退回按 <html lang> 判断。
 *
 * 安全性上值得注意的一点：口令通过 HTTP body 提交，**不进入会话日志**，
 * 这比让模型调用 `ssh_hosts add password=...` 更干净。
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-vault',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useContext, useEffect, useRef, useState } = React

    // —— 文案：全部经宿主的 locale 服务提供，这里只维护中英两份字典 ——
    const DICT = {
      zh: {
        fm: '远端文件',
        fmOpen: '文件管理',
        fmLocal: '本地',
        fmRemote: '远端',
        fmChoose: '选择文件夹',
        fmBrowse: '选择文件',
        fmDrop: '选择本地文件夹，或将文件拖到这里',
        fmConnect: '选择连接',
        fmStart: '选择上方的 SSH 主机或 FTP 站点',
        fmNoHosts: '请先在设置 → SSH 连接中添加主机或站点',
        fmLocked: '请先在设置 → SSH 连接中解锁保险库',
        fmName: '名称',
        fmSize: '大小',
        fmTime: '修改时间',
        fmEmpty: '此目录为空',
        fmSearch: '筛选文件',
        fmNone: '没有匹配的文件',
        fmPath: '目录路径',
        fmUp: '上一级',
        fmReload: '刷新',
        fmNew: '新建文件夹',
        fmCreateAndOpen: '创建并进入',
        fmRename: '重命名',
        fmUpload: '上传',
        fmDownload: '下载',
        fmReplace: '目标文件已存在，确认覆盖？',
        fmDelete: '确认永久删除下列远端条目？仅可删除文件和空目录。',
        fmUnsupported: '此条目不支持操作',
        fmTooBig: '单个文件不能超过 256 MiB',
        fmQueue: '传输队列',
        fmWaiting: '等待中',
        fmReading: '读取远端',
        fmSaving: '保存到本地',
        fmSending: '发送到宿主',
        fmWriting: '写入远端',
        fmReceiving: '接收中',
        fmSaved: '已完成',
        fmHanded: '已交给浏览器',
        fmFailed: '失败',
        fmCancelled: '已取消',
        fmClear: '清除记录',
        fmSkip: '已跳过',
        fmIdle: '双击文件即可传输，双击文件夹进入目录',
        fmSelect: '已选 {count} 项',
        fmItems: '{count} 项',
        fmSelectAll: '全选可见文件',
        fmOnline: '已连接',
        fmOffline: '未连接',
        fmClose: '关闭',
        fmNative: '浏览器将另行保存下载的文件',
        fmWorkspace: '远端工作区',
        fmAdd: '添加远端工作区',
        fmAttach: '添加到当前环境',
        fmPick: '选择此目录',
        fmCreate: '新建独立工作区',
        fmCreated: '工作区已添加',
        fmStaging: '从会话环境打开关联目录可直接编辑远端文件。本地暂存目录不会自动同步。',
        fmStale: '环境已变化，请重新打开后再试',
        fmExisting: '此目录已在环境中',
        fmUnknown: '本地文件操作失败',
        fmRetry: '重试',
        fmTarget: '传输路径',
        fmState: '状态',
        fmProgress: '进度',
        fmConfirm: '确认',
        fmTree: '目录树',
        fmConnectFailed: '无法读取目录，请检查连接和权限',
        fmUnsafe: '不支持该文件名或路径',
        fmChanged: '远端文件发生变化，请先刷新',
        fmExists: '目标已存在或源文件已变化',
        fmDisconnected: '请重新连接并刷新目录',
        fmPlain: '此站点使用明文 FTP',
        fmUnverified: '此站点未验证 FTPS 证书',
        fmPathHint: '输入绝对路径并按回车',
        fmPickLocal: '本地文件夹',
        fmLast: '返回上一页',
        fmForward: '前进',
        fmNewHint: '文件夹名称',
        secTitle: '连接安全',
        secRestricted: '权限受限',
        secHint: '勾选即允许。文件写入还需要读取权限。任意命令和交互终端仍拥有远端账号的权限。限制任一项后，仅可在设置中修改此连接。',
        sec_agent: '允许模型工具访问',
        sec_read: '浏览和下载',
        sec_write: '写入和删除',
        sec_command: '命令和探测',
        sec_terminal: '交互终端',
        sec_sudo: '插件代办 sudo',
        sec_jump: '作为跳板机',
        sec_tunnel: '建立隧道',
        secReadOnly: '仅浏览和下载',
        secFull: '全部允许',
        secExpires: '登录密钥到期日（UTC）',
        secDays: '提前提醒天数',
        secExpiryHint: '手动设置，仅在连接列表提醒。不会自动撤销密钥。',
        secDue: '密钥到期还剩 {n} 天',
        secExpired: '密钥已到期',
        auditQuery: '搜索工具、操作或操作者',
        auditStatus: '全部结果',
        auditFrom: '开始日期（UTC）',
        auditTo: '结束日期（UTC）',
        auditMore: '下一页',
        auditBack: '上一页',
        auditTotal: '第 {page} 页，共 {n} 条',
        audit_ok: '成功',
        audit_failed: '失败',
        audit_denied: '拒绝',
        audit_timeout: '超时',
        audit_cancelled: '取消',
        wsOpen: '打开远端工作区',
        wsLive: '直接读写远端',
        wsEmpty: '还没有关联目录。请在文件管理器选择连接并打开一个目录。',
        wsLink: '关联当前目录',
        wsLinkHint: '把当前目录加入远端工作区列表，并在 Host 建立空的本地暂存目录？不会自动复制文件。',
        wsSelect: '选择关联目录',
        wsSearch: '在工作区搜索文件名',
        wsSearchGo: '搜索',
        wsPartial: '已扫描 {count} 个目录，结果不完整。请缩小范围。',
        wsResult: '已扫描 {count} 个目录',
        wsCreate: '新建文本文件',
        wsFolder: '当前目录',
        wsPreview: '从左侧选择文件进行编辑，或新建文本文件。',
        wsHint: '保存会直接写入远端。DSH 自带的本地文件工具仍然使用暂存目录。',
        wsUse: '使用左侧目录树或搜索文件名，按回车搜索整个工作区。',
        wsRename: '输入新名称',
        wsName: '输入文本文件名',
        wsReadError: '无法读取目录，点击刷新重试。',
        ptyTitle: '内嵌 SSH 终端',
        ptyReady: '使用当前主机的账号启动交互式 SSH。关闭窗口或锁定保险库将断开会话。',
        ptyStart: '连接终端',
        ptyConnecting: '正在连接…',
        ptyConnected: '已连接终端',
        ptyClosed: '会话已结束',
        ptyFailed: '终端已断开或无法启动。请检查主机连接、权限和 DSH 终端服务。',
        ptyCloseAsk: '断开当前 SSH 会话？正在运行的程序可能受到影响。',
        ptyClear: '清屏',
        ptyReconnect: '重新连接',
        ptyPaste: '粘贴多行内容可能立即执行命令，仍要粘贴吗？',
        ptyDisconnected: '断开连接',
        ptyKeyboard: '按键直接发送至 SSH。手动验证可在终端输入口令或验证码。',
        fmPause: '暂停',
        fmPaused: '已暂停',
        fmResume: '续传',
        fmDiscard: '丢弃断点',
        fmDiscardAsk: '删除 Host 上的暂存文件和远端上传临时副本？不会删除目标文件。',
        fmDiscardLocal: '远端清理失败。仅丢弃 Host 断点？远端可能留有 .part 文件。',
        fmVerifying: '校验中',
        fmResumeMode: '分块续传',
        fmResumeAsk: '启用断点续传？超过 32 MiB 的文件会自动使用此模式。Host 会暂存未加密的文件，校验时最多需要两倍磁盘空间。暂停后会保留副本，直到传输成功或手动丢弃。',
        fmReselect: '请重新选择原上传文件。',
        fmNeedStorage: '浏览器不支持安全分块存储。请使用本机或 HTTPS 页面，并允许浏览器使用存储空间。',
        fmNoSpace: 'Host 暂存目录磁盘空间不足。',
        fmMismatch: '断点或文件内容不匹配。请核对原文件，必要时丢弃断点重新传输。',
        fmLargeLimit: '分块传输的单文件上限为 64 GiB。',
        fmCache: 'Host 暂存 {size}',
        fmLocalResume: '将使用当前选定的本地目录，未选择目录时将交给浏览器保存。',
        fmChooseSame: '选择原文件并继续',
        tcTarget: '连接',
        tc: '任务中心',
        tcOpen: '展开任务中心',
        tcFold: '返回文件',
        tcSearch: '筛选别名、文件名或任务 ID',
        tcAll: '全部',
        tcActive: '进行中',
        tcIssues: '需要处理',
        tcDone: '已结束',
        tcType: '任务',
        tcWhen: '开始时间',
        tcHosts: '{count} 台主机',
        tcCancel: '请求停止此任务？已经写入的数据不会回滚，远端命令可能仍在运行。',
        tcClear: '清除已结束的任务历史？可续传的任务将保留。',
        tcHint: '重启后保留最近 200 条已结束记录。中断的命令不会自动重跑，请先核对远端结果。',
        tcInterrupt: 'Host 已退出，远端结果未知。请先核对，再决定是否重试。',
        tcSync: '请重新预览同步并获取新的确认码。',
        tcJob: '本次 Host 的输出可通过原会话的 job_output 查看。',
        tcSent: 'Host 已发送文件，请检查本地保存结果。',
        tcExit: '退出码 {code}',
        tcCancelled: '已发出取消请求，远端结果请另行核对。',
        tcTime: '耗时 {time}',
        tcJobId: '任务 ID',
        tcEmpty: '没有符合条件的任务',
        tcCount: '进行中 {active} · 共 {count} 项',
        tc_command: 'SSH 命令',
        tc_upload: 'SSH 上传',
        tc_download: 'SSH 下载',
        tc_syncPreview: '同步预览',
        tc_syncApply: '执行同步',
        tc_webUpload: '文件上传',
        tc_webDownload: '文件下载',
        tc_terminal: '交互终端',
        tc_queued: '排队中',
        tc_running: '运行中',
        tc_cancelling: '正在取消',
        tc_completed: '已完成',
        tc_cancelled: '已取消',
        tc_interrupted: '已中断',
        tc_failed: '失败',
        tc_paused: '已暂停',
        tc_timeout: '操作超时',
        tc_transport: '连接中断',
        tc_registration: '任务登记失败',
        editOpen: '在线编辑',
        editDraft: '草稿',
        editPreview: '预览差异',
        editSave: '确认保存',
        editBack: '继续编辑',
        editSaved: '已保存并校验',
        editDirty: '未保存',
        editLines: '{count} 行',
        editNoNewline: '末尾无换行',
        editGap: '省略 {count} 行相同内容',
        editUnchanged: '没有改动',
        editDiscard: '放弃未保存的修改？',
        editReload: '载入远端版本',
        editRebase: '保留草稿继续合并',
        editCompareLatest: '最新远端 → 草稿',
        editCompareOriginal: '打开时 → 最新远端',
        editCompare: '远端 → 草稿',
        editConflict: '检测到冲突，未覆盖远端。请对照最新版本，手动合并后重新预览。',
        editRebased: '已保留草稿。请手动合并远端改动，再预览并确认保存。',
        editDownload: '下载草稿',
        editUnsupported: '仅支持 UTF-8 文本和统一的 LF 或 CRLF 换行格式。',
        editTooLarge: '在线编辑上限为 192 KiB、8,000 行。',
        editUnavailable: '文件已变更、被移除或不再可编辑，请刷新目录。',
        editUnverified: '远端已改名，但回读校验未完成。请重新打开文件核对。',
        editStage: '临时副本校验失败，未替换原文件。',
        editSaving: '正在校验并保存…',
        editLimitHint: 'UTF-8 · 最多 192 KiB / 8,000 行',
        editReviewHint: '将用临时副本替换原文件，所有者和访问权限可能变化。',
        vaultTools: '保险库管理',
        sshConfig: 'SSH 配置',
        importShort: '导入',
        exportShort: '导出',
        importConfig: '导入 SSH 配置',
        configPrompt: '仅导入固定主机，默认使用 SSH Agent 和严格指纹检查。请核对下方别名，确认后将自动测试连接。',
        skipped: '已跳过的段和指令',
        interactiveAuth: '手动验证（OTP）',
        openTerminal: '打开交互终端',
        terminalPrompt: '在运行 DSH 的 Windows 桌面打开独立 SSH 窗口？锁定保险库不会关闭该窗口。',
        exportConfig: '导出 SSH 配置',
        exportConfigPrompt: '导出明文主机地址、账号和连接参数？导出文件不包含口令、密钥或指纹。',
        auditTitle: '操作审计',
        auditEnabled: '记录操作摘要',
        auditHint: '只记录工具、别名、操作者和操作结果等元数据。最多显示 50 条，关闭后保留已有记录。',
        auditAlias: '按完整别名筛选',
        auditRead: '查询',
        auditDownload: '导出查询结果',
        auditWarning: '部分审计记录无法读取或写入。',
        backupTitle: '加密备份与恢复',
        backupHint: '默认只备份主机和站点。完整备份含库内密钥、指纹和暂停的隧道。库外文件和外部凭据需另存。请恢复到空库，冲突时取消导入。',
        fullBackup: '完整备份，包含库内私钥和已信任指纹',
        exportWarning: '持有完整备份和备份口令的人可以取得库内的全部私钥。确认导出？',
        changePassword: '修改主口令',
        newMaster: '新主口令，至少 12 个字符',
        repeatMaster: '再次输入新主口令',
        changedMaster: '主口令已更新。若曾配置启动口令，请同步更新。',
        backupPassword: '独立备份口令，至少 12 个字符',
        exportBackup: '下载加密备份',
        importBackup: '导入加密备份',
        downloadShort: '下载备份',
        restoreShort: '导入备份',
        importPrompt: '请仅导入自己的可信备份。导入后设置页将自动测试 SSH 主机。确认导入？',
        restored: '已导入 {hosts} 台主机、{sites} 个站点',
        invalidBackup: '无法读取备份文件，请检查格式与大小。',
        lock: '锁定保险库',
        unlock: '解锁',
        master: '主口令',
        lockHint: '保险库已锁定。首次使用时输入的主口令将用于创建保险库。',
        search: '按别名、备注或标签搜索主机',
        noMatches: '没有匹配的主机',
        jump: '跳板主机别名',
        compression: '启用压缩',
        editHost: '编辑连接',
        connection: '连接信息',
        osIcon: '系统图标',
        osAuto: '自动识别',
        osUnknown: '未知系统',
        osTerminal: '通用终端',
        osDetected: '识别结果为 {name}',
        login: '登录认证',
        advanced: '高级连接设置',
        notesTags: '备注与标签',
        connectDirect: '直连',
        retry: '重试',
        saving: '保存中…',
        discard: '有尚未保存的修改，确定放弃吗？',
        loadFailed: '无法读取连接信息',
        required: '请填写此项',
        invalidAlias: '别名只能包含英文字母、数字、点、下划线和短横线',
        duplicateAlias: '此别名已被使用',
        vmCreate: '新建并关联',
        vmSaveTimeout: '保存超时，请刷新关联状态后再试。',
        vmCreateConfirm: '保存到 SSH 保险库并关联这台虚拟机？首次连接前需核对主机指纹。',
        vmDetachConfirm: '更改地址、端口或跳板会解除虚拟机关联。确定继续？',
        vmLinked: '已关联虚拟机',
        vmLifecycle: '虚拟机连接管理可用',
        invalidPort: '请输入 1 到 65535 之间的整数',
        jumpLoop: '跳板路径不能重复经过同一台主机',
        jumpLimit: '最多支持 8 台跳板主机',
        otpDirect: 'OTP 只支持直连，请先取消跳板主机',
        agentHint: '使用 SSH Agent 中已加载的密钥。',
        otpHint: '仅支持直连。请先信任主机指纹，并配置应答程序或在交互终端输入验证码。',
        fidoHint: '请先信任主机指纹，并将安全密钥加载到 SSH Agent。',
        kerberosHint: '请先信任主机指纹，并确保 Kerberos 票据有效。',
        storedPassword: '已保存密码',
        storedCredential: '使用已关联的外部凭据',
        replacePassword: '更换密码',
        keepPassword: '保留原凭据',
        keySource: '私钥来源',
        localPath: '本机路径',
        upload: '上传文件',
        privateKey: '私钥路径',
        selectPrivateKey: '请选择私钥文件',
        keyFormats: '支持 OpenSSH 和 PEM，文件将存入保险库。',
        keepPassphrase: '留空保留原私钥口令',
        defaultShell: '多个 Shell 用逗号分隔，默认使用第一个。',
        tagsHint: '用逗号分隔',
        strict: '只连接已信任指纹的主机',
        identity: '指纹与密钥',
        identitySave: '请先保存连接和认证信息，再管理这台主机的指纹与密钥。',
        identityHint: '以下操作立即生效，取消编辑不会撤销。',
        identitySync: '暂时无法同步密钥状态。请重新读取后再保存。',
        loginKeys: '登录密钥',
        keySecret: '私钥口令',
        keyType: '密钥类型',
        useKey: '用于登录',
        trusted: '已信任',
        stored: '已保存的主机指纹',
        scan: '读取远端指纹',
        unknownKey: '暂无已保存的指纹',
        verifyHint: '扫描结果未经验证。请通过管理员或控制台独立核对指纹，再决定是否信任。',
        trust: '信任',
        forget: '移除',
        trustPrompt: '已通过可信渠道独立核对以下指纹，确认信任？',
        forgetPrompt: '确认移除以下指纹？同一地址和端口的 SSH 与 SFTP 连接会受影响。未启用严格检查时，下次连接可能自动接受新指纹。',
        keyPair: '生成登录密钥',
        generate: '生成密钥对',
        deploy: '部署公钥并测试登录',
        chooseKey: '选择已有密钥',
        previousKey: '要替换的旧密钥',
        cleanupBadge: '旧公钥待清理',
        pendingKey: '新密钥已验证，旧密钥仍可能登录。请输入新密钥口令，重新验证后清理旧公钥。',
        cleanupPrompt: '确认重新验证新密钥并清理下方旧指纹对应的授权？请保留独立的备用登录方式。',
        retryRotation: '重新验证并清理旧公钥',
        dismiss: '仅清除待办',
        dismissPrompt: '清除待办后，旧密钥仍可能登录服务器。此操作不会撤销旧公钥，也不会切回旧密钥。已独立核实远端授权并确认清除提醒？',
        dismissed: '已清除本地待办，远端未改动。',
        rotate: '验证新密钥并轮换',
        rotatePrompt: '确认先部署并验证新密钥，再移除下方旧指纹对应的公钥？若正在用旧密钥登录，将保存新密钥及其口令。',
        revoke: '撤销此公钥',
        revokePrompt: '确认通过已保存的口令登录并移除该公钥？本地私钥将保留。',
        revoked: '已移除远端公钥，本地文件仍保留。',
        rotated: '新密钥已验证，旧公钥已移除。',
        deployPrompt: '确认将此公钥添加到该账号的 authorized_keys？当前登录方式会保留。',
        verified: '验证成功。选择“用于登录”后，保存连接即可切换密钥。',
        keyHint: '输入新私钥的保护口令。私钥保存在保险库的 keys 目录，部署仅适用于 POSIX 主机。',
        sectionTitle: 'SSH 连接',
        heading: 'SSH 连接',
        intro: '凭据加密保存在本机，对话中使用别名连接。',
        systemInfo: '系统信息',
        keyFile: '密钥文件',
        vmError: '虚拟机联动检查失败',
        more: '更多操作',
        details: '连接详情',
        total: '共 {count} 台',
        reachable: '{count} 台可连接',
        refresh: '刷新连接状态',
        manage: '管理连接与保险库',
        quickSearch: '搜索主机',
        filters: '筛选',
        allStatuses: '全部状态',
        allAuth: '全部认证方式',
        allTags: '全部标签',
        reset: '重置',
        multi: '多选',
        done: '完成',
        selectAll: '全选当前列表',
        selected: '已选 {count} 台',
        testSelected: '测试所选连接',
        manualOnly: '此主机需单独测试',
        testShort: '测试',
        idle: '未检测',
        checking: '检测中',
        ok: '可连接',
        fail: '失败',
        version: '插件版本',
        tagList: '标签',
        keyMode: '密钥保护',
        vaultDir: '保险库位置',
        add: '添加连接',
        empty: '还没有配置任何主机。点「添加连接」开始。',
        loading: '加载中…',
        alias: '别名',
        host: '主机地址',
        port: '端口',
        username: '账号',
        authType: '认证方式',
        authPassword: '口令认证',
        authKey: '密钥认证',
        password: '密码',
        passwordKeep: '留空表示保持已保存的密码',
        keyUpload: '上传私钥文件',
        keyUploadHint: '私钥会保存到保险库目录并自动收紧权限，无需自己处理文件 ACL',
        keyUploaded: '已选择',
        certificatePath: 'SSH 用户证书路径（可选，.pub）',
        keyPath: '或填写私钥路径（运行 DSH 的机器上的绝对路径）',
        shell: '远程 shell',
        shellHint: '可填多个，用逗号分隔（如 powershell,cmd）；调用时用 shell 参数选择，省略则用第一个',
        description: '备注',
        tags: '标签（逗号分隔）',
        save: '保存',
        cancel: '取消',
        edit: '编辑',
        remove: '删除',
        test: '测试连接',
        testing: '测试中…',
        testOk: '连接正常',
        testFail: '连接失败',
        confirmRemove: '确定要删除 {alias} 吗？保险库中的凭据会一并移除。',
        noHostsForTest: '请先添加主机。',
        saved: '已保存',
        errorRequired: '请填写必填项。',
        transportError: '无法连接到宿主：路由不可用。',
        routeMissing: '宿主没有注册设置接口：插件文件已更新，但宿主进程仍在运行旧代码。请重启 DSH Desktop。',
        notAuthorized: '请求被宿主拒绝（未认证）。请刷新页面后重试。',
        chooseFile: '选择文件',
        noFileChosen: '未选择任何文件',
        openVault: '用资源管理器打开',
        openWorking: '正在打开…',
        openDone: '已打开',
        healthIdle: '尚未检测',
        keyIsPublic: '这是公钥，不能用于登录。请选择不带 .pub 后缀的私钥文件。',
        keyIsPpk: '这是 PuTTY 的 .ppk 私钥，OpenSSH 无法直接使用；请先用 puttygen 转换。',
        keyNotPrivate: '这不是 OpenSSH/PEM 私钥（缺少 BEGIN … PRIVATE KEY 头）。',
        keyTooLarge: '文件过大，不像是私钥。',
        keyReadError: '无法读取该文件。',
        passphrase: '私钥口令（可选）',
        passphraseHint: '私钥本身带密码时填写；留空表示私钥未加密。',
        passwordBadge: '已存密码',
        noPasswordBadge: '无密码',
        sudoBadge: 'sudo 口令',
        keyBadge: '密钥',
        agentBadge: 'agent',
        bindAddress: '出口源地址（可选）',
        updatedAt: '更新于',
        running: '执行中…',
        noOutput: '（无输出）',
        anyFailed: '有失败',
        shellLabel: 'shell',
        dockHint: '命令输出：发送第一条消息后并入对话记录',
        diagTitle: '错误日志',
        diagIntro: '默认不写日志。开启后，工具与设置接口的报错会记进下面的文件，排查连接失败时可以直接看。',
        diagEnable: '开启日志',
        diagDisable: '关闭日志',
        diagOn: '已开启',
        diagOff: '已关闭',
        diagPath: '日志文件',
        diagOpen: '打开日志目录',
        diagClear: '清空日志',
        diagCleared: '已清空',
        diagEmpty: '暂无日志记录。',
        diagHint: '口令不会写进日志：形如 password=… 的内容会被替换成 ***。',
        diagBusy: '处理中…',
        vmCompat: '虚拟机联动',
        vmCompatReady: 'dsh-vm-control v{version} · 导入可用',
        vmCompatUnavailable: 'dsh-vm-control 未安装 · 手动添加不受影响',
        vmCompatIncompatible: 'dsh-vm-control 不兼容 · 已拒绝自动对接',
        vmCompatDegraded: 'dsh-vm-control v{version} · 有警告',
        vmCompatDisabled: '已由配置关闭',
        vmCompatRecheck: '重新检查',
        vmCompatChecking: '检查中…',
        sitesTitle: 'FTP 站点',
        sitesIntro: '通过别名管理 FTP、FTPS 和 SFTP 文件传输。',
        sitesEmpty: '还没有配置任何 FTP 站点。',
        addSite: '添加站点',
        editSite: '编辑站点',
        siteHost: '站点地址',
        siteProtocol: '协议',
        siteFtpsExplicit: 'FTPS（显式 TLS）',
        siteFtpsImplicit: 'FTPS（隐式 TLS）',
        siteFtpWarning: 'FTP 明文传输账号、密码和文件，建议使用 FTPS 或 SFTP。',
        verifyCert: '校验证书',
        siteRootPath: '远端根目录',
        siteRootPathHint: '相对路径按它解析，例如 /www/site；留空表示服务器根',
        siteInsecure: '跳过证书校验',
        siteInsecureHint: '仅用于自签证书的实验环境；开启后不再验证服务器身份。',
        siteCaCert: 'CA 证书路径（可选）',
        siteConfirmRemove: '确定要删除站点 {alias} 吗？保险库中的凭据会一并移除。',
        siteTestOk: '站点可读',
        siteTestFail: '站点不可用',
        siteProtocolSftp: 'SFTP',
        siteProtocolFtp: 'FTP（明文）',
        siteProtocolFtps: 'FTPS',
        siteInsecureBadge: '不校验证书',
        siteCleartextBadge: '明文',
        siteRootBadge: '根目录',
        siteUpdatedAt: '更新于',
      },
      en: {
        fm: 'Remote files',
        fmOpen: 'File manager',
        fmLocal: 'Local',
        fmRemote: 'Remote',
        fmChoose: 'Choose folder',
        fmBrowse: 'Choose files',
        fmDrop: 'Choose a folder or drop files here',
        fmConnect: 'Choose connection',
        fmStart: 'Select an SSH host or FTP site above',
        fmNoHosts: 'Add a host or site in Settings → SSH connections',
        fmLocked: 'Unlock the vault in Settings → SSH connections',
        fmName: 'Name',
        fmSize: 'Size',
        fmTime: 'Modified',
        fmEmpty: 'Empty directory',
        fmSearch: 'Filter files',
        fmNone: 'No matching files',
        fmPath: 'Directory path',
        fmUp: 'Up one level',
        fmReload: 'Refresh',
        fmNew: 'New folder',
        fmCreateAndOpen: 'Create and open',
        fmRename: 'Rename',
        fmUpload: 'Upload',
        fmDownload: 'Download',
        fmReplace: 'Replace the existing file?',
        fmDelete: 'Permanently delete these remote files or empty folders?',
        fmUnsupported: 'Unsupported entry',
        fmTooBig: 'File exceeds 256 MiB',
        fmQueue: 'Transfers',
        fmWaiting: 'Queued',
        fmReading: 'Reading remote file',
        fmSaving: 'Saving locally',
        fmSending: 'Sending to host',
        fmWriting: 'Writing remotely',
        fmReceiving: 'Receiving',
        fmSaved: 'Completed',
        fmHanded: 'Sent to browser',
        fmFailed: 'Failed',
        fmCancelled: 'Cancelled',
        fmClear: 'Clear history',
        fmSkip: 'Skipped',
        fmIdle: 'Double-click a file to transfer it or a folder to open it',
        fmSelect: '{count} selected',
        fmItems: '{count} items',
        fmSelectAll: 'Select visible files',
        fmOnline: 'Connected',
        fmOffline: 'Disconnected',
        fmClose: 'Close',
        fmNative: 'Downloads are handled by the browser',
        fmWorkspace: 'Remote workspace',
        fmAdd: 'Add remote workspace',
        fmAttach: 'Add to this environment',
        fmPick: 'Choose this folder',
        fmCreate: 'Create separate workspace',
        fmCreated: 'Workspace added',
        fmStaging: 'Open a linked folder from the session environment to edit remote files directly. Local staging does not sync automatically.',
        fmStale: 'The environment changed. Reopen it and try again.',
        fmExisting: 'This folder is already in the environment',
        fmUnknown: 'Local file operation failed',
        fmRetry: 'Retry',
        fmTarget: 'Transfer path',
        fmState: 'Status',
        fmProgress: 'Progress',
        fmConfirm: 'Confirm',
        fmTree: 'Folder tree',
        fmConnectFailed: 'Cannot read folder. Check the connection and permissions.',
        fmUnsafe: 'Unsupported file name or path',
        fmChanged: 'Remote entry changed. Refresh first.',
        fmExists: 'Destination exists or source changed',
        fmDisconnected: 'Reconnect and refresh the directory',
        fmPlain: 'This site uses plain FTP',
        fmUnverified: 'FTPS certificate verification disabled',
        fmPathHint: 'Enter an absolute path and press Enter',
        fmPickLocal: 'Local folder',
        fmLast: 'Back',
        fmForward: 'Forward',
        fmNewHint: 'Folder name',
        secTitle: 'Connection security',
        secRestricted: 'Restricted',
        secHint: 'Checked actions are allowed. File writes also require read access. Commands and terminals retain the remote account’s privileges. Restricted connections can only be edited in Settings.',
        sec_agent: 'Allow agent tools',
        sec_read: 'Browse and download',
        sec_write: 'Write and delete',
        sec_command: 'Commands and probes',
        sec_terminal: 'Interactive terminal',
        sec_sudo: 'Plugin-assisted sudo',
        sec_jump: 'Use as a jump host',
        sec_tunnel: 'Start tunnels',
        secReadOnly: 'Browse and download only',
        secFull: 'Allow all',
        secExpires: 'Login key expiry (UTC)',
        secDays: 'Reminder days',
        secExpiryHint: 'Set manually for a reminder in this list. Keys are never revoked automatically.',
        secDue: 'Key expires in {n} days',
        secExpired: 'Key expired',
        auditQuery: 'Search tools, actions or owners',
        auditStatus: 'All outcomes',
        auditFrom: 'From (UTC)',
        auditTo: 'Through (UTC)',
        auditMore: 'Next',
        auditBack: 'Previous',
        auditTotal: 'Page {page} · {n} events',
        audit_ok: 'Success',
        audit_failed: 'Failed',
        audit_denied: 'Denied',
        audit_timeout: 'Timeout',
        audit_cancelled: 'Cancelled',
        wsOpen: 'Open remote workspace',
        wsLive: 'Live remote files',
        wsEmpty: 'No linked folders yet. Select a connection and open a directory in the file manager.',
        wsLink: 'Link current folder',
        wsLinkHint: 'Link this folder and prepare an empty local staging directory on the Host? Files will stay remote.',
        wsSelect: 'Select linked folder',
        wsSearch: 'Search workspace by name',
        wsSearchGo: 'Search',
        wsPartial: 'Scanned {count} folders. Results are partial. Narrow the search.',
        wsResult: 'Scanned {count} folders',
        wsCreate: 'New text file',
        wsFolder: 'Current folder',
        wsPreview: 'Select a file to edit or create a text file.',
        wsHint: 'Saves go directly to the remote host. Built-in local file tools still use staging.',
        wsUse: 'Browse the tree or press Enter to search the workspace by name.',
        wsRename: 'Enter a new name',
        wsName: 'Enter the text file name',
        wsReadError: 'Cannot read this folder. Refresh to retry.',
        ptyTitle: 'Embedded SSH terminal',
        ptyReady: 'Start interactive SSH with this host’s account. Closing the window or locking the vault disconnects the session.',
        ptyStart: 'Connect',
        ptyConnecting: 'Connecting…',
        ptyConnected: 'Terminal connected',
        ptyClosed: 'Session ended',
        ptyFailed: 'The terminal disconnected or could not start. Check the connection, permissions and DSH terminal service.',
        ptyCloseAsk: 'Disconnect this SSH session? Running programs may be affected.',
        ptyClear: 'Clear screen',
        ptyReconnect: 'Reconnect',
        ptyPaste: 'Pasting multiple lines may run commands immediately. Paste anyway?',
        ptyDisconnected: 'Disconnect',
        ptyKeyboard: 'Keystrokes go directly to SSH. Manual login accepts a password or one-time code in the terminal.',
        fmPause: 'Pause',
        fmPaused: 'Paused',
        fmResume: 'Resume',
        fmDiscard: 'Discard',
        fmDiscardAsk: 'Remove the Host cache and any staged upload? The destination file will be kept.',
        fmDiscardLocal: 'Remote cleanup failed. Discard only the Host cache? A remote .part file may remain.',
        fmVerifying: 'Verifying',
        fmResumeMode: 'Resumable',
        fmResumeAsk: 'Use resumable transfer? Files over 32 MiB use this mode automatically. The Host keeps an unencrypted temporary copy and may need twice the file size to verify it. Paused copies remain until completion or discard.',
        fmReselect: 'Select the original upload file again.',
        fmNeedStorage: 'Use a local or HTTPS page with browser storage enabled for resumable transfers.',
        fmNoSpace: 'The Host transfer cache is out of disk space.',
        fmMismatch: 'The content does not match the checkpoint. Check the original file or discard the checkpoint and restart.',
        fmLargeLimit: 'Resumable transfers support files up to 64 GiB.',
        fmCache: 'Host cache {size}',
        fmLocalResume: 'Uses the selected local directory or the browser download manager.',
        fmChooseSame: 'Select original and resume',
        tcTarget: 'Connection',
        tc: 'Task center',
        tcOpen: 'Expand task center',
        tcFold: 'Back to files',
        tcSearch: 'Filter by alias, file or job ID',
        tcAll: 'All',
        tcActive: 'In progress',
        tcIssues: 'Needs attention',
        tcDone: 'Finished',
        tcType: 'Task',
        tcWhen: 'Started',
        tcHosts: '{count} hosts',
        tcCancel: 'Stop this task? Existing changes will remain. The remote command may still be running.',
        tcClear: 'Clear history for finished tasks? Resumable transfers will be kept.',
        tcHint: 'The last 200 finished tasks survive restarts. Check remote results before rerunning interrupted commands.',
        tcInterrupt: 'Host stopped. Check the remote result before retrying.',
        tcSync: 'Preview the sync again to obtain a new confirmation.',
        tcJob: 'Use job_output in the original session to read output from this host instance.',
        tcSent: 'The host sent the file. Check the local save separately.',
        tcExit: 'Exit code {code}',
        tcCancelled: 'Cancellation requested. Check remote changes separately.',
        tcTime: 'Duration {time}',
        tcJobId: 'Job ID',
        tcEmpty: 'No matching tasks',
        tcCount: '{active} active · {count} total',
        tc_command: 'SSH command',
        tc_upload: 'SSH upload',
        tc_download: 'SSH download',
        tc_syncPreview: 'Sync preview',
        tc_syncApply: 'Sync apply',
        tc_webUpload: 'File upload',
        tc_webDownload: 'File download',
        tc_terminal: 'Terminal',
        tc_queued: 'Queued',
        tc_running: 'Running',
        tc_cancelling: 'Cancelling',
        tc_completed: 'Completed',
        tc_cancelled: 'Cancelled',
        tc_interrupted: 'Interrupted',
        tc_failed: 'Failed',
        tc_paused: 'Paused',
        tc_timeout: 'Timed out',
        tc_transport: 'Connection lost',
        tc_registration: 'Registration failed',
        editOpen: 'Edit text',
        editDraft: 'Draft',
        editPreview: 'Preview diff',
        editSave: 'Confirm save',
        editBack: 'Continue editing',
        editSaved: 'Saved and verified',
        editDirty: 'Unsaved',
        editLines: '{count} lines',
        editNoNewline: 'No final newline',
        editGap: '{count} unchanged lines',
        editUnchanged: 'No changes',
        editDiscard: 'Discard unsaved changes?',
        editReload: 'Load remote version',
        editRebase: 'Keep draft and merge',
        editCompareLatest: 'Latest remote → draft',
        editCompareOriginal: 'Original → latest remote',
        editCompare: 'Remote → draft',
        editConflict: 'Conflict detected. The remote file was left untouched. Compare versions, merge your changes and preview again.',
        editRebased: 'Draft retained. Merge remote changes manually, then review and confirm.',
        editDownload: 'Download draft',
        editUnsupported: 'Use UTF-8 text with consistent LF or CRLF line endings.',
        editTooLarge: 'Editing is limited to 192 KiB and 8,000 lines.',
        editUnavailable: 'The file changed, disappeared or is no longer editable. Refresh the directory.',
        editUnverified: 'The file was renamed but could not be verified. Reopen it to check the result.',
        editStage: 'Staged file verification failed. The original was left untouched.',
        editSaving: 'Checking and saving…',
        editLimitHint: 'UTF-8 · up to 192 KiB / 8,000 lines',
        editReviewHint: 'A staged copy will replace the file. Ownership and access rights may change.',
        vaultTools: 'Vault management',
        sshConfig: 'SSH config',
        importShort: 'Import',
        exportShort: 'Export',
        importConfig: 'Import SSH config',
        configPrompt: 'Import literal hosts with SSH Agent and strict host key checks. Verify these aliases before import. Settings will test the connections.',
        skipped: 'Skipped sections and directives',
        interactiveAuth: 'Manual login (OTP)',
        openTerminal: 'Open terminal',
        terminalPrompt: 'Open an SSH window on the Windows desktop running DSH? Locking the vault leaves this window open.',
        exportConfig: 'Export SSH config',
        exportConfigPrompt: 'Export plaintext addresses, usernames and connection options? Passwords, keys and fingerprints are excluded.',
        auditTitle: 'Operation audit',
        auditEnabled: 'Record operation metadata',
        auditHint: 'Records tools, aliases, operators and outcomes. Shows up to 50 events. Disabling keeps existing logs.',
        auditAlias: 'Exact alias filter',
        auditRead: 'Refresh',
        auditDownload: 'Export results',
        auditWarning: 'Some audit records could not be read or written.',
        backupTitle: 'Encrypted backup and restore',
        backupHint: 'Defaults to host and site records. Full backups add vault keys, trust and paused tunnels. Keep external files and credentials separately. Restore into an empty vault to avoid conflicts.',
        fullBackup: 'Full backup including vault private keys and trusted fingerprints',
        exportWarning: 'Anyone with this backup and its password can extract all vault key files. Export?',
        changePassword: 'Change master password',
        newMaster: 'New master password, at least 12 characters',
        repeatMaster: 'Repeat the new password',
        changedMaster: 'Master password updated. Update your startup password if configured.',
        backupPassword: 'Separate backup password, at least 12 characters',
        exportBackup: 'Download encrypted backup',
        importBackup: 'Import encrypted backup',
        downloadShort: 'Download',
        restoreShort: 'Import',
        importPrompt: 'Import only your own trusted backup. Settings will automatically test imported SSH hosts. Continue?',
        restored: 'Imported {hosts} hosts and {sites} sites',
        invalidBackup: 'Cannot read the backup. Check file format and size.',
        lock: 'Lock vault',
        unlock: 'Unlock',
        master: 'Master password',
        lockHint: 'Vault locked. On first use, the password you enter creates the vault.',
        search: 'Search hosts by alias, notes or tag',
        noMatches: 'No matching hosts',
        jump: 'Jump host alias',
        compression: 'Enable compression',
        editHost: 'Edit connection',
        connection: 'Connection',
        osIcon: 'System icon',
        osAuto: 'Detect automatically',
        osUnknown: 'Unknown system',
        osTerminal: 'Generic terminal',
        osDetected: 'Detected {name}',
        login: 'Sign-in',
        advanced: 'Advanced settings',
        notesTags: 'Notes and tags',
        connectDirect: 'Direct',
        retry: 'Retry',
        saving: 'Saving…',
        discard: 'Discard your unsaved changes?',
        loadFailed: 'Could not load connection details',
        required: 'Complete this field',
        invalidAlias: 'Use letters A–Z, numbers, dots, underscores or hyphens',
        duplicateAlias: 'This alias is already in use',
        vmCreate: 'Create and link',
        vmSaveTimeout: 'Save timed out. Refresh the link before trying again.',
        vmCreateConfirm: 'Save in SSH Vault and link this VM? Verify the host key before connecting for the first time.',
        vmDetachConfirm: 'Changing the address, port or jump host unlinks this VM. Continue?',
        vmLinked: 'Linked VM',
        vmLifecycle: 'VM connection management available',
        invalidPort: 'Enter a whole number from 1 to 65535',
        jumpLoop: 'A jump chain cannot visit the same host twice',
        jumpLimit: 'Use at most 8 jump hosts',
        otpDirect: 'OTP requires a direct connection. Remove the jump host first.',
        agentHint: 'Uses keys loaded in SSH Agent.',
        otpHint: 'Direct connections only. Trust the host key and configure a helper or enter the code in an interactive terminal.',
        fidoHint: 'Trust the host key and load your security key into SSH Agent.',
        kerberosHint: 'Trust the host key and make sure your Kerberos ticket is valid.',
        storedPassword: 'Password saved',
        storedCredential: 'Using linked credentials',
        replacePassword: 'Change password',
        keepPassword: 'Keep credentials',
        keySource: 'Private key source',
        localPath: 'Local path',
        upload: 'Upload file',
        privateKey: 'Private key path',
        selectPrivateKey: 'Select a private key file',
        keyFormats: 'OpenSSH and PEM files are stored in the vault.',
        keepPassphrase: 'Leave blank to keep the current passphrase',
        defaultShell: 'Separate shells with commas. The first is the default.',
        tagsHint: 'Separate with commas',
        strict: 'Require a trusted host key',
        identity: 'Fingerprints and keys',
        identitySave: 'Save the connection and sign-in settings before managing fingerprints and keys.',
        identityHint: 'These actions take effect immediately, even if you cancel the edit.',
        identitySync: 'Could not refresh the key status. Retry before saving.',
        loginKeys: 'Login keys',
        keySecret: 'Key passphrase',
        keyType: 'Key type',
        useKey: 'Use for sign-in',
        trusted: 'Trusted',
        stored: 'Saved host fingerprints',
        scan: 'Scan host keys',
        unknownKey: 'No saved fingerprints',
        verifyHint: 'Scanned keys are unverified. Confirm fingerprints with the administrator or console before trusting them.',
        trust: 'Trust',
        forget: 'Forget',
        trustPrompt: 'Have you independently verified this fingerprint and want to trust it?',
        forgetPrompt: 'Forget this fingerprint for all SSH and SFTP connections to this endpoint? Non-strict connections may automatically accept a new key.',
        keyPair: 'Generate login key',
        generate: 'Generate key pair',
        deploy: 'Deploy public key and test login',
        chooseKey: 'Select an existing key',
        previousKey: 'Old key to replace',
        cleanupBadge: 'Old key cleanup pending',
        pendingKey: 'The old key may still grant access. Enter the replacement passphrase to verify it again and finish cleanup.',
        cleanupPrompt: 'Verify the replacement again and remove the old authorization below? Keep an independent backup login.',
        retryRotation: 'Verify again and finish cleanup',
        dismiss: 'Dismiss reminder',
        dismissPrompt: 'The old key may still grant access after dismissal. This only clears the reminder. Have you independently checked remote authorization and confirmed dismissal?',
        dismissed: 'Reminder dismissed. Remote access unchanged.',
        rotate: 'Verify and rotate',
        rotatePrompt: 'Deploy and verify the new key, then remove the old public key below? If the old key is active, the new key and passphrase will be saved.',
        revoke: 'Revoke public key',
        revokePrompt: 'Use the saved password to remove this public key? The local key file will be retained.',
        revoked: 'Remote public key removed. Local files retained.',
        rotated: 'New key verified and old public key removed.',
        deployPrompt: 'Add this public key to authorized_keys? Current login settings will be preserved.',
        verified: 'Verified. Choose “Use for sign-in” and save the connection to switch keys.',
        keyHint: 'Enter a new key passphrase. Private keys are saved in the vault keys directory. Deployment requires a POSIX host.',
        sectionTitle: 'SSH Connections',
        heading: 'SSH Connections',
        intro: 'Credentials are encrypted locally. Connect by alias in chat.',
        systemInfo: 'System information',
        keyFile: 'Key file',
        vmError: 'VM check failed',
        more: 'More actions',
        details: 'Connection details',
        total: 'Hosts: {count}',
        reachable: '{count} reachable',
        refresh: 'Refresh connections',
        manage: 'Manage connections and vault',
        quickSearch: 'Search hosts',
        filters: 'Filter',
        allStatuses: 'All statuses',
        allAuth: 'All authentication types',
        allTags: 'All tags',
        reset: 'Reset',
        multi: 'Select',
        done: 'Done',
        selectAll: 'Select all shown',
        selected: '{count} selected',
        testSelected: 'Test selected',
        manualOnly: 'Test this host individually',
        testShort: 'Test',
        idle: 'Untested',
        checking: 'Checking',
        ok: 'Reachable',
        fail: 'Failed',
        version: 'Plugin version',
        tagList: 'Tags',
        keyMode: 'Key protection',
        vaultDir: 'Vault location',
        add: 'Add connection',
        empty: 'No hosts configured yet. Start with “Add connection”.',
        loading: 'Loading…',
        alias: 'Alias',
        host: 'Host address',
        port: 'Port',
        username: 'Account',
        authType: 'Authentication',
        authPassword: 'Password',
        authKey: 'Private key',
        password: 'Password',
        passwordKeep: 'Leave blank to keep the stored password',
        keyUpload: 'Upload private key file',
        keyUploadHint: 'The key is stored in the vault directory with its permissions tightened for you',
        keyUploaded: 'selected',
        certificatePath: 'SSH user certificate path (optional, .pub)',
        keyPath: 'Or give a private key path (absolute, on the machine running DSH)',
        shell: 'Remote shell',
        shellHint: 'Several allowed, comma separated (e.g. powershell,cmd); a call picks one with its shell parameter, first by default',
        description: 'Note',
        tags: 'Tags (comma separated)',
        save: 'Save',
        cancel: 'Cancel',
        edit: 'Edit',
        remove: 'Delete',
        test: 'Test connection',
        testing: 'Testing…',
        testOk: 'Connection OK',
        testFail: 'Connection failed',
        confirmRemove: 'Delete {alias}? Its credentials are removed from the vault too.',
        noHostsForTest: 'Add a host first.',
        saved: 'Saved',
        errorRequired: 'Fill in the required fields.',
        transportError: 'Cannot reach the host: route unavailable.',
        routeMissing: 'The host has no settings route: the plugin files are updated but the host process is still running the old code. Restart DSH Desktop.',
        notAuthorized: 'The host rejected the request (not authenticated). Refresh the page and try again.',
        chooseFile: 'Choose file',
        noFileChosen: 'No file chosen',
        openVault: 'Open in file manager',
        openWorking: 'Opening…',
        openDone: 'Opened',
        healthIdle: 'Not checked yet',
        keyIsPublic: 'This is a public key; it cannot be used to log in. Choose the private key without the .pub suffix.',
        keyIsPpk: 'This is a PuTTY .ppk key, which OpenSSH cannot use directly. Convert it with puttygen first.',
        keyNotPrivate: 'This is not an OpenSSH/PEM private key (no BEGIN … PRIVATE KEY header).',
        keyTooLarge: 'The file is too large to be a private key.',
        keyReadError: 'Could not read that file.',
        passphrase: 'Key passphrase (optional)',
        passphraseHint: 'Fill in when the key itself is encrypted; leave blank for an unencrypted key.',
        passwordBadge: 'password stored',
        noPasswordBadge: 'no password',
        sudoBadge: 'sudo password',
        keyBadge: 'key',
        agentBadge: 'agent',
        bindAddress: 'Source address (optional)',
        updatedAt: 'updated',
        running: 'Running…',
        noOutput: 'No output',
        anyFailed: 'Failed',
        shellLabel: 'shell',
        dockHint: 'Command output: it moves into the transcript after your first message',
        diagTitle: 'Error log',
        diagIntro: 'Nothing is logged by default. Turn it on to record tool and settings failures into the file below, which is the fastest way to diagnose a failing connection.',
        diagEnable: 'Turn on',
        diagDisable: 'Turn off',
        diagOn: 'On',
        diagOff: 'Off',
        diagPath: 'Log file',
        diagOpen: 'Open log folder',
        diagClear: 'Clear log',
        diagCleared: 'Cleared',
        diagEmpty: 'No entries yet.',
        diagHint: 'Passwords are never logged: anything shaped like password=… is replaced with ***.',
        diagBusy: 'Working…',
        vmCompat: 'VM integration',
        vmCompatReady: 'dsh-vm-control v{version} · import available',
        vmCompatUnavailable: 'dsh-vm-control not installed · manual setup unaffected',
        vmCompatIncompatible: 'dsh-vm-control incompatible · automatic adaptation refused',
        vmCompatDegraded: 'dsh-vm-control v{version} · warnings',
        vmCompatDisabled: 'disabled by configuration',
        vmCompatRecheck: 'Re-check',
        vmCompatChecking: 'Checking…',
        sitesTitle: 'FTP sites',
        sitesIntro: 'Transfer files by alias over FTP, FTPS or SFTP.',
        sitesEmpty: 'No FTP sites configured yet.',
        addSite: 'Add site',
        editSite: 'Edit site',
        siteHost: 'Site address',
        siteProtocol: 'Protocol',
        siteFtpsExplicit: 'FTPS (explicit TLS)',
        siteFtpsImplicit: 'FTPS (implicit TLS)',
        siteFtpWarning: 'FTP sends credentials and files in cleartext. Prefer FTPS or SFTP.',
        verifyCert: 'Verify certificate',
        siteRootPath: 'Remote root',
        siteRootPathHint: 'Relative paths resolve against it, e.g. /www/site; blank means the server root',
        siteInsecure: 'Skip certificate verification',
        siteInsecureHint: 'Only for lab setups with self-signed certificates; the server identity is no longer checked.',
        siteCaCert: 'CA certificate path (optional)',
        siteConfirmRemove: 'Delete site {alias}? Its credentials are removed from the vault too.',
        siteTestOk: 'Site is readable',
        siteTestFail: 'Site is unusable',
        siteProtocolSftp: 'SFTP',
        siteProtocolFtp: 'FTP (cleartext)',
        siteProtocolFtps: 'FTPS',
        siteInsecureBadge: 'no cert check',
        siteCleartextBadge: 'cleartext',
        siteRootBadge: 'root',
        siteUpdatedAt: 'updated',
      },
    }
    // —— 界面语言：交给宿主的 locale 服务 ——
    //
    // DSH 的客户端 locale 服务（`ctx.get('locale')`）提供 register(ns, { zh, en }) 注册字典、
    // bind(ns) 取 t(key, vars)；slot 注册时带 `locale: ns`，宿主就会把 t 作为 prop 传给组件，
    // 并在语言切换时换掉 t 的引用、按 revision 重新渲染该组件。
    // 老宿主没有这个服务，所以下面保留了 fallbackT：只在这种情况下按 <html lang> 猜中英。
    const NS = 'ssh-vault'
    const PROJECT_LINKS = [
      ['GitHub', 'https://github.com/scientificmaniac/dsh-ssh-vault'],
      ['npm', 'https://www.npmjs.com/package/dsh-ssh-vault'],
    ]
    const LocaleContext = React.createContext(null)

    /**
     * 兜底取词：没有 locale 服务（或组件不在 withLocale 内）时使用。
     * @param key - 字典键。
     * @returns 文案；两种语言都缺该键时返回键名本身。
     */
    const fallbackT = (key, vars) => {
      const lang = String(globalThis.document?.documentElement?.lang ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
      const template = DICT[lang]?.[key] ?? DICT.zh[key] ?? key
      return vars ? template.replace(/\{(\w+)\}/g, (match, name) => vars[name] ?? match) : template
    }

    /** 组件内取 t：优先用 withLocale 注入的那个；语言切换后它的引用会变，从而触发重渲染。 */
    const useT = () => useContext(LocaleContext) ?? fallbackT

    /**
     * 把要注册的 slot 组件包一层：宿主传进来的 t（注册选项带 `locale` 时才有）放进 context，
     * 老宿主没传就退回 fallbackT。
     * @param Component - 被注册的组件。
     * @returns 包了 LocaleContext.Provider 的组件。
     */
    function withLocale(Component) {
      return function LocaleRoot(props) {
        const t = props.t ?? fallbackT
        return h(LocaleContext.Provider, { value: t }, h(Component, props))
      }
    }

    // —— 配色：照搬宿主 primitives 的真实定义 ——
    //
    // 下面每个值都取自 @deepseek-ai/dsh-client-ui-primitives 的 Button.module.css 与
    // Input.module.css，不再凭 token 名字猜语义。之前的两处错误正是猜出来的：
    //   · 副按钮拿 `bg-layer-1` 当底色——宿主按钮其实是「透明底 + border-l3 描边」；
    //   · 主按钮用 `brand-primary` 配写死的白字——宿主用的是
    //     `button-primary-fill` 配 `label-primary-foreground`。
    // 表面色保留中性半透明回退，token 缺失时也不会落成看不清的底色。
    const C = {
      text: 'var(--dsw-alias-label-primary, currentColor)',
      textDim: 'var(--dsw-alias-label-secondary, currentColor)',
      textDimmed: 'var(--dsw-alias-label-dimmed, currentColor)',
      border: 'var(--dsw-alias-border-l3, rgba(127,127,127,0.45))',
      borderSubtle: 'var(--dsw-alias-border-l4, rgba(127,127,127,0.28))',
      inputBg: 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.10))',
      primaryFill: 'var(--dsw-alias-button-primary-fill, #4f7cff)',
      primaryText: 'var(--dsw-alias-label-primary-foreground, #ffffff)',
      radiusSm: 'var(--dsw-radius-sm, 6px)',
      radiusMd: 'var(--dsw-radius-md, 8px)',
      surface: 'rgba(127,127,127,0.08)',
      surfaceStrong: 'rgba(127,127,127,0.14)',
      ok: 'var(--dsw-alias-state-success-primary, #2e9e5b)',
      bad: 'var(--dsw-alias-state-error-primary, #d64545)',
    }

    const S = {
      page: { display: 'flex', flexDirection: 'column', gap: '14px', minWidth: 0, color: C.text, fontSize: '13px', lineHeight: 1.6 },
      h: { margin: 0, fontSize: '18px', fontWeight: 600, color: C.text, lineHeight: 1.45 },
      metaRow: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '2px', color: C.textDim, fontSize: '12px', minWidth: 0 },
      metaPath: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 },
      miniButton: {
        appearance: 'none', WebkitAppearance: 'none', boxSizing: 'border-box', flex: 'none',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        height: '22px', padding: '0 8px',
        border: `0.5px solid ${C.border}`, borderRadius: C.radiusSm,
        color: C.text,
        font: 'inherit', fontSize: '11px', lineHeight: '16px', cursor: 'pointer', whiteSpace: 'nowrap',
      },
      button: {
        // 与宿主 .button / .outline 对齐：透明底、0.5px 描边、继承的文字色。
        appearance: 'none', WebkitAppearance: 'none', boxSizing: 'border-box',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
        height: '28px', padding: '0 10px',
        border: `0.5px solid ${C.border}`, borderRadius: C.radiusSm,
        color: C.text,
        font: 'inherit', fontSize: '12px', lineHeight: '18px', cursor: 'pointer', whiteSpace: 'nowrap',
      },
      primary: {
        // 与宿主 .primary 对齐：专用填充色与专用前景色，都不写死。
        border: 'none', color: C.primaryText,
      },
      danger: { borderColor: C.bad, color: C.bad },
      card: { border: `0.5px solid ${C.borderSubtle}`, borderRadius: C.radiusMd, background: C.surface, padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' },
      // 分区之间用一条分隔线划开：主机与 FTP 站点是两套独立的概念，
      // 只靠间距分隔时，滚到中间会分不清哪些卡片属于哪一节。
      section: { display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '14px', borderTop: `1px solid ${C.border}` },
      sectionHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' },
      sectionTitle: { margin: 0, fontSize: '14px', fontWeight: 600, color: C.text },
      row: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' },
      label: { fontSize: '12px', color: C.textDim },
      input: {
        // 与宿主 .wrap / .input 对齐：bg-layer-1 底、border-l4 描边、label-primary 字。
        boxSizing: 'border-box', height: '28px', width: '100%', padding: '0 8px',
        border: `0.5px solid ${C.borderSubtle}`, borderRadius: C.radiusSm,
        background: C.inputBg, color: C.text, font: 'inherit', fontSize: '12px',
      },
      hint: { fontSize: '11px', color: C.textDim },
      error: { color: C.bad, fontSize: '12px' },
      okText: { color: C.ok, fontSize: '12px', fontWeight: 600 },
      badText: { color: C.bad, fontSize: '12px', fontWeight: 600 },
      pre: {
        margin: 0, padding: '8px', borderRadius: C.radiusSm, background: C.inputBg, border: `0.5px solid ${C.borderSubtle}`,
        fontSize: '11.5px', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '200px', overflow: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      },
      footer: { color: C.textDimmed, fontSize: '11px' },
      dot: { width: '8px', height: '8px', borderRadius: '50%', flex: 'none' },
    }

    /** 连通状态点：灰=未测、黄=检测中、绿=通、红=不通。 */
    const HEALTH_DOT = {
      idle: { background: C.textDim },
      checking: { background: 'var(--dsw-alias-state-warn-primary, #c98a12)' },
      ok: { background: C.ok },
      fail: { background: C.bad },
    }

    /**
     * 连通状态点的悬停说明。
     * @param entry - 该主机的体检结果，未检测时为 undefined。
     * @param t - 当前语言的取词函数。
     * @returns 说明文本。
     */
    function healthTitle(entry, t) {
      if (entry === undefined) return t('healthIdle')
      if (entry.status === 'checking') return t('testing')
      const head = entry.status === 'ok' ? t('testOk') : t('testFail')
      return entry.detail ? `${head}：${entry.detail}` : head
    }

    // 侧栏使用宿主前景色。
    function SshSettingsIcon({ size = 16 } = {}) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        style: { display: 'block', flex: 'none' },
      },
      h('path', { d: 'M10 19H4.5A2.5 2.5 0 0 1 2 16.5v-10A2.5 2.5 0 0 1 4.5 4h14A2.5 2.5 0 0 1 21 6.5V8M6 9l3 2.5L6 14' }),
      h('rect', { x: 13, y: 14, width: 9, height: 7, rx: 1.6 }),
      h('path', { d: 'M15 14v-1.5a2.5 2.5 0 0 1 5 0V14' }))
    }

    const GLYPHS = {
      pause: 'M8 5v14m8-14v14',
      tree: 'M3 3h6v5H3ZM13 9h8v5h-8ZM13 17h8v5h-8ZM6 8v11h7M6 11h7',
      cloudFolder: 'M13 18H4a2 2 0 0 1-2-2V5a1 1 0 0 1 1-1h6l2 3h9a1 1 0 0 1 1 1v3M11 19a3 3 0 0 1 1.9-5.3 4 4 0 0 1 7.6.8 2.8 2.8 0 0 1-.4 5.5h-7.2A3 3 0 0 1 11 19Z',
      monitor: 'M3 4h18v13H3ZM12 17v4M8 21h8',
      server: 'M3 4h18v6H3ZM3 14h18v6H3ZM6 7h.5M6 17h.5',
      file: 'M5 2h9l5 5v15H5ZM14 2v6h5M8 12h8M8 16h6',
      left: 'M21 12H3m7-7-7 7 7 7',
      right: 'M3 12h18m-7-7 7 7-7 7',
      parent: 'M12 21V3m-7 7 7-7 7 7',
      newFolder: 'M12 19H2V5h7l2 2h11v5M18 14v8m-4-4h8',
      tick: 'M4 12l5 5L20 6',
      refresh: 'M20 10A8 8 0 0 0 6.5 6L4 9m0-5v5h5m-5 5a8 8 0 0 0 13.5 4l2.5-3m0 5v-5h-5',
      settings: 'M10 2h4l.7 2.4 2.2 1.3 2.5-.5 2 3.6-1.7 1.9v2.6l1.7 1.9-2 3.6-2.5-.5-2.2 1.3L14 22h-4l-.7-2.4-2.2-1.3-2.5.5-2-3.6 1.7-1.9v-2.6L2.6 8.8l2-3.6 2.5.5 2.2-1.3L10 2Zm5.4 10a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 0 1 6.8 0Z',
      search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5',
      plus: 'M5 12h14M12 5v14',
      filter: 'M3 6h3m5 0h10M3 17h10m5 0h3M11 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
      select: 'M17 3H6Q3 3 3 6v12q0 3 3 3h12q3 0 3-3v-7M8 11l4 4 9-10',
      close: 'M6 6l12 12M18 6 6 18',
      up: 'M6 15l6-6 6 6',
      down: 'M6 9l6 6 6-6',
      more: 'M5 12h.02M12 12h.02M19 12h.02',
      external: 'M14 4h6v6M20 4 10 14M10 5H5v14h14v-5',
      edit: 'M4 16 16.5 3.5a2 2 0 0 1 3 3L7 19l-4 1Zm10-10 3 3',
      key: 'M16 14a6 6 0 1 0-6-6q0 1 .3 2L3 17v4h4v-3h3l4.3-4.3Q15 14 16 14Z M17.5 6.5h.1',
      ssh: 'M4 5l7 7-7 7m9 0h7',
      folder: 'M2 19V5h7l2 2h11v12Z',
      backup: 'M3 4h18v5H3ZM5 9v11h14V9M10 13h4',
      audit: 'M6 3h12v18H6ZM9 8h6m-6 4h6m-6 4h3',
      log: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7.5v5M12 16v.3',
      remove: 'M3 6h18M9 6V3h6v3m-9 0 1 15h10l1-15m-8 4v7m4-7v7',
      info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5M12 8h.01',
    }

    const icon = (name, size = 16) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: name === 'more' ? 3.8 : 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
      'aria-hidden': true, style: { flex: 'none' },
    }, h('path', { d: GLYPHS[name] }))

    // 本地图标表，按名称排序。仅使用预置的路径和颜色，远端名称只作为文本展示。
    const OS_ICONS = {
      // SVG sources and attribution: assets/os-icons.md
      alinux: ['Alibaba Cloud Linux', '#ff6a00', 'M3.996 4.517h5.291L8.01 6.324 4.153 7.506a1.668 1.668 0 0 0-1.165 1.601v5.786a1.668 1.668 0 0 0 1.165 1.6l3.857 1.183 1.277 1.807H3.996A3.996 3.996 0 0 1 0 15.487V8.513a3.996 3.996 0 0 1 3.996-3.996m16.008 0h-5.291l1.277 1.807 3.857 1.182c.715.227 1.17.889 1.165 1.601v5.786a1.668 1.668 0 0 1-1.165 1.6l-3.857 1.183-1.277 1.807h5.291A3.996 3.996 0 0 0 24 15.487V8.513a3.996 3.996 0 0 0-3.996-3.996m-4.007 8.345H8.002v-1.804h7.995Z'],
      almalinux: ['AlmaLinux', '#208ac0', 'M23.994 15.133c.079 1.061-.668 1.927-1.69 2.005a1.8 1.8 0 0 1-1.928-1.651c-.078-1.062.63-1.849 1.691-1.967 1.023-.078 1.849.59 1.927 1.613zm-12.623 4.955c-.944 0-1.73.786-1.73 1.809 0 1.14.747 1.848 1.887 1.848.904-.04 1.691-.865 1.691-1.809 0-.983-.904-1.848-1.848-1.848zm1.061-9.675c-.039-.865-.078-1.73.08-2.556.156-.944.314-1.887.904-2.674.707-.983 1.809-.944 2.399.118.314.511.432 1.062.471 1.652 0 .354.158.432.472.393.944-.157 1.888-.157 2.792.197.118.039.236.118.394 0 .314-.276.393-1.652.196-2.006-.354-.63-.904-.55-1.455-.55-.629.039-1.18-.158-1.612-.67-.393-.471-.511-1.06-.59-1.65-.04-.276-.079-.512-.315-.709-.55-.55-1.809-.432-2.477.118-2.556 2.045-2.989 5.467-1.534 8.18.04.118.118.236.275.157zm7.984 3.658c.354-.511.865-.747 1.415-.983a.973.973 0 0 0 .59-.472c.354-.669-.078-1.81-.747-2.36-2.595-2.006-5.938-1.612-8.18.433-.118.078-.157.196-.078.314.786-.236 1.612-.472 2.477-.51.905-.08 1.848-.158 2.753.235 1.14.472 1.337 1.534.472 2.36-.393.393-.905.668-1.455.825-.315.08-.354.236-.236.551.354.865.59 1.77.472 2.753-.04.157-.079.275.078.393.354.236 1.691 0 1.967-.275.511-.472.314-1.023.196-1.534-.157-.63-.078-1.219.276-1.73zm-7.197-2.045c-.118-.079-.197-.118-.315 0 .472.708.905 1.455 1.259 2.241.314.866.668 1.73.55 2.714-.118 1.18-1.1 1.69-2.123 1.101-.511-.275-.905-.669-1.22-1.14-.196-.276-.393-.276-.629-.08-.747.63-1.533 1.102-2.516 1.26-.158 0-.315 0-.394.157-.118.393.472 1.612.826 1.809.59.354 1.062 0 1.534-.276.55-.314 1.101-.432 1.73-.236.59.197.983.63 1.337 1.102.158.196.315.353.63.432.747.197 1.77-.59 2.084-1.376 1.18-3.028-.157-6.135-2.753-7.708zm-2.556 2.438c.472-.669.826-1.416.983-2.202-.157-.04-.197.04-.315.078-.904.944-1.848 1.849-3.067 2.478-.472.236-.983.433-1.534.433-.865 0-1.376-.551-1.298-1.416a2.92 2.92 0 0 1 .787-1.849c.236-.275.236-.432-.04-.668-.786-.55-1.494-1.22-1.848-2.124-.078-.275-.275-.275-.51-.157a4.293 4.293 0 0 0-.434.236c-1.022.63-1.14 1.416-.275 2.28.63.63.944 1.338.708 2.203-.118.433-.354.747-.63 1.101a.95.95 0 0 0-.235.787c.079.747.826 1.494 1.73 1.573 2.517.236 4.562-.63 5.978-2.753zm-4.68-5.152c1.376 1.18 3.067 1.455 4.837 1.377.157 0 .315 0 .354-.118.04-.197-.157-.197-.275-.236-.826-.354-1.691-.63-2.438-1.14S6.848 8.25 6.534 7.266c-.236-.747.078-1.415.825-1.651.669-.236 1.337-.236 1.967 0 .393.157.55.078.629-.354.118-.747.354-1.455.826-2.085.55-.786.55-.865-.354-1.376-.04 0-.04-.04-.079-.04-.865-.471-1.534-.196-1.848.709-.472 1.376-1.377 1.887-2.832 1.612-.196-.04-.393-.079-.472-.079-.747.118-1.18.55-1.297 1.14-.158 1.81.786 3.107 2.084 4.17zm-2.32 3.658c-.079-.944-1.023-1.652-2.045-1.534-.905.079-1.691 1.022-1.613 1.966.08.983 1.023 1.77 1.967 1.652 1.14-.079 1.73-1.18 1.69-2.084zm15.18-8.298c.943-.079 1.73-.983 1.651-1.927-.078-.983-1.022-1.77-2.005-1.691-1.023.079-1.73.983-1.652 1.966s.983 1.73 2.006 1.652zm-12.27-.826c1.062-.157 1.77-1.023 1.652-2.045C8.107.897 7.163.149 6.18.267c-1.062.118-1.691.944-1.573 2.085.118.865 1.061 1.612 1.966 1.494z'],
      alpine: ['Alpine Linux', '#237aa8', 'M5.998 1.607L0 12l5.998 10.393h12.004L24 12 18.002 1.607H5.998zM9.965 7.12L12.66 9.9l1.598 1.595.002-.002 2.41 2.363c-.2.14-.386.252-.563.344a3.756 3.756 0 01-.496.217 2.702 2.702 0 01-.425.111c-.131.023-.25.034-.358.034-.13 0-.242-.014-.338-.034a1.317 1.317 0 01-.24-.072.95.95 0 01-.2-.113l-1.062-1.092-3.039-3.041-1.1 1.053-3.07 3.072a.974.974 0 01-.2.111 1.274 1.274 0 01-.237.073c-.096.02-.209.033-.338.033-.108 0-.227-.009-.358-.031a2.7 2.7 0 01-.425-.114 3.748 3.748 0 01-.496-.217 5.228 5.228 0 01-.563-.343l6.803-6.727zm4.72.785l4.579 4.598 1.382 1.353a5.24 5.24 0 01-.564.344 3.73 3.73 0 01-.494.217 2.697 2.697 0 01-.426.111c-.13.023-.251.034-.36.034-.129 0-.241-.014-.337-.034a1.285 1.285 0 01-.385-.146c-.033-.02-.05-.036-.053-.04l-1.232-1.218-2.111-2.111-.334.334L12.79 9.8l1.896-1.897zm-5.966 4.12v2.529a2.128 2.128 0 01-.356-.035 2.765 2.765 0 01-.422-.116 3.708 3.708 0 01-.488-.214 5.217 5.217 0 01-.555-.34l1.82-1.825Z'],
      amzn: ['Amazon Linux', '#ed9415', 'M6.763 10.036c0 .296.032.535.088.71.064.176.144.368.256.576.04.063.056.127.056.183 0 .08-.048.16-.152.24l-.503.335a.383.383 0 0 1-.208.072c-.08 0-.16-.04-.239-.112a2.47 2.47 0 0 1-.287-.375 6.18 6.18 0 0 1-.248-.471c-.622.734-1.405 1.101-2.347 1.101-.67 0-1.205-.191-1.596-.574-.391-.384-.59-.894-.59-1.533 0-.678.239-1.23.726-1.644.487-.415 1.133-.623 1.955-.623.272 0 .551.024.846.064.296.04.6.104.918.176v-.583c0-.607-.127-1.03-.375-1.277-.255-.248-.686-.367-1.3-.367-.28 0-.568.031-.863.103-.295.072-.583.16-.862.272a2.287 2.287 0 0 1-.28.104.488.488 0 0 1-.127.023c-.112 0-.168-.08-.168-.247v-.391c0-.128.016-.224.056-.28a.597.597 0 0 1 .224-.167c.279-.144.614-.264 1.005-.36a4.84 4.84 0 0 1 1.246-.151c.95 0 1.644.216 2.091.647.439.43.662 1.085.662 1.963v2.586zm-3.24 1.214c.263 0 .534-.048.822-.144.287-.096.543-.271.758-.51.128-.152.224-.32.272-.512.047-.191.08-.423.08-.694v-.335a6.66 6.66 0 0 0-.735-.136 6.02 6.02 0 0 0-.75-.048c-.535 0-.926.104-1.19.32-.263.215-.39.518-.39.917 0 .375.095.655.295.846.191.2.47.296.838.296zm6.41.862c-.144 0-.24-.024-.304-.08-.064-.048-.12-.16-.168-.311L7.586 5.55a1.398 1.398 0 0 1-.072-.32c0-.128.064-.2.191-.2h.783c.151 0 .255.025.31.08.065.048.113.16.16.312l1.342 5.284 1.245-5.284c.04-.16.088-.264.151-.312a.549.549 0 0 1 .32-.08h.638c.152 0 .256.025.32.08.063.048.12.16.151.312l1.261 5.348 1.381-5.348c.048-.16.104-.264.16-.312a.52.52 0 0 1 .311-.08h.743c.127 0 .2.065.2.2 0 .04-.009.08-.017.128a1.137 1.137 0 0 1-.056.2l-1.923 6.17c-.048.16-.104.263-.168.311a.51.51 0 0 1-.303.08h-.687c-.151 0-.255-.024-.32-.08-.063-.056-.119-.16-.15-.32l-1.238-5.148-1.23 5.14c-.04.16-.087.264-.15.32-.065.056-.177.08-.32.08zm10.256.215c-.415 0-.83-.048-1.229-.143-.399-.096-.71-.2-.918-.32-.128-.071-.215-.151-.247-.223a.563.563 0 0 1-.048-.224v-.407c0-.167.064-.247.183-.247.048 0 .096.008.144.024.048.016.12.048.2.08.271.12.566.215.878.279.319.064.63.096.95.096.502 0 .894-.088 1.165-.264a.86.86 0 0 0 .415-.758.777.777 0 0 0-.215-.559c-.144-.151-.416-.287-.807-.415l-1.157-.36c-.583-.183-1.014-.454-1.277-.813a1.902 1.902 0 0 1-.4-1.158c0-.335.073-.63.216-.886.144-.255.335-.479.575-.654.24-.184.51-.32.83-.415.32-.096.655-.136 1.006-.136.175 0 .359.008.535.032.183.024.35.056.518.088.16.04.312.08.455.127.144.048.256.096.336.144a.69.69 0 0 1 .24.2.43.43 0 0 1 .071.263v.375c0 .168-.064.256-.184.256a.83.83 0 0 1-.303-.096 3.652 3.652 0 0 0-1.532-.311c-.455 0-.815.071-1.062.223-.248.152-.375.383-.375.71 0 .224.08.416.24.567.159.152.454.304.877.44l1.134.358c.574.184.99.44 1.237.767.247.327.367.702.367 1.117 0 .343-.072.655-.207.926-.144.272-.336.511-.583.703-.248.2-.543.343-.886.447-.36.111-.734.167-1.142.167zM21.698 16.207c-2.626 1.94-6.442 2.969-9.722 2.969-4.598 0-8.74-1.7-11.87-4.526-.247-.223-.024-.527.272-.351 3.384 1.963 7.559 3.153 11.877 3.153 2.914 0 6.114-.607 9.06-1.852.439-.2.814.287.383.607zM22.792 14.961c-.336-.43-2.22-.207-3.074-.103-.255.032-.295-.192-.063-.36 1.5-1.053 3.967-.75 4.254-.399.287.36-.08 2.826-1.485 4.007-.215.184-.423.088-.327-.151.32-.79 1.03-2.57.695-2.994z'],
      anolis: ['Anolis OS', '#19aa61', 'M3 23V10a9 9 0 1 1 9 9h-1v-3h1a6 6 0 1 0-6-6v13Zm5 0V11a4 4 0 0 1 4-4h2v3h-2a1 1 0 0 0-1 1v2L8 16Zm1-5 5-5 2 2-7 7Z'],
      arch: ['Arch Linux', '#1793d1', 'M11.39.605C10.376 3.092 9.764 4.72 8.635 7.132c.693.734 1.543 1.589 2.923 2.554-1.484-.61-2.496-1.224-3.252-1.86C6.86 10.842 4.596 15.138 0 23.395c3.612-2.085 6.412-3.37 9.021-3.862a6.61 6.61 0 01-.171-1.547l.003-.115c.058-2.315 1.261-4.095 2.687-3.973 1.426.12 2.534 2.096 2.478 4.409a6.52 6.52 0 01-.146 1.243c2.58.505 5.352 1.787 8.914 3.844-.702-1.293-1.33-2.459-1.929-3.57-.943-.73-1.926-1.682-3.933-2.713 1.38.359 2.367.772 3.137 1.234-6.09-11.334-6.582-12.84-8.67-17.74zM22.898 21.36v-.623h-.234v-.084h.562v.084h-.234v.623h.331v-.707h.142l.167.5.034.107a2.26 2.26 0 01.038-.114l.17-.493H24v.707h-.091v-.593l-.206.593h-.084l-.205-.602v.602h-.091'],
      centos: ['CentOS'],
      debian: ['Debian'],
      deepin: ['deepin', '#007cff', 'M16.104.696c-1.724-.63-3.49-.8-5.205-.64-1.988.157-2.958.772-2.9.661-3.251 1.16-6 3.657-7.272 7.157-2.266 6.234.944 13.128 7.168 15.398 6.228 2.27 13.111-.945 15.378-7.179C25.54 9.86 22.33 2.966 16.104.696zM8.305 22.145a10.767 10.767 0 0 1-1.867-.904c2.9.223 6.686-.445 9.239-2.834 0 0 4.866-3.888 1.345-10.269 0 0 .568 2.572-.156 4.687 0 0-.69 2.877-3.757 3.712-4.517 1.231-9.664-1.93-11.816-3.463-.162-1.574-.018-3.2.56-4.788.855-2.352 2.463-4.188 4.427-5.42-.49 3.436-.102 6.6.456 7.925.749 1.777 2.05 3.85 4.59 4.115 2.54.267 3.94-2.11 3.94-2.11 1.304-1.98 1.508-4.823 1.488-4.892-.02-.07-.347-.257-.347-.257-.877 3.549-2.323 4.734-2.323 4.734-2.28 2.201-3.895.675-3.895.675-1.736-1.865-.52-4.895-.52-4.895.68-2.064 2.66-5.084 4.905-6.62.374.092.75.15 1.12.284a10.712 10.712 0 0 1 3.554 2.16c-1.641.599-4.291 1.865-4.291 1.865-4.201 1.77-4.485 4.446-4.485 4.446-.435 2.758 1.754 1.59 1.754 1.59 2.252-1.097 3.359-4.516 3.359-4.516-.703-.134-1.257.08-1.257.08-.899 2.22-2.733 3.132-2.733 3.132-.722.382-.89-.293-.89-.293-.122-.506.522-.592.522-.592 1-.389 1.639-1.439 1.784-1.868.144-.43.412-.464.412-.464a12.998 12.998 0 0 1 2.619-.535c1.7-.209 4.303.602 4.303.602.584.235 1.144.41 1.641.551.954 2.384 1.105 5.098.16 7.7-2.039 5.61-8.236 8.504-13.841 6.462z'],
      elementary: ['elementary OS', '#368ac7', 'M12 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm0 1a11 11 0 0 1 10.59 8.01 19.09 19.09 0 0 1-4.66 6.08c-.94.81-1.96 1.53-3.08 2.04-1.13.5-2.37.8-3.6.72a6.23 6.23 0 0 1-2.66-.76 20.02 20.02 0 0 0 5.68-4.58 9.97 9.97 0 0 0 2.31-4.17c.18-.79.2-1.6.04-2.4a4.42 4.42 0 0 0-1.08-2.11 4.33 4.33 0 0 0-2-1.19 5.25 5.25 0 0 0-2.33-.08A7.8 7.8 0 0 0 7.2 4.85a9.77 9.77 0 0 0-2.94 7.49 7.88 7.88 0 0 0 1.95 4.59 18 18 0 0 1-3.56.85A11 11 0 0 1 12 1zm.07 2.22c.77 0 1.55.24 2.17.7.55.42.97 1.02 1.2 1.68.23.65.3 1.37.21 2.06a7.85 7.85 0 0 1-1.7 3.76 16.22 16.22 0 0 1-6.37 4.96c-.48-.42-.9-.92-1.2-1.48a6.61 6.61 0 0 1-.75-3.87c.12-1.32.58-2.6 1.2-3.79a7.92 7.92 0 0 1 3.02-3.42c.68-.37 1.45-.6 2.22-.6zm10.83 7.3A11 11 0 0 1 3.52 19a19.8 19.8 0 0 0 3.63-1.2c.51.4 1.08.71 1.67.94a8 8 0 0 0 5.44-.04 13.3 13.3 0 0 0 4.64-2.95 20 20 0 0 0 4-5.22z'],
      endeavouros: ['EndeavourOS', '#7f7fff', 'M14.03 2.036v.002C13.303 2.138 0 18.46 0 18.46s.957.272 3.135.588c0 0 10.435-17.061 10.904-17.008-.001 0-.01-.006-.01-.004zM3.135 19.048c-.95 1.562-1.71 2.818-1.71 2.818s10.218.46 18.165-.606c11.308-1.516-2.324-15.96-5.537-19.214 2.542 3.36 13.473 17.751 2.459 17.937-3.89.066-13.377-.935-13.377-.935zm10.906-17.01v.002c.022.01 0 .002 0-.002zm-.037.797c-.055.073-.09.112-.156.205a61.39 61.39 0 0 0-1.285 1.9 356.805 356.805 0 0 0-3.723 5.842c-2.448 3.908-4.467 7.208-4.846 7.826 1.034.107 8.948.935 12.508.875 1.322-.022 2.274-.26 2.926-.623.652-.363 1.022-.839 1.228-1.447.413-1.217.063-3.047-.753-5.018-1.537-3.711-4.485-7.686-5.899-9.56z'],
      fedora: ['Fedora', '#51a2da', 'M12.001 0C5.376 0 .008 5.369.004 11.992H.002v9.287h.002A2.726 2.726 0 0 0 2.73 24h9.275c6.626-.004 11.993-5.372 11.993-11.997C23.998 5.375 18.628 0 12 0zm2.431 4.94c2.015 0 3.917 1.543 3.917 3.671 0 .197.001.395-.03.619a1.002 1.002 0 0 1-1.137.893 1.002 1.002 0 0 1-.842-1.175 2.61 2.61 0 0 0 .013-.337c0-1.207-.987-1.672-1.92-1.672-.934 0-1.775.784-1.777 1.672.016 1.027 0 2.046 0 3.07l1.732-.012c1.352-.028 1.368 2.009.016 1.998l-1.748.013c-.004.826.006.677.002 1.093 0 0 .015 1.01-.016 1.776-.209 2.25-2.124 4.046-4.424 4.046-2.438 0-4.448-1.993-4.448-4.437.073-2.515 2.078-4.492 4.603-4.469l1.409-.01v1.996l-1.409.013h-.007c-1.388.04-2.577.984-2.6 2.47a2.438 2.438 0 0 0 2.452 2.439c1.356 0 2.441-.987 2.441-2.437l-.001-7.557c0-.14.005-.252.02-.407.23-1.848 1.883-3.256 3.754-3.256z'],
      freebsd: ['FreeBSD', '#ce3435', 'M23.682 2.406c-.001-.149-.097-.187-.24-.189h-.25v.659h.108v-.282h.102l.17.282h.122l-.184-.29c.102-.012.175-.065.172-.18zm-.382.096v-.193h.13c.06-.002.145.011.143.089.005.09-.08.107-.153.103h-.12zM21.851 1.49c1.172 1.171-2.077 6.319-2.626 6.869-.549.548-1.944.044-3.115-1.128-1.172-1.171-1.676-2.566-1.127-3.115.549-.55 5.697-3.798 6.868-2.626zM1.652 6.61C.626 4.818-.544 2.215.276 1.395c.81-.81 3.355.319 5.144 1.334A11.003 11.003 0 0 0 1.652 6.61zm18.95.418a10.584 10.584 0 0 1 1.368 5.218c0 5.874-4.762 10.636-10.637 10.636C5.459 22.882.697 18.12.697 12.246.697 6.371 5.459 1.61 11.333 1.61c1.771 0 3.441.433 4.909 1.199-.361.201-.69.398-.969.574-.428-.077-.778-.017-.998.202-.402.402-.269 1.245.263 2.2.273.539.701 1.124 1.25 1.674.103.104.208.202.315.297 1.519 1.446 3.205 2.111 3.829 1.486.267-.267.297-.728.132-1.287.167-.27.35-.584.538-.927zm2.814-5.088c-.322 0-.584.266-.584.595s.261.595.584.595c.323 0 .584-.266.584-.595s-.261-.595-.584-.595zm0 1.087c-.252 0-.457-.22-.457-.492s.204-.492.457-.492c.252 0 .457.22.457.492s-.204.492-.457.492z'],
      gentoo: ['Gentoo', '#8573bb', 'M9.94 0a7.31 7.31 0 00-1.26.116c-4.344.795-7.4 4.555-7.661 7.031-.126 1.215.53 2.125.89 2.526.977 1.085 2.924 1.914 4.175 2.601-1.81 1.543-2.64 2.296-3.457 3.154C1.403 16.712.543 18.125.54 19.138c0 .325-.053 1.365.371 2.187.16.309.613 1.338 1.98 2.109.874.494 2.119.675 3.337.501 3.772-.538 8.823-3.737 12.427-6.716 2.297-1.9 3.977-3.739 4.462-4.644.39-.731.434-2.043.207-2.866-.645-2.337-5.887-7.125-10.172-9.051A7.824 7.824 0 009.94 0zm-.008.068a7.4 7.4 0 013.344.755c3.46 1.7 9.308 6.482 9.739 8.886.534 2.972-9.931 11.017-16.297 12.272-2.47.485-4.576.618-5.537-1.99-.832-2.262.783-3.916 3.16-6.09a92.546 92.546 0 012.96-2.576c.065-.069-5.706-2.059-5.89-4.343C1.221 4.634 4.938.3 9.697.076c.08-.004.157-.007.235-.008zm-.112.52a5.647 5.647 0 00-.506.032c-2.337.245-2.785.547-4.903 2.149-.71.537-2.016 1.844-2.35 3.393-.128.59.024 1.1.448 1.458 1.36 1.144 3.639 2.072 5.509 2.97.547.263.185.74-.698 1.505-2.227 1.928-5.24 4.276-5.45 6.066-.099.842.19 1.988 1.213 2.574 1.195.685 3.676.238 5.333-.379 2.422-.902 5.602-2.892 8.127-4.848 2.625-2.034 5.067-4.617 5.188-5.038.148-.517.133-.996-.154-1.546-.448-.862-1.049-1.503-1.694-2.22-1.732-1.825-3.563-3.43-5.754-4.658C12.694 1.242 11.417.564 9.82.588zm1.075 3.623c.546 0 1.176.173 1.853.5 1.688.817 3.422 2.961-.015 4.195-.935.336-3.9-.824-3.81-2.407.09-1.57.854-2.289 1.972-2.288zm.285 1.367c-.317-.002-.575.079-.694.263-.557.861-.303 1.472.212 1.862.192-.457 2.156.043 2.148.472a.32.32 0 00.055-.032c1.704-1.282-.472-2.557-1.72-2.565z'],
      kali: ['Kali Linux', '#367bf0', 'M12.778 5.943s-1.97-.13-5.327.92c-3.42 1.07-5.36 2.587-5.36 2.587s5.098-2.847 10.852-3.008zm7.351 3.095l.257-.017s-1.468-1.78-4.278-2.648c1.58.642 2.954 1.493 4.021 2.665zm.42.74c.039-.068.166.217.263.337.004.024.01.039-.045.027-.005-.025-.013-.032-.013-.032s-.135-.08-.177-.137c-.041-.057-.049-.157-.028-.195zm3.448 8.479s.312-3.578-5.31-4.403a18.277 18.277 0 0 0-2.524-.187c-4.506.06-4.67-5.197-1.275-5.462 1.407-.116 3.087.643 4.73 1.408-.007.204.002.385.136.552.134.168.648.35.813.445.164.094.691.43 1.014.85.07-.131.654-.512.654-.512s-.14.003-.465-.119c-.326-.122-.713-.49-.722-.511-.01-.022-.015-.055.06-.07.059-.049-.072-.207-.13-.265-.058-.058-.445-.716-.454-.73-.009-.016-.012-.031-.04-.05-.085-.027-.46.04-.46.04s-.575-.283-.774-.893c.003.107-.099.224 0 .469-.3-.127-.558-.344-.762-.88-.12.305 0 .499 0 .499s-.707-.198-.82-.85c-.124.293 0 .469 0 .469s-1.153-.602-3.069-.61c-1.283-.118-1.55-2.374-1.43-2.754 0 0-1.85-.975-5.493-1.406-3.642-.43-6.628-.065-6.628-.065s6.45-.31 11.617 1.783c.176.785.704 2.094.989 2.723-.815.563-1.733 1.092-1.876 2.97-.143 1.878 1.472 3.53 3.474 3.58 1.9.102 3.214.116 4.806.942 1.52.84 2.766 3.4 2.89 5.703.132-1.709-.509-5.383-3.5-6.498 4.181.732 4.549 3.832 4.549 3.832zM12.68 5.663l-.15-.485s-2.484-.441-5.822-.204C3.37 5.211 0 6.38 0 6.38s6.896-1.735 12.68-.717Z'],
      kylin: ['Kylin Linux', '#e63530', 'M1 20 5 4h5L6 20zM8 12l9-8h6l-10 9 6 7h-6Zm10 1 5-4-2 5-5 2z'],
      linux: ['Linux', 'currentColor', 'M12.504 0c-.155 0-.315.008-.48.021-4.226.333-3.105 4.807-3.17 6.298-.076 1.092-.3 1.953-1.05 3.02-.885 1.051-2.127 2.75-2.716 4.521-.278.832-.41 1.684-.287 2.489a.424.424 0 00-.11.135c-.26.268-.45.6-.663.839-.199.199-.485.267-.797.4-.313.136-.658.269-.864.68-.09.189-.136.394-.132.602 0 .199.027.4.055.536.058.399.116.728.04.97-.249.68-.28 1.145-.106 1.484.174.334.535.47.94.601.81.2 1.91.135 2.774.6.926.466 1.866.67 2.616.47.526-.116.97-.464 1.208-.946.587-.003 1.23-.269 2.26-.334.699-.058 1.574.267 2.577.2.025.134.063.198.114.333l.003.003c.391.778 1.113 1.132 1.884 1.071.771-.06 1.592-.536 2.257-1.306.631-.765 1.683-1.084 2.378-1.503.348-.199.629-.469.649-.853.023-.4-.2-.811-.714-1.376v-.097l-.003-.003c-.17-.2-.25-.535-.338-.926-.085-.401-.182-.786-.492-1.046h-.003c-.059-.054-.123-.067-.188-.135a.357.357 0 00-.19-.064c.431-1.278.264-2.55-.173-3.694-.533-1.41-1.465-2.638-2.175-3.483-.796-1.005-1.576-1.957-1.56-3.368.026-2.152.236-6.133-3.544-6.139zm.529 3.405h.013c.213 0 .396.062.584.198.19.135.33.332.438.533.105.259.158.459.166.724 0-.02.006-.04.006-.06v.105a.086.086 0 01-.004-.021l-.004-.024a1.807 1.807 0 01-.15.706.953.953 0 01-.213.335.71.71 0 00-.088-.042c-.104-.045-.198-.064-.284-.133a1.312 1.312 0 00-.22-.066c.05-.06.146-.133.183-.198.053-.128.082-.264.088-.402v-.02a1.21 1.21 0 00-.061-.4c-.045-.134-.101-.2-.183-.333-.084-.066-.167-.132-.267-.132h-.016c-.093 0-.176.03-.262.132a.8.8 0 00-.205.334 1.18 1.18 0 00-.09.4v.019c.002.089.008.179.02.267-.193-.067-.438-.135-.607-.202a1.635 1.635 0 01-.018-.2v-.02a1.772 1.772 0 01.15-.768c.082-.22.232-.406.43-.533a.985.985 0 01.594-.2zm-2.962.059h.036c.142 0 .27.048.399.135.146.129.264.288.344.465.09.199.14.4.153.667v.004c.007.134.006.2-.002.266v.08c-.03.007-.056.018-.083.024-.152.055-.274.135-.393.2.012-.09.013-.18.003-.267v-.015c-.012-.133-.04-.2-.082-.333a.613.613 0 00-.166-.267.248.248 0 00-.183-.064h-.021c-.071.006-.13.04-.186.132a.552.552 0 00-.12.27.944.944 0 00-.023.33v.015c.012.135.037.2.08.334.046.134.098.2.166.268.01.009.02.018.034.024-.07.057-.117.07-.176.136a.304.304 0 01-.131.068 2.62 2.62 0 01-.275-.402 1.772 1.772 0 01-.155-.667 1.759 1.759 0 01.08-.668 1.43 1.43 0 01.283-.535c.128-.133.26-.2.418-.2zm1.37 1.706c.332 0 .733.065 1.216.399.293.2.523.269 1.052.468h.003c.255.136.405.266.478.399v-.131a.571.571 0 01.016.47c-.123.31-.516.643-1.063.842v.002c-.268.135-.501.333-.775.465-.276.135-.588.292-1.012.267a1.139 1.139 0 01-.448-.067 3.566 3.566 0 01-.322-.198c-.195-.135-.363-.332-.612-.465v-.005h-.005c-.4-.246-.616-.512-.686-.71-.07-.268-.005-.47.193-.6.224-.135.38-.271.483-.336.104-.074.143-.102.176-.131h.002v-.003c.169-.202.436-.47.839-.601.139-.036.294-.065.466-.065zm2.8 2.142c.358 1.417 1.196 3.475 1.735 4.473.286.534.855 1.659 1.102 3.024.156-.005.33.018.513.064.646-1.671-.546-3.467-1.089-3.966-.22-.2-.232-.335-.123-.335.59.534 1.365 1.572 1.646 2.757.13.535.16 1.104.021 1.67.067.028.135.06.205.067 1.032.534 1.413.938 1.23 1.537v-.043c-.06-.003-.12 0-.18 0h-.016c.151-.467-.182-.825-1.065-1.224-.915-.4-1.646-.336-1.77.465-.008.043-.013.066-.018.135-.068.023-.139.053-.209.064-.43.268-.662.669-.793 1.187-.13.533-.17 1.156-.205 1.869v.003c-.02.334-.17.838-.319 1.35-1.5 1.072-3.58 1.538-5.348.334a2.645 2.645 0 00-.402-.533 1.45 1.45 0 00-.275-.333c.182 0 .338-.03.465-.067a.615.615 0 00.314-.334c.108-.267 0-.697-.345-1.163-.345-.467-.931-.995-1.788-1.521-.63-.4-.986-.87-1.15-1.396-.165-.534-.143-1.085-.015-1.645.245-1.07.873-2.11 1.274-2.763.107-.065.037.135-.408.974-.396.751-1.14 2.497-.122 3.854a8.123 8.123 0 01.647-2.876c.564-1.278 1.743-3.504 1.836-5.268.048.036.217.135.289.202.218.133.38.333.59.465.21.201.477.335.876.335.039.003.075.006.11.006.412 0 .73-.134.997-.268.29-.134.52-.334.74-.4h.005c.467-.135.835-.402 1.044-.7zm2.185 8.958c.037.6.343 1.245.882 1.377.588.134 1.434-.333 1.791-.765l.211-.01c.315-.007.577.01.847.268l.003.003c.208.199.305.53.391.876.085.4.154.78.409 1.066.486.527.645.906.636 1.14l.003-.007v.018l-.003-.012c-.015.262-.185.396-.498.595-.63.401-1.746.712-2.457 1.57-.618.737-1.37 1.14-2.036 1.191-.664.053-1.237-.2-1.574-.898l-.005-.003c-.21-.4-.12-1.025.056-1.69.176-.668.428-1.344.463-1.897.037-.714.076-1.335.195-1.814.12-.465.308-.797.641-.984l.045-.022zm-10.814.049h.01c.053 0 .105.005.157.014.376.055.706.333 1.023.752l.91 1.664.003.003c.243.533.754 1.064 1.189 1.637.434.598.77 1.131.729 1.57v.006c-.057.744-.48 1.148-1.125 1.294-.645.135-1.52.002-2.395-.464-.968-.536-2.118-.469-2.857-.602-.369-.066-.61-.2-.723-.4-.11-.2-.113-.602.123-1.23v-.004l.002-.003c.117-.334.03-.752-.027-1.118-.055-.401-.083-.71.043-.94.16-.334.396-.4.69-.533.294-.135.64-.202.915-.47h.002v-.002c.256-.268.445-.601.668-.838.19-.201.38-.336.663-.336zm7.159-9.074c-.435.201-.945.535-1.488.535-.542 0-.97-.267-1.28-.466-.154-.134-.28-.268-.373-.335-.164-.134-.144-.333-.074-.333.109.016.129.134.199.2.096.066.215.2.36.333.292.2.68.467 1.167.467.485 0 1.053-.267 1.398-.466.195-.135.445-.334.648-.467.156-.136.149-.267.279-.267.128.016.034.134-.147.332a8.097 8.097 0 01-.69.468zm-1.082-1.583V5.64c-.006-.02.013-.042.029-.05.074-.043.18-.027.26.004.063 0 .16.067.15.135-.006.049-.085.066-.135.066-.055 0-.092-.043-.141-.068-.052-.018-.146-.008-.163-.065zm-.551 0c-.02.058-.113.049-.166.066-.047.025-.086.068-.14.068-.05 0-.13-.02-.136-.068-.01-.066.088-.133.15-.133.08-.031.184-.047.259-.005.019.009.036.03.03.05v.02h.003z'],
      linuxmint: ['Linux Mint', '#65ab42', 'M5.438 5.906v8.438c0 2.06 1.69 3.75 3.75 3.75h5.625c2.06 0 3.75-1.69 3.75-3.75V9.656a2.827 2.827 0 0 0-2.813-2.812 2.8 2.8 0 0 0-1.875.737A2.8 2.8 0 0 0 12 6.844a2.827 2.827 0 0 0-2.812 2.812v4.688h1.875V9.656c0-.529.408-.937.937-.937s.938.408.938.937v4.688h1.875V9.656c0-.529.408-.937.937-.937s.938.408.938.937v4.688a1.86 1.86 0 0 1-1.875 1.875H9.188a1.86 1.86 0 0 1-1.875-1.875V5.906ZM12 0C5.384 0 0 5.384 0 12s5.384 12 12 12 12-5.384 12-12S18.616 0 12 0m0 1.875A10.11 10.11 0 0 1 22.125 12 10.11 10.11 0 0 1 12 22.125 10.11 10.11 0 0 1 1.875 12 10.11 10.11 0 0 1 12 1.875'],
      macos: ['macOS', 'currentColor', 'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701'],
      manjaro: ['Manjaro', '#35bfa4', 'M2.182 0A2.177 2.177 0 0 0 0 2.182v19.636C0 23.027.973 24 2.182 24h4.363V6.545h8.728V0Zm15.273 0v24h4.363A2.177 2.177 0 0 0 24 21.818V2.182A2.177 2.177 0 0 0 21.818 0ZM8.727 8.727V24h6.546V8.727Z'],
      netbsd: ['NetBSD', '#ff6600', 'M22.686 10.681c0-.181.064-.336.193-.464a.634.634 0 0 1 .464-.193c.182 0 .336.065.465.193a.633.633 0 0 1 .192.464.635.635 0 0 1-.192.465.632.632 0 0 1-.465.193.634.634 0 0 1-.464-.193.634.634 0 0 1-.193-.465zm1.206 0a.53.53 0 0 0-.16-.388.53.53 0 0 0-.389-.16.53.53 0 0 0-.388.16.528.528 0 0 0-.161.388.53.53 0 0 0 .16.389.53.53 0 0 0 .39.161.529.529 0 0 0 .388-.161.53.53 0 0 0 .16-.389zm-.344.396-.207-.349h-.117v.349h-.114v-.808h.207c.194 0 .292.074.292.223 0 .104-.053.177-.157.22l.221.365zm-.324-.71v.27l.076.001c.075 0 .126-.01.151-.028.026-.02.04-.056.04-.11 0-.09-.059-.134-.175-.134h-.092m-3.892 3.28c0 .403.014.667.146.82.132.147.344.213.607.213 1.266 0 1.698-1.127 1.698-2.122 0-1.318-.695-2.1-2.02-2.1-.197 0-.336.036-.38.095-.044.058-.051.197-.051.424v2.67zm-1.046-2.319c0-.695-.015-.834-.352-.87l-.139-.015c-.073-.037-.073-.25.015-.257a30.521 30.521 0 0 1 1.96-.065c.6 0 1.2.059 1.706.241.958.344 1.485 1.208 1.485 2.122 0 .981-.468 1.771-1.31 2.188-.497.25-1.097.344-1.85.344-.345 0-.71-.044-.974-.044-.351 0-.724.008-1.141.022-.059-.044-.059-.22 0-.256l.226-.036c.33-.059.374-.11.374-.783v-2.59m-2.405 3.76c-.673 0-1.09-.19-1.244-.277-.139-.161-.234-.688-.234-1.186.051-.095.22-.102.278-.022.146.476.636 1.149 1.258 1.149.542 0 .79-.373.79-.74 0-.592-.555-.943-.994-1.163-.527-.263-1.098-.702-1.105-1.427 0-.827.636-1.398 1.697-1.398.242 0 .542.03.834.118.095.029.161.043.25.058.057.161.13.556.13 1.047-.036.087-.219.095-.285.022-.124-.374-.439-.908-.965-.908-.483 0-.747.315-.747.68 0 .337.3.645.666.835l.483.256c.454.242 1.032.666 1.032 1.471 0 .9-.74 1.486-1.844 1.486m-4.2-1.354c0 .57.072.93.643.93.542 0 .827-.418.827-1.01 0-.637-.366-1.084-1.068-1.084-.403 0-.403.007-.403.3v.864zm0-1.69c0 .19.007.204.387.204.63 0 .863-.402.863-.841 0-.637-.395-.952-.9-.952-.343 0-.35.06-.35.381zm-1.01-.71c0-.74-.015-.82-.322-.857l-.198-.03c-.066-.036-.08-.255.03-.263.555-.036 1.09-.065 1.821-.065.703 0 1.171.08 1.493.27.314.19.505.498.505.93 0 .615-.52.856-.747.915-.073.014-.146.044-.146.08 0 .022.037.044.103.059.578.124 1.068.504 1.075 1.214.007.673-.395 1.069-.856 1.23-.461.16-1.01.183-1.456.183-.263 0-.541-.03-.754-.03-.358 0-.717.008-1.134.022-.058-.044-.058-.234 0-.256l.213-.044c.329-.065.373-.117.373-.775v-2.584M9.038 12.44c-.095 0-.102.007-.102.168v1.097c0 .41 0 .864.512.864.102 0 .22-.051.307-.11.073.022.117.103.102.19-.204.22-.6.425-1.053.425-.607 0-.82-.351-.82-.834v-1.632c0-.154-.007-.168-.139-.168H7.62c-.08-.03-.103-.176-.044-.227.226-.08.431-.213.607-.33.132-.095.315-.248.541-.57.051-.03.183-.022.22.036v.549c0 .139.007.146.139.146h.651c.037.03.059.074.059.14 0 .08-.022.211-.095.256h-.66m-2.627.475c.103 0 .22-.015.3-.066.037-.022.051-.095.051-.168 0-.241-.139-.402-.388-.402-.307 0-.57.292-.57.526 0 .103.102.11.336.11zm-.483.322c-.168 0-.183.015-.183.132 0 .549.351 1.083 1.032 1.083.205 0 .483-.044.68-.38.08-.015.19.043.19.168-.3.622-.84.834-1.28.834-.988 0-1.522-.695-1.522-1.493 0-.922.666-1.64 1.58-1.64.762 0 1.171.491 1.171 1.055 0 .139-.036.241-.263.241H5.927m-1.255.49c0 .476 0 .937.014 1.179-.05.087-.256.168-.431.168-.008 0-.25-.373-.593-.798l-1.69-2.093c-.417-.527-.666-.826-.798-.936-.036.073-.036.197-.036.468v1.42c0 .593.029 1.141.11 1.339.065.154.234.198.424.234l.205.03c.058.058.044.212 0 .255a26.585 26.585 0 0 0-.98-.022c-.271 0-.542.008-.82.022-.044-.043-.059-.197 0-.256l.124-.022c.198-.044.337-.087.403-.241.073-.198.102-.746.102-1.34v-1.858c0-.402 0-.52-.051-.622-.051-.124-.161-.198-.417-.249l-.205-.029c-.051-.059-.044-.234.03-.256.343.014.709.022 1.009.022.249 0 .46-.008.615-.022.073.33.548.885 1.207 1.668l.614.725c.33.38.535.636.703.805.03-.073.03-.198.03-.33v-1.01c0-.592-.03-1.141-.11-1.339-.067-.153-.227-.197-.425-.234l-.198-.029c-.058-.059-.043-.212 0-.256.396.014.68.022.98.022.272 0 .535-.008.82-.022.044.044.059.197 0 .256l-.131.022c-.19.044-.33.088-.396.242-.08.197-.11.746-.11 1.339v1.749M21.537 3.59c-2.848-1.367-5.425-.715-8.306.148-2.902.868-5.482 1.337-8.381.154l.79 1.41.87 1.557.79 1.41c2.309.652 4.22-.194 6.271-1.22 2.463-1.23 4.688-2.337 7.502-1.696-2.378-1.19-4.534-.895-7.02-.22 2.434-1.24 4.726-2.204 7.484-1.543M13.16 20.478l-2.272-4.385H9.91l2.283 4.826s.23.455.724.203c.493-.25.245-.644.245-.644M4.634 4.025s-.068-.159-.26-.053c-.16.089-.077.253-.077.253l3.004 6.351h.728L4.634 4.025'],
      nixos: ['NixOS', '#5277c3', 'M7.352 1.592l-1.364.002L5.32 2.75l1.557 2.713-3.137-.008-1.32 2.34H14.11l-1.353-2.332-3.192-.006-2.214-3.865zm6.175 0l-2.687.025 5.846 10.127 1.341-2.34-1.59-2.765 2.24-3.85-.683-1.182h-1.336l-1.57 2.705-1.56-2.72zm6.887 4.195l-5.846 10.125 2.696-.008 1.601-2.76 4.453.016.682-1.183-.666-1.157-3.13-.008L21.778 8.1l-1.365-2.313zM9.432 8.086l-2.696.008-1.601 2.76-4.453-.016L0 12.02l.666 1.157 3.13.008-1.575 2.71 1.365 2.315L9.432 8.086zM7.33 12.25l-.006.01-.002-.004-1.342 2.34 1.59 2.765-2.24 3.85.684 1.182H7.35l.004-.006h.001l1.567-2.698 1.558 2.72 2.688-.026-.004-.006h.01L7.33 12.25zm2.55 3.93l1.354 2.332 3.192.006 2.215 3.865 1.363-.002.668-1.156-1.557-2.713 3.137.008 1.32-2.34H9.881Z'],
      openbsd: ['OpenBSD', '#d3a01a', 'M13.695 1.653c-.202.47-.146 1.02-.293 1.509-.034.112-.146.452-.308.429-.333-.048-.16-.688-.545-.7l.12.934c-.577.073-.498-.829-.733-1.195-.27-.423-.335.192-.317.38.011.122.036.242.05.363.026.21.032.393.005.603-.552-.007-.35-.733-.754-.844l.03.874c-.612-.005-.89-.557-1.159-1.025-.112-.196-.261-.574-.53-.453.126.544.423 1.064.454 1.63.007.145-.13.516-.333.448-.469-.158-.406-1.008-.796-1.231-.08-.045-.204-.006-.29-.002 0 .45.198.996.356 1.418.034.09.129.41-.069.403-.353-.01-.441-.695-.8-.615.044.185.153.335.215.513.037.109.106.219.126.332.044.247-.269.267-.432.22-.384-.114-.66-.428-.935-.703-.076-.076-.277-.344-.404-.222-.141.135.136.373.215.464.234.271.488.589.6.935.049.148.058.36-.09.462-.146.1-.384-.083-.502-.16-.362-.239-.721-.654-1.176-.664l-.107.271.29.392.752.845-.875-.362c.035.229.583.506.475.742-.064.14-.38.142-.505.124-.446-.064-.762-.396-1.177-.515-.366-.105-.298.18-.09.343.072.057.141.117.211.177.125.108.245.219.362.336.183.183.343.378.513.573l-.875-.03v.06l.845.392-.151.603c-.244 0-.442-.067-.664-.163-.151-.066-.31-.175-.482-.163-.206.014-.328.202-.19.377.206.263.62.412.883.617.1.078.247.212.133.345-.225.264-.832-.074-1.128.013v.06c.275.161.839.253 1 .549.128.231-.232.756-.487.736-.227-.019-.436-.275-.603-.41-.401-.322-.83-.7-1.298-.923-.801-.38-1.597.226-2.232.622.081.256.402-.017.603.029.271.061.477.313.651.513.84.968 1.543 2.064 1.857 3.319.083.33.224.725-.023 1.021-.066.08-.165.09-.238.155-.055.05-.052.118.023.141.138.043.34-.021.475-.054.443-.107.949-.346 1.15-.78.125-.271.169-.797.48-.905.068.29.394.673.363.965-.029.259-.302.56-.461.751-.057.068-.193.217-.112.315.082.097.25-.112.3-.16.229-.216.73-.558.865-.062.118.432-.261 1.13-.45 1.509-.054.105-.297.435-.202.553.11.135.338-.218.387-.282.19-.249.856-.987 1.21-.722.431.324.282.555.119.994-.046.123-.216.433-.1.55.111.114.258.01.315-.098.104-.197.383-.78.661-.631.175.093.441.251.543.425.158.272.02.815-.022 1.111-.024.17-.207.702-.055.825.14.113.254-.228.296-.312.149-.295.32-.597.54-.845.08-.089.192-.237.327-.212.7.131-.015.829.273 1.185.058.072.215.067.3.083l.362-.935c.184.07.455.095.591.248.114.128.137.344.17.506.092.454.142.896.084 1.357.057.042.148.138.225.088.097-.062.11-.315.143-.42.106-.332.269-.65.42-.965.099-.207.37-.427.565-.142.2.292.12.804.246 1.138.32-.158.355-.825.362-1.147l.415.061.25.513.45 1.297c.234-.09.16-.538.187-.754.035-.293.103-.882.318-1.1.086-.087.258-.095.37-.137.129.312.199.666.354.965.06.116.198.242.337.17.133-.068.128-.224.111-.35-.042-.313-.113-.62-.138-.936.598-.042.95.441 1.325.845.145.155.271.362.485.422l-.31-.905-.172-.845c.217-.09.676-.534.905-.47.34.097.6 1.046 1.023.823.18-.095.088-.257.003-.383-.126-.188-.506-.639-.465-.874.03-.175.324-.379.494-.377.391.006 1.071.304 1.297.618l.272-.03c-.04-.54-.85-.787-.966-1.328a.404.404 0 01.004-.172c.086-.347.294-.195.51-.102.067.029.213.103.269.02.06-.091-.048-.212-.087-.289-.082-.156-.156-.337-.122-.513.282.074.455.242.694.4.056.038.18.131.251.08.075-.056-.036-.167-.071-.208-.106-.123-.432-.42-.4-.6.022-.122.227-.252.31-.335.276-.276.59-.556.815-.875h.03c.532.621 2.203.186 1.99-.754-.132.019-.256.123-.392.077-.594-.205-.45-1.157-1.116-1.163-.049-.62-.298-1.24-.599-1.78-.138-.247-.424-.473-.525-.725-.055-.14-.046-.36-.052-.512.349-.054.177-.407.05-.603-.142-.218-.292-.477-.475-.66-.226-.227-.562-.374-.533-.758.027-.357.642-.311.747-.633-.183.008-.363.053-.543.083-.449.075-.527-.076-.317-.475.183-.349.474-.613.73-.905.083-.093.336-.306.205-.441-.107-.112-.286.058-.377.119-.333.22-.705.384-1.086.502-.113.035-.448.166-.486-.035-.051-.272.463-.322.395-.628-.205.049-.61.374-.807.223-.238-.18.111-.643.149-.856.038-.216-.136-.224-.258-.09-.043.048-.081.1-.12.15-.07.087-.126.17-.17.271-.494-.288.44-.623.265-.89-.063-.095-.179 0-.235.05-.117.102-.558.61-.654.237-.106-.412.108-.908.22-1.297.028-.102.159-.376.032-.449-.185-.106-.266.253-.31.359a2.333 2.333 0 01-.615.839c-.086.077-.232.225-.36.19-.187-.051-.188-.57-.182-.728.003-.075.045-.205-.028-.26-.096-.071-.147.072-.16.14-.048.222-.186.856-.515.44-.298-.376.163-1.157-.444-1.315l-.332 1.056c-.398-.087-.31-.656-.211-.966l-.181-.06a3.303 3.303 0 01-.112.362c-.16.451-.375.539-.541.03-.127-.388-.082-.807-.145-1.207-.025-.159-.04-.32-.198-.392zm.03.905c.153.364-.008.82.237 1.176.25.364.716.168 1.02.397.108.081.022.256-.007.358-.1.347-.278.604-.465.905.655-.335.875-1.29.965-1.96h.03c-.026.596-.007 1.182 0 1.779.003.27-.037.582.272.633V4.46c.323.093.808.502 1.159.381.179-.061.342-.277.467-.411.094-.102.175-.212.244-.332h.03l-.12.965-.302-.06.663.473.261.226-.2.294-.875.636c.637-.094.958-.564 1.418-.935-.15.63-.491 1.262-.332 1.93h.03l.362-1.448c.274.13.37.476.633.633.383.228.919-.204 1.267-.331-.227.322-.57.548-.633.965l-.272-.12c.236.606.519 1.19.62 1.84.093.594-.024 1.183.016 1.78.02.275.133.517.179.784-.563.191-.666.98-1.207 1.236.043-.188.11-.377.11-.573 0-.14-.066-.282-.03-.422.073-.277.314-.508.412-.784.152-.43.05-.835-.009-1.267l.301.03-.758-1.177-.376-.573.139-.392c-.762.586-1.867 1.188-1.87 2.293l.271-.091.09.664-.422.06v.06c.353.1.722.149 1.056.306.244.114.514.265.682.479.56.71.112 1.818-.31 2.473-.213.33-.594.634-.734.996.382-.092.577-.457.792-.754.091-.127.17-.303.325-.362.24-.09.32.354.371.512.065.2.218.546.18.755-.071.401-.415.662-.34 1.116.166-.202.217-.604.482-.702.17-.062.347.095.513.12.36.053.73-.082.996-.326.285-.263.48-.686.408-1.083-.043-.24-.177-.476-.16-.724.012-.2.148-.362.22-.543.173-.427.152-.912-.257-1.189a.86.86 0 00-.362-.138c.033-.222.264-.706.53-.418.188.202.29.558.396.81.389.918.392 2.006-.163 2.865-.394.61-1.02 1.11-1.548 1.6l-.21-.604h-.061c-.07.36.185.772.332 1.086-.33-.075-.645-.415-.996-.362.099.17.748.572.242.754.003.148-.11.25-.2.362-.201.248-.454.618-.766.724l-.573-1.508h-.03c.084.661.314 1.305.61 1.9.154.307.403.611.506.935-.187-.159-.306-.413-.466-.603a6.313 6.313 0 00-.952-.892c-.227-.177-.45-.376-.754-.345.345.31.868.475.835 1.056-.01.165-.193.237-.322.296-.339.155-.67.322-1.026.438-.098.032-.279.12-.382.087-.11-.037-.097-.277-.109-.369-.037-.285.121-1.028-.172-1.146-.128 1.01.132 1.929.21 2.926h-.03c-.17-.737-.439-1.558-.838-2.202-.11-.177-.343-.597-.579-.543l.62 1.086.013.46-.452.08-1.297.033c.047-.373.13-.746.2-1.116.014-.081.074-.326-.078-.326-.14 0-.169.408-.189.507-.108.542-.204 1.106-.205 1.66h-.03c0-.913-.41-1.73-.784-2.535-.104.155.041.377.086.543.099.371.113.737.065 1.116-.612-.118-1.275-.278-1.84-.543.149-.357.576-.889.573-1.267-.554.556-.804 1.335-1.086 2.052h-.03l.12-1.448-.21-1.237c-.132.133-.06.399-.04.573.033.275.015.688-.188.9-.112.117-.226.014-.346-.034-.335-.136-.582-.36-.875-.564-.104-.072-.293-.15-.28-.302.032-.433.656-.638.672-1.026-.72.31-1.062 1.088-1.629 1.57.186-.785.782-1.703.634-2.535-.152.084-.145.295-.185.453a4.324 4.324 0 01-.388.965c-.4-.231-.72-.623-.983-.996-.073-.102-.233-.26-.235-.392-.002-.128.145-.274.225-.362.244-.265.54-.465.872-.603-.237-.147-.706.2-.965.272.175-.37.65-.732.513-1.177-.393.307-.66.97-.935 1.388h-.03l-.574-1.267.754.271c.023-.27-.36-.373-.573-.422.126-.328.476-.578.392-.965h-.06c-.087.28-.269.759-.573.844l-.09-.482h-.03c-.119.253.029.447-.04.687-.037.125-.217.106-.28.222-.085.158-.092.37-.164.539-.172.407-.5.706-.904.874l-.037-.54.459-.515-.483.361c-.062-.161-.203-.465-.12-.633.073-.145.254-.24.362-.362l-.483.241c-.163-.422.135-.3.302-.603-.122.07-.325.2-.471.133-.187-.085-.384-.64-.464-.827l.512-.09v-.03c-.242.03-.626.12-.663-.211h.633v-.03l-.712-.08-.194-.252-.421-.543c.251-.075.683-.075.935 0-.368-.387-1.024.182-1.327-.453l.754-.15v-.03c-.234 0-.67.135-.874.028-.054-.028-.094-.075-.134-.12-.388-.438.48-.478.766-.44.55.076.975.452 1.358.833.194.193.473.538.754.595.278.055.51-.122.724-.263 0 .212-.022.422.15.573 0-.416.005-.857.07-1.267.023-.152.083-.352.263-.38.225-.034.531.309.693.44.002-.234-.175-.432-.319-.603-.396-.47-1.025-.914-1.58-1.177v-.03c.823.142 1.442.625 2.322.392v-.06l-1.026-.15c.043-.321.276-.734.203-1.057-.1-.44-.568-.644-.746-1.025.306.118.63.29.966.297.188.005.336-.098.512-.14.485-.113.766.123 1.086.446.088-.305-.15-.559-.334-.784-.186-.229-.35-.46-.57-.659-.267-.24-.662-.52-.815-.85.25.049.49.256.694.402.359.255.715.503 1.116.691.211.1.578.265.754.054l-.965-.362c.07-.101.17-.188.221-.302.138-.307-.104-.568-.191-.844.185.068.345.227.543.26.464.078.734-.47 1.086-.653L9.11 6.45c.201-.168.112-.494.078-.724-.099-.664-.493-1.251-.59-1.9h.03c.381.816.835 1.696 1.598 2.201l-.277-.363-.477-.723c.095-.037.188-.077.269-.142.528-.423.078-1.012.002-1.517h.03c.065.155.14.314.235.453.441.638 1.023.536 1.696.482l-.18 1.328h.03c.089-.283.258-.516.318-.815.11-.544-.006-1.084-.017-1.629h.03c.048.322.179.63.282.936.162.482.293 1.01.653 1.387l-.331-1.357c.958-.001 1.219-.647 1.236-1.509zm-.271 2.082l-.483 2.172c.372-.227.45-1.053.483-1.448h.03c.065.348.096.696.238 1.025.056.13.117.305.275.302l-.386-1.357zm-2.956.392c.006.771.387 1.473.24 2.262.146-.088.15-.295.152-.452.004-.365-.06-.723-.06-1.086h.03c.105.364.39 1.09.814 1.146-.05-.196-.211-.344-.319-.513-.238-.374-.472-1.13-.857-1.357zm6.184.332c-.336.526-.736 1.245-1.237 1.629v.03c.38-.068.791-.549.905-.905h.03c-.005.536-.251 1.105-.03 1.629h.03c.16-.543.077-1.184.215-1.75.043-.177.203-.473.087-.633zM14.69 6.57c-.178.402-.265.775-.634 1.056v.06c.265.07.45-.262.513-.482h.03c.026.203.05.624.272.694l-.149-.694zm-6.456.03c.065.743 1.063 1.244.935 2.052.16-.094.119-.269.065-.423-.112-.317-.298-.596-.427-.905.289.264.716.562 1.117.393l-.633-.263zm4.163.242c-.091.3-.347.886-.241 1.176h.06l.211-.724h.03c.075.273.153.687.483.724l-.483-1.176zm-2.021.754l.15 1.267h.061l-.03-.905c.197.137.463.474.724.362-.1-.11-.247-.129-.362-.222-.187-.151-.286-.482-.543-.502zm6.636.18c-.318.32-.584.539-1.025.664v.061c.261.075.514-.07.724-.211-.035.177-.26.64-.09.754l.289-.875zm1.539.624c.138.01.242.186.323.282.239.279.508.575.612.935-.697-.144-1.452-.045-2.142.12.154-.405.446-.834.785-1.1.115-.092.258-.25.422-.237zm-6.697.07l-.181.936c.151-.115.187-.481.211-.664l.272.302a1.058 1.058 0 00-.302-.573zm2.956.091l-.573.573.543-.392.09.543c.106-.154.05-.578-.06-.724zm-6.334.078a.252.252 0 00-.06.013v.03c.253.256.463.61.621.935.088.179.063.376.253.483-.015-.353-.166-.62-.302-.935.214.124.5.31.754.24v-.06c-.342-.152-.607-.281-.905-.518-.11-.088-.224-.2-.361-.188zm-2.082.284c.029.255.237.35.422.49a3.5 3.5 0 01.687.657c.127.166.205.452.37.573-.036-.444-.298-.966-.725-1.147v-.03c.434.084.867.246 1.297.06v-.06l-.513-.02zm14.027.09c.296.115.613.522.724.815l-.664-.09zm-7.3.03l-.271.514.301-.332.181.302zm5.95.712a.536.536 0 01.172.031c.365.143.267.9.19 1.188-.061.234-.17.495-.4.604-.167-.3-.415-.496-.724-.64-.154-.073-.41-.101-.517-.243-.103-.137-.208-.646-.068-.78.152-.147.57-.117.766-.117.163 0 .392-.051.581-.043zm-3.054.013l-.513.392.453-.241-.06.362c.128-.09.175-.371.12-.513zm4.404.18c.136.011.37-.002.47.1.331.34.145 1.25-.259 1.44l-.12-.695c.032.002.062 0 .09-.003v.003h.09l-.04-.013c.356-.085.295-.577-.051-.59l-.09-.03.049.032-.018.001v-.003h-.06l.01.011c-.023.005-.046.01-.071.02zm-1.538.122c-.062.063-.152.11-.198.187-.318.545.886.559.546-.03-.039-.068-.108-.111-.167-.157l-.121.06h-.06zm-6.335.12c0 .154-.03.31.12.392v-.301l.363.12zm-1.676.086c-.046.002-.092.005-.134.005.053.194.137.36.302.482l-.181-.392.362.03c-.07-.127-.211-.131-.349-.125zm3.685.011c-.09.01-.168.168-.169.325l.15-.271.182.12c-.05-.132-.109-.18-.163-.174zm-4.845.084l-.513.09.423.513-.241-.422.361-.06zm-2.655.42c-.307.013-.66.365-.904.515v.06l.875.302c-.018-.229-.315-.297-.513-.331l.603-.544a.386.386 0 00-.06-.002zm1.6.063l-1.237.332v.06l.663.238.393.275c-.043-.32-.383-.375-.604-.543.28-.053.66-.058.785-.362zm3.107.332c-.129.02-.23.12-.091.21zm.995.18l-.03.212c.094-.056.11-.105.09-.211zm1.357 0c-.117.035-.214.118-.09.212zm1.117.302l-.302.09v.121zm1.146.03v.362c.113-.11.113-.25 0-.362zm4.272.179c.425.004.846.395.75.847-.062.29-.242.605-.528.718-.149.06-.486.04-.498-.175-.01-.2.388-.478.468-.694-.558.427-.9.79-1.659.694v-.03c.447-.331.634-.895 1.059-1.224a.645.645 0 01.408-.136zm-9.943.032c-.146.076-.235.236-.272.393l.362.09-.2-.193zm-4.585.061l-1.147.603c.04.225.262.104.423.093.23-.015.657.06.784.27l.211-.03c-.054-.342-.546-.342-.814-.363.197-.2.48-.259.543-.573zm5.822.241l-.332.423.422.15-.302-.18c.063-.132.31-.247.212-.393zm-2.625.09l-.362.333c.142.047.468.233.573.09l-.392-.15zm7.813 0l.422.333v.06l-.392.211a.938.938 0 00.543-.211.883.883 0 00-.573-.392zm-9.683.121c-.183.41-.464.743-.784 1.056-.184.179-.471.346-.543.603L7.45 13.8l.694-.14c-.414-.296-1.14.033-1.539.21.275-.55.813-.769.935-1.418l-.03-.03zm5.701.03c-.13.043-.146.149-.18.272l.18.03zm1.237.212l.03.332a.503.503 0 00.272-.332l-.212.15zm-4.193.422c-.13.038-.2.131-.06.211zm5.34.181l-.031.422-.271-.18c.028.182.156.27.332.3l.03-.542zm-6.758.03c-.22.069-.596.692-.694.905.2-.008.895.018.996-.12l-.664-.091zm3.7.059c-.166.01-.327.105-.502.105-.507 0-1.34-.252-1.775.092-.396.314-.42.734-.669 1.132-.121.194-.336.325-.512.465-.065.052-.184.127-.159.227.03.122.238.187.34.233.228.105.477.187.724.238.131.027.328.022.44.103.204.148.135.653.163.876.227-.13.524-.52.633-.755-.241.073-.347.31-.513.483l-.09-.633c.705-.062 1.015-.833 1.43-1.296.253-.282.57-.405.893-.575-.19-.227-.455.013-.634.15-.479.37-.755.816-1.176 1.238l.241-.633h-.03c-.131.314-.288.65-.603.814l.12-.422h-.03c-.127.303-.27.452-.603.452l.301-.694h-.03l-.392.664-.12-.03.301-.573h-.03c-.152.244-.313.59-.633.512l.27-.512c-.15.118-.216.4-.394.471-.081.032-.235-.027-.202-.135.042-.14.272-.278.363-.397.31-.405.56-1.067 1.018-1.316.376-.205.947.054 1.358.05.235-.004.503-.084.573-.333a.427.427 0 00-.072-.001zm-7.591.092l-.03.181.12-.181zm14.875.029c.228.004.48.037.61.214.133.18.101.427.17.632.052-.216.046-1.024.477-.57.349.367.256 1.162-.087 1.502-.216.213-.735.343-.992.144-.393-.303-.494-.926-.608-1.378-.027-.109-.154-.36-.084-.461.058-.086.209-.08.3-.082.065 0 .138-.002.214-.001zm2.65.182c.569.103.615.907 1.117 1.147v.06c-.285.143-.38-.002-.573-.211l.211.392c-.233-.036-.283-.262-.422-.423l.21.453c-.346 0-.493-.057-.633-.392h-.03l.06.271-.214-.152.114-.39zm-4.735.03c-.123.036-.188.105-.09.212zm-4.163.242l.332.362.15-.362-.15.241zm3.047 0l-.03.452-.302-.18c-.017.198.288.424.453.512l-.06-.784zm-8.175.512c-.094.452-.417.859-.707 1.207-.138.166-.35.333-.41.543.5-.144 1.063-.652 1.6-.603-.138-.268-.783.103-1.026.15.196-.29.463-.542.59-.874.052-.14.086-.327-.047-.423zm6.998.272c-.23.036-.218.264-.271.452-.128-.127-.258-.303-.452-.271l.573.694zm-2.805.03l-.302.272-.03-.151h-.09l.03.392c.176-.03.358-.347.392-.513zm.815.483l-.151.392h-.03l-.242-.332.211.694h.03c.08-.202.365-.572.182-.754zm3.348.18l-.09.031.18.995c-.192-.168-.785-.942-1.025-.663.555.177.786.825 1.267 1.116l-.15-.573zm1.508.242c-.153.374.22.775.362 1.116-.392-.202-.74-.539-1.207-.543v.12c.672.06 1.03.747 1.569 1.057-.005-.563-.488-1.21-.664-1.75zm-6.123.453l-.212.03c.072.169.197.306.256.482.065.196.023.466.227.573.095-.212.327-.557.271-.784-.17.085-.252.268-.27.453h-.031zm-2.806.03c0 .592-.08 1.148-.241 1.72.21.007.32-.211.433-.363.225-.299.45-.628.804-.784v-.03c-.359-.047-.807.49-.935.784h-.03c.106-.41.2-.924.03-1.327zm5.31.03c-.244.093-.182.42-.182.633l-.693-.482c.038.123.136.16.228.245.18.167.337.557.586.6zm1.538.573c-.213.377.097 1.154.15 1.569h-.03c-.168-.355-.492-.649-.754-.935-.037-.04-.228-.301-.296-.192-.071.114.278.385.343.463.241.286.459.609.642.935.105.189.197.44.397.543-.15-.778-.39-1.586-.392-2.383zm-10.045.302c.223.066.35.219.362.452l-.694.483zm5.007.24l-.03.031c.147.405.293.742.364 1.177.034.202.013.465.179.603.17-.322.23-.695.385-1.026.09-.19.234-.356.188-.573-.29.143-.461.787-.543 1.086-.15-.399-.104-1.092-.543-1.297zm2.051.303c.341.677.594 1.314.785 2.05.212-.118.183-.329.18-.542-.005-.497.186-.99.152-1.478-.143.048-.168.194-.193.332-.06.329-.06.669-.14.995-.163-.38-.293-1.279-.784-1.357zm6.365.24l.453.665-.664-.302zM8.657 19.18c.647.057.205.652-.06.935zm8.296.724l.272.845c-.224-.157-.488-.414-.604-.664zm-5.502.455l.344.058-.272.965h-.03l-.06-.754zm2.85.174c.062 0 .121.013.169.053.163.138-.067.805-.141.977l-.332-.965c.086-.022.2-.063.304-.065Z'],
      openeuler: ['openEuler', '#3264dc', 'M20.79,9.36 C20.3,9.95 19.04,10.19 18.05,9.88 C17.1,9.59 16.79,8.93 17.31,8.4 C17.8,7.9 18.91,7.68 19.84,7.91 C20.8,8.15 21.25,8.79 20.79,9.36 M16.39,8.15 C15.87,8.66 14.75,8.88 13.95,8.63 C13.5,8.49 13.25,8.21 13.24,7.97 C13.23,7.79 12.94,7.62 12.62,7.53 C12.3,7.43 11.93,7.44 11.56,7.49 C11.46,7.5 11.26,7.54 11.14,7.58 C10.79,7.69 10.5,7.81 10.25,8.01 C9.94,8.25 9.84,8.69 9.85,8.85 C9.86,9.07 10.08,9.27 10.41,9.39 C10.73,9.5 11.14,9.52 11.54,9.46 C12.04,9.34 12.58,9.33 13.02,9.48 C13.83,9.75 14.03,10.45 13.42,11.05 C12.78,11.68 11.55,11.91 10.74,11.57 C10.28,11.38 10.12,11.03 10.1,10.71 C10.08,10.45 9.84,10.25 9.52,10.13 C9.2,10 8.83,10.01 8.4,10.04 C8.35,10.05 8.1,10.09 7.94,10.13 C7.73,10.19 7.3,10.3 6.94,10.64 C6.65,10.92 6.52,11.17 6.45,11.33 C6.41,11.41 6.35,11.61 6.35,11.68 C6.34,11.97 6.51,12.22 6.84,12.39 C7.16,12.55 7.59,12.59 8.03,12.53 C8.57,12.39 9.15,12.4 9.59,12.61 C10.41,12.99 10.51,13.9 9.74,14.65 C8.94,15.43 7.57,15.69 6.76,15.2 C6.31,14.94 6.19,14.54 6.25,14.07 C6.25,14.07 6.25,14.07 6.25,14.07 C6.25,14.07 6.25,13.96 6.23,13.9 C6.23,13.9 6.22,13.81 6.16,13.69 C6.08,13.53 5.94,13.4 5.75,13.3 C5.44,13.12 5.02,13.08 4.59,13.14 C4.04,13.28 3.51,13.26 3.16,13.05 C2.56,12.69 2.74,11.94 3.51,11.37 C3.9,11.07 4.38,10.88 4.84,10.8 L4.84,10.8 C5.27,10.72 5.72,10.53 6.07,10.26 C6.41,10 6.59,9.71 6.6,9.46 L6.61,9.46 C6.61,9.46 6.61,9.33 6.59,9.19 C6.57,8.98 6.58,8.77 6.79,8.54 C6.92,8.39 7.2,8.25 7.51,8.19 C7.72,8.15 7.99,8.16 8.14,8.15 C8.28,8.15 8.51,8.12 8.59,8.1 C8.9,8.01 9.09,7.91 9.32,7.73 C9.55,7.55 9.7,7.36 9.72,7.19 C9.73,7.15 9.74,6.98 9.74,6.96 C9.66,6.56 10.25,6.11 11.05,5.97 C11.46,5.9 11.85,5.92 12.14,6.01 C12.15,6.01 12.16,6.01 12.17,6.01 C12.47,6.09 12.65,6.22 12.72,6.39 L12.73,6.39 C12.73,6.39 12.73,6.4 12.73,6.4 C12.74,6.43 12.75,6.46 12.75,6.49 C12.82,6.67 13.03,6.82 13.35,6.91 C13.68,6.99 14.06,7 14.44,6.94 C14.88,6.83 15.39,6.81 15.83,6.92 C16.62,7.11 16.89,7.66 16.39,8.15 M14.51,17.16 C13.71,18.13 12.13,18.41 11.06,17.77 C10.06,17.18 9.97,16.02 10.78,15.2 C11.55,14.41 12.91,14.16 13.9,14.62 C14.95,15.11 15.26,16.24 14.51,17.16 M22.3,5.46 L12.77,0.2 C12.29,-0.07 11.71,-0.07 11.24,0.2 L1.7,5.46 C1.23,5.73 0.94,6.21 0.94,6.73 L0.94,17.27 C0.94,17.79 1.23,18.27 1.7,18.54 L11.24,23.8 C11.71,24.07 12.29,24.07 12.77,23.8 L22.3,18.54 C22.77,18.27 23.06,17.79 23.06,17.27 L23.06,6.73 C23.06,6.21 22.77,5.73 22.3,5.46'],
      openmediavault: ['OpenMediaVault', '#5dacdf', 'M.945 1.045A.947.947 0 0 0 0 1.988v20.024c0 .534.436.943.945.943h22.11a.944.944 0 0 0 .945-.943V1.988a.941.941 0 0 0-.945-.943Zm.118 1.064h21.875v19.784H1.063ZM3.53 4.385c-.198 0-.361.149-.361.334v3.699c0 .185.162.334.361.334h16.94c.198 0 .36-.15.36-.334v-3.7c0-.184-.161-.333-.36-.333zm2.057.886a1.3 1.3 0 0 1 1.297 1.297 1.3 1.3 0 0 1-1.297 1.3 1.3 1.3 0 0 1-1.299-1.3 1.3 1.3 0 0 1 1.299-1.297m-.002.62a.68.68 0 0 0-.676.677.68.68 0 0 0 .678.678.68.68 0 0 0 .678-.678.68.68 0 0 0-.678-.677ZM3.53 9.816c-.198 0-.361.15-.361.334v3.702c0 .184.162.332.361.332h16.94c.198 0 .36-.15.36-.334v-3.7c0-.184-.161-.334-.36-.334zm2.057.887A1.3 1.3 0 0 1 6.885 12a1.3 1.3 0 0 1-1.297 1.299A1.3 1.3 0 0 1 4.289 12a1.3 1.3 0 0 1 1.299-1.297m-.002.62A.68.68 0 0 0 4.91 12a.68.68 0 0 0 .678.68.68.68 0 0 0 0-1.358ZM3.53 15.247c-.198 0-.361.15-.361.334v3.701c0 .185.162.332.361.332h16.94c.198 0 .36-.15.36-.334v-3.699c0-.184-.161-.334-.36-.334zm2.057.887a1.3 1.3 0 0 1 1.297 1.297 1.3 1.3 0 0 1-1.297 1.298 1.3 1.3 0 0 1-1.299-1.298 1.3 1.3 0 0 1 1.299-1.297m-.002.619a.68.68 0 0 0 .002 1.358.68.68 0 0 0 0-1.358Z'],
      opensuse: ['openSUSE', '#72ac32', 'M10.724 0a12 12 0 0 0-9.448 4.623c1.464.391 2.5.727 2.81.832.005-.19.037-1.893.037-1.893s.004-.04.025-.06c.026-.026.065-.018.065-.018.385.056 8.602 1.274 12.066 3.292.427.25.638.517.902.786.958.99 2.223 5.108 2.359 5.957.005.033-.036.07-.054.083a5.177 5.177 0 0 1-.313.228c-.82.55-2.708 1.872-5.13 1.656-2.176-.193-5.018-1.44-8.445-3.699.336.79.668 1.58 1 2.371.497.258 5.287 2.7 7.651 2.651 1.904-.04 3.941-.968 4.756-1.458 0 0 .179-.108.257-.048.085.066.061.167.041.27-.05.234-.164.66-.242.863l-.065.165c-.093.25-.183.482-.356.625-.48.436-1.246.784-2.446 1.305-1.855.812-4.865 1.328-7.66 1.31-1.001-.022-1.968-.133-2.817-.232-1.743-.197-3.161-.357-4.026.269A12 12 0 0 0 10.724 24a12 12 0 0 0 12-12 12 12 0 0 0-12-12zM13.4 6.963a3.503 3.503 0 0 0-2.521.942 3.498 3.498 0 0 0-1.114 2.449 3.528 3.528 0 0 0 3.39 3.64 3.48 3.48 0 0 0 2.524-.946 3.504 3.504 0 0 0 1.114-2.446 3.527 3.527 0 0 0-3.393-3.64zm-.03 1.035a2.458 2.458 0 0 1 2.368 2.539 2.43 2.43 0 0 1-.774 1.706 2.456 2.456 0 0 1-1.762.659 2.461 2.461 0 0 1-2.364-2.542c.02-.655.3-1.26.777-1.707a2.419 2.419 0 0 1 1.756-.655zm.402 1.23c-.602 0-1.087.325-1.087.727 0 .4.485.725 1.087.725.6 0 1.088-.326 1.088-.725 0-.402-.487-.726-1.088-.726Z'],
      openwrt: ['OpenWrt', '#00b5e2', 'm12 0c-3.906 0-7.4465 1.5949-10.006 4.1543l1.6953 1.6953c2.1278-2.1278 5.069-3.4395 8.3105-3.4395 3.2416 0 6.1833 1.3122 8.3105 3.4395l1.6953-1.6953c-2.56-2.5594-6.0999-4.1543-10.006-4.1543zm0 4.3203c-2.7091 0-5.1685 1.1138-6.9473 2.8926l1.6953 1.6953c1.346-1.346 3.2079-2.1777 5.252-2.1777 2.0435 0 3.9053 0.83172 5.252 2.1777l1.6953-1.6953c-1.7782-1.7782-4.2381-2.8926-6.9473-2.8926zm-7.7285 3.7559c-1.3295 1.6792-2.1113 3.7906-2.1113 6.084 0 5.4189 4.4216 9.8398 9.8398 9.8398 5.4183 0 9.8398-4.4209 9.8398-9.8398 0-2.2934-0.79833-4.4048-2.1113-6.084l-1.7129 1.7129c0.8974 1.2298 1.4297 2.7427 1.4297 4.3711 0 4.1053-3.34 7.4473-7.4453 7.4473-4.1052 0-7.4473-3.342-7.4473-7.4473 0-1.6284 0.53174-3.1413 1.4297-4.3711l-1.7109-1.7129zm7.7285 0.56641c-1.5128 0-2.8928 0.61633-3.9062 1.6133l1.6953 1.6953c1.2219-1.2195 3.2006-1.2195 4.4219 0l1.6953-1.6953c-1.0354-1.0361-2.4416-1.6176-3.9062-1.6133zm0 3.8887c-0.8997 0-1.6289 0.72911-1.6289 1.6289 0 0.8992 0.72921 1.6289 1.6289 1.6289 0.8998 0 1.6289-0.72971 1.6289-1.6289-0.0019-0.8992-0.72971-1.6277-1.6289-1.6289z'],
      opnsense: ['OPNsense', '#d94f00', 'M18.419 11.08h5.259v1.847h-5.254l1.66.885v1.847l-5.111-2.732h-.005V11.08l5.111-2.737v1.847l-1.66.89zm.005 5.54l5.255 2.808v1.841c.01 1.453-1.176 2.744-2.655 2.731H.322v-4.573l5.252-2.808H2.119v-1.847h1.297v1.719l3.216-1.719h2.395v1.846l-3.453 1.847h12.85l-3.455-1.847v-1.846h2.4l3.216 1.719v-1.719h1.297v1.847h-3.458zM3.949 20.307v-.972l-1.83.979v1.84h18.905c.481-.004.848-.393.857-.879v-.96l-1.764-.943v.936H3.949zm-.033-6.496v1.847l5.111-2.732V11.08L3.916 8.343v1.847l1.665.89H.322v1.847h5.254l-1.66.884zM23.679 0v4.572L18.42 7.386h3.462v1.847h-1.303V7.508l-3.222 1.725h-2.39V7.386l3.451-1.847H5.578l3.449 1.847v1.847H6.638L3.416 7.508v1.725H2.119V7.386h3.459L.322 4.572V2.731C.3 1.291 1.495-.012 2.976 0h20.703zm-1.798 1.846H2.976c-.488.009-.847.394-.857.88v.962l1.797.962v-.957h16.168v.956l1.797-.962V1.846z'],
      ol: ['Oracle Linux', '#e9462f', 'M6.5 5.5h11a6.5 6.5 0 0 1 0 13h-11a6.5 6.5 0 0 1 0-13Zm0 3a3.5 3.5 0 0 0 0 7h11a3.5 3.5 0 0 0 0-7Z'],
      parrot: ['Parrot OS', '#0cbfba', 'M12 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0Zm6.267 2.784L13.03 5.54l8.05-.179-8.05 3.333-2.154 2.688 5.007 9.038-1.536-1.605 1.645 3.456-4.937-5.527-6.268-6.28L2.77 12.11l.7-3.442 4.018-.261.823-4.06Z'],
      pfsense: ['pfSense', 'currentColor', 'M2.013 0C.898 0 0 .929 0 2.044v17.775L3.252 8.27h3.282L6.1 9.785h.063c.186-.217.433-.403.742-.62.31-.216.62-.402.96-.588.342-.186.713-.31 1.116-.433.402-.124.805-.155 1.208-.155.867 0 1.579.154 2.198.433.62.279 1.084.712 1.455 1.239.31.464.5 1.019.593 1.669.006.06.027.135.027.189.062.712-.031 1.518-.28 2.385a8.571 8.571 0 0 1-1.02 2.322 9.885 9.885 0 0 1-1.58 1.95 8.125 8.125 0 0 1-2.044 1.364 5.536 5.536 0 0 1-2.354.495 5.655 5.655 0 0 1-1.982-.34c-.588-.217-.99-.62-1.238-1.177h-.062L2.353 24h19.603A2.042 2.042 0 0 0 24 21.956V4.706c-.093-.03-.186-.06-.248-.092a2.771 2.771 0 0 0-.557-.062c-.557 0-1.022.124-1.394.372-.34.248-.65.743-.867 1.518l-.526 1.826h2.013l.495 1.58-1.3 1.27h-2.014l-2.446 8.67h-3.53l2.446-8.67h-1.455l.805-2.85h1.425l.557-2.044c.185-.619.403-1.238.681-1.795a4.996 4.996 0 0 1 1.053-1.487c.433-.434.99-.775 1.641-1.022.65-.248 1.487-.372 2.447-.372.248 0 .464 0 .712.031A2.082 2.082 0 0 0 21.988 0zm6.565 11.118c-.898 0-1.672.278-2.323.805-.65.526-1.083 1.239-1.331 2.106-.248.867-.217 1.579.155 2.105.31.557.929.805 1.858.805.898 0 1.672-.278 2.322-.805.65-.526 1.115-1.238 1.363-2.105.247-.867.185-1.58-.155-2.106-.34-.527-.991-.805-1.89-.805Z'],
      pop: ['Pop!_OS', '#48b9c7', 'M12 0C5.372 0 0 5.373 0 12c0 6.628 5.372 12 12 12 6.627 0 12-5.372 12-12 0-6.627-5.373-12-12-12ZM9.64 2.918c1.091-.026 1.548.229 2.182.635a4.459 4.459 0 0 1 1.902 2.764c.254 1.141.178 2.029-.127 2.664v.05c-.609 1.294-1.622 2.335-3.043 2.842l1.217 3.172c.228.583.432 1.192.254 1.75-.177.558-.989.736-1.572.127-1.116-1.192-4.871-8.702-5.15-9.26-.279-.558-.584-1.016-.584-1.574.026-.837 1.318-1.7 1.953-2.131.634-.431 1.877-1.014 2.968-1.039Zm-.996 2.311c-.789.022-.358 1.669-.197 2.129.178.507.661 1.572 1.193 2.105.127.127.254.229.407.254.152.027.457-.127.584-.33a.932.932 0 0 0 .15-.559 3.232 3.232 0 0 0-.049-1.216c-.228-.787-.711-1.548-1.346-2.055-.127-.102-.279-.229-.457-.279a.901.901 0 0 0-.285-.049Zm8.414 2.027a2.283 2.283 0 0 1 1.588.636c.305.279.33.582.229.963-.102.38-.457 1.194-.736 1.777l-.709 1.344c-1.37 2.435-1.649 2.689-2.03 2.537-.456-.178-.304-2.614.127-5.582.127-.812.329-1.217.557-1.42.171-.152.6-.248.975-.254l-.001-.001Zm-1.859 8.332c.554.011.789.7.656 1.232a.861.861 0 0 1-.379.559c-.203.127-.685.127-.965-.102-.278-.228-.33-.609-.254-.914.076-.304.331-.635.686-.736a.757.757 0 0 1 .256-.039Zm-8.604 2.805h10.809c.52 0 .938.419.938.939v.074c0 .52-.418.94-.938.94H6.595a.936.936 0 0 1-.937-.94v-.074c0-.52.417-.939.937-.939Z'],
      proxmox: ['Proxmox VE', '#e57000', 'M4.928 1.825c-1.09.553-1.09.64-.07 1.78 5.655 6.295 7.004 7.782 7.107 7.782.139.017 7.971-8.542 8.058-8.801.034-.07-.208-.312-.519-.536-.415-.312-.864-.433-1.712-.467-1.59-.104-2.144.242-4.115 2.455-.899 1.003-1.66 1.833-1.66 1.833-.017 0-.76-.813-1.642-1.798S8.473 2.1 8.127 1.91c-.796-.45-2.421-.484-3.2-.086zM1.297 4.367C.45 4.695 0 5.007 0 5.248c0 .121 1.331 1.678 2.94 3.459 1.625 1.78 2.939 3.268 2.939 3.302 0 .035-1.331 1.522-2.94 3.303C1.314 17.11.017 18.683.035 18.822c.086.467 1.504 1.055 2.541 1.055 1.678-.018 2.058-.312 5.603-4.202 1.78-1.954 3.233-3.614 3.233-3.666 0-.069-1.435-1.694-3.199-3.63-2.3-2.508-3.423-3.632-3.96-3.874-.812-.398-2.126-.467-2.956-.138zm18.467.12c-.502.26-1.764 1.505-3.943 3.891-1.763 1.937-3.199 3.562-3.199 3.631 0 .07 1.453 1.712 3.234 3.666 3.544 3.89 3.925 4.184 5.602 4.202 1.038 0 2.455-.588 2.542-1.055.017-.156-1.28-1.712-2.905-3.493-1.608-1.78-2.94-3.285-2.94-3.32 0-.034 1.332-1.539 2.94-3.32C22.72 6.91 24.017 5.352 24 5.214c-.087-.45-1.366-.968-2.473-1.038-.795-.034-1.21.035-1.763.312zM7.954 16.973c-2.144 2.369-3.908 4.374-3.943 4.46-.034.07.208.312.52.537.414.311.864.432 1.711.467 1.574.103 2.161-.26 4.15-2.508.864-.968 1.608-1.78 1.625-1.78s.761.812 1.643 1.798c2.023 2.248 2.559 2.576 4.132 2.49.848-.035 1.297-.156 1.712-.467.311-.225.553-.467.519-.536-.087-.26-7.92-8.819-8.058-8.801-.069 0-1.867 1.954-4.011 4.34z'],
      qnap: ['QNAP QTS', '#3878ba', 'M1.3164 9.955C.438 9.955 0 10.3094 0 11.0177v1.9512c0 .704.438 1.0566 1.3164 1.0566h2.5703c0-.0061.1487.0049.377-.0293-.2145-.3087-.6112-.6434-.9825-.9121l-.0683-.0488H1.6133v-2.1133H3.744v1.793c.6399.1993 1.0793.4554 1.379.6992.0507-.1283.0761-.2763.0761-.4454v-1.9511c0-.6699-.3928-1.0238-1.1758-1.0606v-.002zm4.9649.0528c-.1551 0-.274.044-.3575.1309-.1468.1535-.1164.3461-.1308.3535v3.5176h1.4453s-.0081-1.8582-.0117-2.4063c.0062-.036.0323-.088.1425-.0742 0 0 .0426.0012.0606.0332.2786.445 2.1035 2.4473 2.1035 2.4473h1.5v-4.002H9.5703v2.3281c-.022.0535-.095.044-.1308.006-.258-.399-1.2508-1.7643-1.5684-2.1993-.0202-.0243-.1248-.1348-.3555-.1348Zm6.584 0c-.3665 0-.6468.0763-.8438.2305-.202.1592-.3027.371-.3027.6387v3.1328h1.5273v-1.0664h2.1406v1.0664h1.5293V10.877c0-.2711-.0993-.4848-.2969-.6387-.197-.1542-.4793-.2305-.8457-.2305zm5.9179 0c-.366 0-.6481.0778-.8457.2324-.197.1533-.2976.361-.3027.6192v3.1504h1.5293v-1.045h2.4707c.6714 0 1.0078-.268 1.0078-.8085V10.873c0-.3081-.0845-.529-.248-.664-.2801-.2223-.743-.1877-.7032-.2012zm4.7246.0723c-.248.0126-.4473.2195-.4473.4707 0 .259.2116.4687.4707.4687A.4684.4684 0 0 0 24 10.5508c0-.2593-.2096-.4707-.4688-.4707-.008 0-.0154-.0004-.0234 0zm.002.0683c.0068-.0003.0146 0 .0215 0 .2213.0007.3998.1813.4004.4024a.3996.3996 0 0 1-.4004.3984c-.221-.0005-.4001-.1777-.4004-.3984.0003-.2142.1675-.391.379-.4024zm-.1894.1407v.5332h.0722v-.2364c.0404-.0023.081.0013.1211.002.0326.0073.0642.0456.0684.0508.0452.0579.0807.1224.121.1836h.088l-.0918-.1445a.3512.3512 0 0 0-.0586-.0703.1786.1786 0 0 0-.043-.0274c.0514-.007.0887-.023.1133-.0488.0434-.0465.05-.1157.0137-.1758-.0217-.036-.0561-.0664-.166-.0664zm.0722.0586h.168c.1513 0 .134.1407.0586.168-.0737.0188-.1513.0064-.2266.0097zm-10.1465.7011h2.1407v1.1582H13.246zm5.8965 0h1.9434v1.0371h-1.9434zm-16.3574 1.539c.4791.3043 1.3518.9071 1.6406 1.4571h1.0879c-.1858-.3314-.814-1.1293-2.7285-1.457Z'],
      raspbian: ['Raspberry Pi OS', '#d03260', 'm19.8955 10.8961-.1726-.3028c.0068-2.1746-1.0022-3.061-2.1788-3.7348.356-.0938.7237-.1711.8245-.6182.6118-.1566.7397-.4398.8011-.7398.16-.1066.6955-.4061.6394-.9211.2998-.2069.4669-.4725.3819-.8487.3222-.3515.407-.6419.2702-.9096.3868-.4805.2152-.7295.05-.9817.2897-.5254.0341-1.0887-.7758-.9944-.3221-.4733-1.0244-.3659-1.133-.3637-.1215-.1519-.2819-.2821-.7755-.219-.3197-.2851-.6771-.2364-1.0458-.0964-.4378-.3403-.7275-.0675-1.0584.0356-.53-.1706-.6513.0631-.9117.1583-.5781-.1203-.7538.1416-1.0309.4182l-.3224-.0063c-.8719.5061-1.305 1.5366-1.4585 2.0664-.1536-.5299-.5858-1.5604-1.4575-2.0664l-.3223.0063C9.942.5014 9.7663.2394 9.1883.3597 8.9279.2646 8.807.0309 8.2766.2015c-.2172-.0677-.417-.2084-.6522-.2012l.0004.0002C7.5017.0041 7.369.049 7.2185.166c-.3688-.1401-.7262-.1887-1.0459.0964-.4936-.0631-.654.0671-.7756.219C5.2887.4791 4.5862.3717 4.264.845c-.8096-.0943-1.0655.4691-.7756.9944-.1653.2521-.3366.5013.05.9819-.1367.2677-.0519.5581.2703.9096-.085.3763.0822.6418.3819.8487-.0561.515.4795.8144.6394.9211.0614.3001.1894.5832.8011.7398.1008.4472.4685.5244.8245.6183-1.1766.6737-2.1856 1.56-2.1788 3.7348l-.1724.3028c-1.3491.8082-2.5629 3.4056-.6648 5.5167.124.6609.3319 1.1355.5171 1.6609.2769 2.117 2.0841 3.1082 2.5608 3.2255.6984.524 1.4423 1.0212 2.449 1.3696.949.964 1.977 1.3314 3.0107 1.3308.0152 0 .0306.0002.0457 0 1.0337.0006 2.0618-.3668 3.0107-1.3308 1.0067-.3483 1.7506-.8456 2.4491-1.3696.4766-.1173 2.2838-1.1085 2.5607-3.2255.1851-.5253.3931-1 .517-1.6609 1.8981-2.1113.6843-4.7089-.6649-5.517zm-1.0386-.3715c-.0704.8759-4.6354-3.0504-3.8472-3.1808 2.1391-.3558 3.9191.896 3.8472 3.1808zm-2.0155 4.3649c-1.1481.7409-2.8025.2626-3.6953-1.0681-.8928-1.3306-.6858-3.0101.4623-3.7509 1.1481-.7409 2.8025-.2627 3.6953 1.068.8927 1.3307.6858 3.0101-.4623 3.751zM13.6591 1.3721c.0396.1967.0843.321.1354.3577.2537-.272.4611-.5506.7878-.8123.0011.1537-.0776.3205.1169.4425.1752-.2356.4119-.4459.7263-.6244-.1514.2611-.026.3404.0554.4486.24-.2059.4681-.4144.9109-.5759-.121.1474-.2902.2914-.1108.4607.2473-.1544.496-.3086 1.0833-.4183-.1323.1475-.4059.295-.2401.4426.3104-.1186.6539-.2047 1.034-.2546-.182.1496-.3337.2963-.1846.4122.3323-.1022.7899-.2398 1.2372-.1212l-.2832.2849c-.0314.0382.6623.0297 1.1202.0364-.167.2321-.3375.4562-.437.8548.0454.0459.2723.0204.4862 0-.2194.4618-.6004.5783-.6893.776.134.1015.32.075.5232.006-.158.3254-.4892.5484-.7509.8123.0662.047.1818.075.4555.0425-.2418.257-.5339.492-.8802.7032.0614.0708.2722.0681.4678.0727-.3136.3069-.7173.466-1.0955.6668.1885.1288.3234.0988.4678.097-.2676.2198-.7225.3342-1.1448.4668.0803.1249.1607.1589.3324.194-.447.2473-1.0873.1343-1.2679.2607.0435.1243.1665.2053.3139.2728-.7197.0418-2.6879-.0262-3.0652-1.5156.7367-.8094 2.0813-1.7593 4.394-2.934-1.7994.6022-3.4229 1.405-4.7817 2.5096-1.5978-.7436-.4965-2.6197.283-3.3645zm-1.6126 5.3718c1.1329-.0123 2.5356.8325 2.53 1.6286-.005.7027-.9851 1.2715-2.5213 1.2607-1.5043-.0177-2.5172-.7148-2.5137-1.3957.003-.5603 1.2282-1.5263 2.505-1.4936zm-5.7646-.6006c.1717-.0351.252-.0692.3323-.194-.4223-.1327-.8772-.247-1.1448-.4668.1444.0018.2792.0318.4678-.097-.3783-.2008-.782-.3599-1.0956-.6668.1955-.0048.4064-.002.4677-.0728-.3462-.2113-.6383-.4463-.8801-.7033.2738.0325.3893.0045.4555-.0425-.2617-.264-.593-.487-.7509-.8123.2032.069.3892.0954.5232-.006-.089-.1977-.47-.3142-.6894-.776.214.0204.4409.0459.4863 0-.0994-.3985-.2698-.6226-.4369-.8547.4579-.0067 1.1516.0018 1.1202-.0364l-.2831-.2849c.4472-.1186.9049.019 1.2371.1213.1492-.1159-.0026-.2626-.1847-.4123.3801.05.7236.1361 1.034.2547.1659-.1476-.1076-.2951-.24-.4426.5872.1097.8361.2639 1.0833.4183.1794-.1694.0103-.3133-.1108-.4607.4428.1615.6709.37.911.5759.0814-.1082.2068-.1875.0554-.4486.3143.1785.5511.3888.7263.6244.1945-.122.1159-.2888.1169-.4426.3267.2618.534.5404.7879.8124.0511-.0366.0959-.161.1354-.3577.7794.7448 1.8807 2.6208.2831 3.3646-1.3589-1.1039-2.9817-1.9064-4.78-2.5086 2.3115 1.174 3.6556 2.1239 4.392 2.9328-.3773 1.4895-2.3455 1.5575-3.0651 1.5157.1473-.0676.2703-.1485.3139-.2728-.1806-.1264-.8209-.0134-1.2679-.2607zm2.8175 1.1334c.7881.1304-3.7769 4.0567-3.8472 3.1809-.0719-2.2846 1.7079-3.5367 3.8472-3.1809zm-4.847 8.7567c-1.1094-.8789-1.4668-3.4529.5901-4.6097 1.2394-.3273.4184 5.051-.5901 4.6097zm4.2656 4.5989c-.6257.3719-2.1452.2187-3.2252-1.3095-.7283-1.2823-.6345-2.5872-.123-2.9705.7648-.4589 1.9464.1609 2.8559 1.2003.7923.9405 1.1536 2.5927.4923 3.0797zm-1.2415-5.6086c-1.1481-.7409-1.3551-2.4203-.4623-3.7511.8928-1.3307 2.5472-1.8089 3.6952-1.068 1.1481.7409 1.3551 2.4203.4623 3.7509-.8926 1.3308-2.5471 1.809-3.6952 1.0682zm4.7948 8.2279c-1.3763.0584-2.7258-1.1105-2.7081-1.5157-.0206-.594 1.6758-1.0578 2.782-1.0306 1.1131-.0479 2.6068.3531 2.6097.8851.0184.5166-1.3547 1.6838-2.6836 1.6612zm2.7584-5.8578c.0081 1.3899-1.226 2.5225-2.7562 2.5299-1.5302.0073-2.7773-1.1135-2.7854-2.5033v-.0265c-.008-1.3899 1.2259-2.5226 2.7562-2.5299 1.5302-.0073 2.7773 1.1134 2.7853 2.5033a.7794.7794 0 0 1 .0001.0265zm3.855 2.0029c-1.186 1.6208-2.7916 1.684-3.3896 1.2325-.6255-.5811-.148-2.3854.7094-3.3747v-.0003c.9812-1.0912 2.0302-1.8037 2.7609-1.2469.4919.4828.7805 2.3008-.0807 3.3894zm1.0724-3.4301c-1.0086.4413-1.8298-4.9372-.5901-4.61 2.0568 1.1569 1.6994 3.731.5901 4.61zm-.0256-8.3279h.2985v-.5304h.2986c.1502 0 .2053.0624.2262.2052.0152.1088.0113.2395.0477.3253h.2984c-.0533-.0763-.0515-.2358-.0571-.3213-.0097-.1373-.0513-.2796-.1977-.3176v-.0037c.1502-.061.2149-.1807.2149-.341 0-.2048-.1539-.3738-.3974-.3738h-.732v1.3573zm.2985-1.1255h.3269c.1333 0 .2054.0573.2054.188 0 .1369-.0721.1942-.2054.1942H20.03v-.3822zm-1.0337.4633c0 .7009.5682 1.2694 1.2695 1.2694s1.2695-.5684 1.2695-1.2694c0-.7013-.5683-1.2697-1.2695-1.2697-.7013 0-1.2695.5684-1.2695 1.2697zm2.3275 0c0 .5845-.4737 1.058-1.058 1.058s-1.058-.4735-1.058-1.058c0-.5849.4737-1.058 1.058-1.058s1.058.4731 1.058 1.058z'],
      rhel: ['Red Hat Enterprise Linux', '#ee0000', 'M16.009 13.386c1.577 0 3.86-.326 3.86-2.202a1.765 1.765 0 0 0-.04-.431l-.94-4.08c-.216-.898-.406-1.305-1.982-2.093-1.223-.625-3.888-1.658-4.676-1.658-.733 0-.947.946-1.822.946-.842 0-1.467-.706-2.255-.706-.757 0-1.25.515-1.63 1.576 0 0-1.06 2.99-1.197 3.424a.81.81 0 0 0-.028.245c0 1.162 4.577 4.974 10.71 4.974m4.101-1.435c.218 1.032.218 1.14.218 1.277 0 1.765-1.984 2.745-4.593 2.745-5.895.004-11.06-3.451-11.06-5.734a2.326 2.326 0 0 1 .19-.925C2.746 9.415 0 9.794 0 12.217c0 3.969 9.405 8.861 16.851 8.861 5.71 0 7.149-2.582 7.149-4.62 0-1.605-1.387-3.425-3.887-4.512'],
      rocky: ['Rocky Linux'],
      slackware: ['Slackware', 'currentColor', 'M12.924 1.228c-.584-.01-1.251 0-1.485.027-2.46.282-4.138 1.3-4.753 2.891-.218.552-.274 1.002-.243 1.772.048 1.21.419 2.004 1.262 2.742 1.225 1.06 2.98 1.508 5.998 1.508 2.737 0 3.71.413 3.916 1.675.313 1.867-1.57 3.07-4.414 2.827-1.878-.16-3.496-.912-4.223-1.967a7.772 7.772 0 01-.355-.62c-.382-.76-.64-.978-1.176-.978-.43.005-.732.165-.918.494l-.133.24v4.03l.137.296c.165.344.4.546.744.63.35.09.794-.036 1.42-.402l.5-.29.826.185c1.82.403 2.75.523 4.065.523 1.103.005 1.548-.046 2.455-.285 1.124-.297 1.974-.785 2.717-1.57.8-.844 1.15-1.853 1.097-3.147-.069-1.628-.695-2.698-2-3.414-.96-.525-2.292-.79-4.377-.88-2.042-.086-2.794-.155-3.515-.32-.51-.12-.785-.25-1.076-.515-.653-.589-.59-1.755.136-2.482.642-.637 1.511-.928 2.774-.928 1.432.005 2.393.27 3.412.955.185.127.721.62 1.193 1.092.886.902 1.135 1.082 1.506 1.082.244 0 .59-.163.732-.344.26-.329.303-.63.303-2.2 0-1.66-.043-1.91-.377-2.282-.387-.425-.848-.42-1.75.031l-.59.297-.63-.17c-1.496-.392-2.038-.477-3.178-.504zM0 13.775v9h24v-1H1v-8z'],
      sles: ['SUSE Linux Enterprise', '#20a485', 'M22.6691 10.2274a.392.392 0 0 1-.4295 0c-.2108-.14-.2311-.4327-.061-.602a.3828.3828 0 0 1 .5515-.0002c.1698.1695.1492.4622-.061.6022m-1.12.8819c-.5308-.1245-.952-.5457-1.0768-1.0762-.2444-1.0419.6924-1.9787 1.7346-1.7346.5305.1241.952.545 1.0768 1.0759.2451 1.0425-.692 1.98-1.7346 1.7349zm-5.0114 4.374c.0394.1174.0898.2723.2057.3346.0064.0035.012.0066.019.0085.2128.0775.7598.0645.7598.0645h1.006c.086.0013.8419-.001.8228-.0854-.091-.4041-.5584-.4765-.9142-.688-.328-.1955-.6391-.417-.78-.7984-.0737-.1968-.0302-.6508.0965-.8162.0923-.1196.2285-.199.3749-.231.1622-.0347.3305-.0048.4927.0117.2.0203.3974.0565.5968.0813a7.4343 7.4343 0 0 0 1.1613.0596c.6403-.0177 1.2822-.1197 1.8892-.3266.4238-.1423.8413-.3346 1.2016-.6023.4095-.3044.3019-.2758-.1134-.2333-.4971.0508-.9987.0584-1.4974.0289-.4654-.027-.9245-.082-1.3454-.2981-.3314-.1711-.6162-.3425-.879-.6076-.0394-.04-.0639-.1568.0082-.2314.0698-.0724.2178-.0305.2632.0082.4584.3832 1.1422.6987 1.8501.733.3829.019.7553.026 1.1384.0095.1915-.0088.4804-.0076.6724-.0095.099-.0012.3692.0273.4197-.0778.0152-.0304.014-.0657.0127-.1-.0562-1.532-.1695-3.26-1.7727-3.9923-1.1962-.547-2.9895-1.3943-3.747-1.7458-.1755-.0834-.381.0486-.381.2442 0 .5117.026 1.247.0264 1.9162-.3629-.3696-.974-.6029-1.4397-.8169-.5289-.2425-1.0749-.4482-1.6305-.6212-1.1184-.3464-2.2758-.5597-3.44-.6753-1.3203-.1317-2.6628-.0685-3.9628.2-2.141.4438-4.2454 1.4734-5.8429 2.979-.9806.924-1.7501 2.2373-1.8021 3.5703-.0743 1.8867.4543 2.8997 1.4257 3.9439 1.5492 1.664 4.8835 1.8971 6.234-.0762.6076-.8883.7394-2.093.2984-3.075-.441-.9812-1.4546-1.6904-2.5292-1.7266-.834-.0276-1.7225.3965-2.0422 1.1676-.2438.5889-.1051 1.3165.339 1.7736.173.1785.4073.3245.6632.2673.1508-.0336.2768-.147.2997-.3.0336-.2257-.1638-.372-.2854-.5453-.2194-.3127-.175-.7823.0997-1.048.2317-.2244.5749-.2908.8974-.2898.3003.0006.6073.0543.8664.2057.3641.2143.606.6067.6898 1.0213.2499 1.239-.7574 2.2457-2.1232 2.3247-.6987.0413-1.4098-.1422-1.9552-.5813-1.3813-1.111-1.7197-3.3822-.141-4.5946 1.4988-1.1508 3.3908-.8542 4.5064-.2561.8927.4784 1.558 1.2612 2.0622 2.1266.253.4353.4686.8902.6686 1.352.1924.4442.3724.8918.7575 1.2172.2549.2159.5695.2083.9034.2083h1.9064c.259 0 .1959-.1727.0841-.287-.2527-.2584-.6158-.3168-.952-.4092-.7686-.2114-.6902-1.2289-.4775-1.2289.687 0 .7086.0206 1.3105.013.8685-.012 1.1314-.0625 1.8108.1886.3631.1346.712.4895.9397.814.119.171.218.3365.2736.5019Z'],
      synology: ['Synology DSM', '#687c91', 'M13.44 8.927l-.889.37.056.117a.623.623 0 0 1 .212-.054c.05 0 .093.017.126.046.033.028.058.081.072.16.015.08.022.29.022.634v2.736c0 .189-.013.316-.042.381a.295.295 0 0 1-.118.142c-.053.031-.147.045-.286.045v.12h1.481v-.12c-.154 0-.261-.017-.32-.048a.29.29 0 0 1-.126-.142c-.026-.06-.04-.187-.04-.378V8.927zm-11.722.34c-.33 0-.608.05-.84.147-.233.1-.411.246-.534.436a1.083 1.083 0 0 0-.185.612c0 .338.131.627.393.864.184.167.507.309.968.422.358.091.587.153.688.191a.7.7 0 0 1 .31.183c.058.07.088.158.088.259 0 .155-.07.291-.21.41-.142.116-.35.176-.628.176-.262 0-.47-.066-.625-.197-.154-.132-.255-.339-.307-.619L0 12.23c.056.48.228.845.517 1.096.289.252.704.378 1.244.378.371 0 .68-.054.93-.156a1.263 1.263 0 0 0 .781-1.169 1.29 1.29 0 0 0-.171-.684 1.203 1.203 0 0 0-.472-.437c-.2-.107-.508-.21-.927-.31-.418-.098-.683-.193-.79-.286a.326.326 0 0 1 .009-.524c.14-.105.336-.156.586-.156.24 0 .422.049.542.145.122.097.199.256.237.471l.864-.028c-.013-.395-.154-.71-.425-.949-.271-.235-.674-.353-1.208-.353zm21.808.33a.475.475 0 1 0-.002.95.475.475 0 0 0 .002-.95zm0 .072a.4.4 0 0 1 .401.403c0 .116-.05.22-.128.294l-.086-.135a.396.396 0 0 0-.065-.078.212.212 0 0 0-.048-.03.2.2 0 0 0 .127-.057.144.144 0 0 0 .043-.109.178.178 0 0 0-.025-.091.125.125 0 0 0-.067-.055.309.309 0 0 0-.123-.02h-.266v.606h.08v-.268h.091c.02 0 .036.001.045.003.013.004.025.007.036.014.013.01.024.023.04.043.015.019.035.049.059.083l.08.125h.043a.396.396 0 0 1-.237.08.405.405 0 0 1-.404-.405c0-.224.18-.403.404-.403zm-.157.191h.191c.044 0 .077.01.097.027a.089.089 0 0 1 .03.07.09.09 0 0 1-.016.055.076.076 0 0 1-.047.035.196.196 0 0 1-.085.013h-.17zm-15.037.6c-.41 0-.752.17-1.023.514v-.455h-.754v3.105h.814v-1.401c0-.348.022-.583.063-.713a.583.583 0 0 1 .234-.306.666.666 0 0 1 .385-.118c.11 0 .208.028.287.082.08.054.135.13.17.229.037.099.054.314.054.646v1.581h.816V11.7a2.54 2.54 0 0 0-.046-.55.925.925 0 0 0-.16-.343.83.83 0 0 0-.341-.25 1.285 1.285 0 0 0-.499-.097zm2.65 0a1.7 1.7 0 0 0-.826.2 1.39 1.39 0 0 0-.571.586 1.684 1.684 0 0 0-.202.793c0 .356.068.657.202.904.134.25.33.438.588.566.259.129.53.194.814.194.46 0 .841-.156 1.144-.463.303-.31.455-.698.455-1.167 0-.465-.15-.85-.451-1.156-.3-.305-.683-.457-1.154-.457zm7.315.05c-.351 0-.64.108-.865.323a1.02 1.02 0 0 0-.336.77c0 .194.05.371.147.534.1.162.24.285.423.379-.223.187-.366.335-.429.44a.55.55 0 0 0-.092.271c0 .068.024.13.071.184.046.056.127.116.24.187a9.626 9.626 0 0 0-.329.355c-.113.145-.19.253-.226.336a.41.41 0 0 0-.034.157c0 .12.081.232.246.343.291.19.649.284 1.071.284.55 0 .996-.16 1.337-.477.232-.216.35-.45.35-.694a.613.613 0 0 0-.183-.45.838.838 0 0 0-.49-.227 8.478 8.478 0 0 0-.878-.053 4.257 4.257 0 0 1-.46-.027c-.105-.015-.177-.04-.212-.075-.038-.037-.056-.072-.056-.112a.37.37 0 0 1 .05-.159.868.868 0 0 1 .186-.221c.156.049.309.07.459.07.36 0 .648-.1.864-.301a.956.956 0 0 0 .323-.722c0-.247-.062-.45-.187-.61h.394c.097 0 .15-.002.167-.01a.056.056 0 0 0 .035-.025.289.289 0 0 0 .018-.12.214.214 0 0 0-.02-.105.083.083 0 0 0-.033-.028.83.83 0 0 0-.166-.008h-.639a1.307 1.307 0 0 0-.746-.21zm-2.752 0c-.252 0-.49.065-.714.194a1.437 1.437 0 0 0-.546.61 1.816 1.816 0 0 0-.205.825c0 .381.114.724.34 1.03a1.29 1.29 0 0 0 1.09.543c.28 0 .532-.07.76-.211.23-.14.409-.35.54-.627.13-.276.194-.55.194-.821 0-.385-.118-.725-.354-1.022a1.344 1.344 0 0 0-1.105-.522zm-12.182.009l1.174 3.113a1.193 1.193 0 0 1-.21.431c-.09.112-.23.167-.419.167-.102 0-.218-.013-.344-.04l.067.645c.152.033.307.052.464.052.155 0 .294-.019.418-.052a1.04 1.04 0 0 0 .31-.138.862.862 0 0 0 .224-.234 2.2 2.2 0 0 0 .205-.414l.199-.545 1.085-2.985h-.844l-.722 2.204-.74-2.204zm16.631.078v.122a.84.84 0 0 1 .245.091c.035.029.08.08.136.157.072.102.125.186.158.255l1.088 2.275-.213.526c-.079.194-.158.326-.236.393-.08.068-.15.104-.217.104a.878.878 0 0 1-.167-.05.924.924 0 0 0-.3-.07c-.105 0-.19.025-.25.084a.286.286 0 0 0-.092.22c0 .098.042.183.126.257a.457.457 0 0 0 .322.112c.18 0 .366-.072.56-.223.193-.15.35-.37.469-.664l1.226-3.014a1.6 1.6 0 0 1 .113-.254.55.55 0 0 1 .145-.146.473.473 0 0 1 .188-.053v-.122h-.978v.122c.093 0 .16.008.197.023a.172.172 0 0 1 .083.057.146.146 0 0 1 .023.087c0 .091-.019.18-.056.271l-.675 1.671-.737-1.53c-.074-.15-.11-.268-.11-.356a.21.21 0 0 1 .074-.16.346.346 0 0 1 .224-.063h.068v-.122zm-1.753.08c.175 0 .316.074.43.217.15.196.224.466.224.815 0 .265-.053.46-.16.584a.516.516 0 0 1-.41.188.528.528 0 0 1-.43-.216c-.149-.19-.223-.458-.223-.802 0-.268.054-.461.163-.59a.515.515 0 0 1 .406-.197zm-2.798.054c.242 0 .44.102.598.312.23.308.346.727.346 1.263 0 .429-.07.73-.209.905a.646.646 0 0 1-.528.264c-.286 0-.516-.161-.691-.477-.174-.32-.263-.695-.263-1.135 0-.272.037-.493.11-.669a.731.731 0 0 1 .285-.361.667.667 0 0 1 .352-.102zm-4.463.395c.216 0 .396.084.543.247.144.162.216.397.216.703 0 .311-.072.55-.216.712a.695.695 0 0 1-.543.248.695.695 0 0 1-.542-.248c-.147-.161-.22-.398-.22-.708 0-.308.073-.545.22-.707a.704.704 0 0 1 .542-.247zm6.66 2.498c.265.036.647.065 1.142.08.34.007.566.034.68.083.113.048.17.13.17.241 0 .157-.094.304-.282.442-.19.138-.48.208-.874.208-.414 0-.732-.07-.951-.204-.128-.078-.19-.168-.19-.277 0-.078.024-.169.076-.26a1.51 1.51 0 0 1 .228-.313z'],
      tencentos: ['TencentOS Server', '#168bfa', 'M5 9a7 7 0 0 1 13.4-1.2l-2.2.5A4.8 4.8 0 0 0 7.3 9l4.1 3.1-1.7 1.6L8 12a3 3 0 1 0-2 5.3h1l-2.3 2a5.3 5.3 0 0 1 .3-10.3ZM6 19.4l9-8.7a5.3 5.3 0 1 1 3.7 9.1H6ZM11 17.6h7.7a3 3 0 1 0-2.1-5.2Z'],
      truenas: ['TrueNAS', '#0095d5', 'M24 10.049v5.114l-10.949 6.324v-5.114L24 10.049zm-24 0v5.114l10.956 6.324v-5.114L0 10.049zm12.004-.605l-4.433 2.559 4.433 2.559 4.429-2.559-4.429-2.559zm10.952-1.207l-9.905-5.723v5.118l5.473 3.164 4.432-2.559zm-12-.605V2.513L1.044 8.236l4.432 2.555 5.48-3.159z'],
      ubuntu: ['Ubuntu'],
      uos: ['UnionTech UOS', '#166bff', 'M12 0a12 12 0 1 1 0 24 12 12 0 1 1 0-24Zm0 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18ZM6 7h3v6a3 3 0 0 0 6 0V7h3v6a6 6 0 0 1-12 0Z'],
      unraid: ['Unraid', '#f15a2c', 'M11.406 8.528h1.17v6.926h-1.17zM1.17 15.454H0V8.528h1.17zm4.534.828h1.17v2.645h-1.17zm-2.86-2.969h1.169v4.282h-1.17zm5.703 0h1.17v4.282h-1.17zM22.83 8.528H24v6.926h-1.17zm-4.534-.81h-1.17V5.073h1.17zm2.86 2.95h-1.169V6.406h1.17zm-5.72 0h-1.17V6.406h1.17z'],
      esxi: ['VMware ESXi'],
      void: ['Void Linux', '#649542', 'M15.818 12a3.82 3.82 0 0 1-3.82 3.82A3.82 3.82 0 0 1 8.178 12a3.82 3.82 0 0 1 3.82-3.82 3.82 3.82 0 0 1 3.82 3.82Zm3.179 9.73-2.726-2.725A8.212 8.212 0 0 1 12 20.212 8.212 8.212 0 0 1 3.788 12a8.212 8.212 0 0 1 1.209-4.269l-2.73-2.73A12 12 0 0 0 0 12c0 6.627 5.373 12 12 12a12 12 0 0 0 6.997-2.27zM12 0a12 12 0 0 0-6.997 2.27L7.73 4.994A8.212 8.212 0 0 1 12 3.788 8.212 8.212 0 0 1 20.212 12a8.212 8.212 0 0 1-1.209 4.269l2.73 2.73A12 12 0 0 0 24 12c0-6.627-5.373-12-12-12Z'],
      windows: ['Windows'],
      zorin: ['Zorin OS', '#15a6f0', 'M4 18.944L5.995 22.4h12.01L20 18.944H4zM24 12l-2.013 3.488H9.216l12.771-6.976L24 12zM0 12l2.013-3.488h12.771L2.013 15.488 0 12zm4-6.944L5.995 1.6h12.01L20 5.056H4z'],
    }

    function ConnectionIcon({ host }) {
      const t = useT()
      if (!host) return h('span', { className: 'sv-logo', style: { display: 'flex', color: C.textDim } }, icon('folder', 30))
      const manual = host.osIcon && host.osIcon !== 'auto'
      const os = manual ? host.osIcon : host.detectedOs?.icon
      const [name, color, outline] = Object.hasOwn(OS_ICONS, os) ? OS_ICONS[os] : []
      const detected = host.detectedOs?.prettyName
      const title = manual
        ? [name || t('osTerminal'), detected && t('osDetected', { name: detected })].filter(Boolean).join(' · ')
        : detected || name || t('osUnknown')
      const path = (fill, d) => h('path', { fill, d })
      let shape
      // 主机列表最窄时只有 22px。细线和横向字标在小尺寸下需要单独处理。
      if (os === 'kali') {
        shape = h('g', null, h('circle', { cx: 12, cy: 12, r: 12, fill: '#3275c5' }),
          h('path', { d: outline, fill: 'white', stroke: 'white', strokeWidth: 0.48,
            strokeLinejoin: 'round', transform: 'translate(2.7 2.2) scale(.78)' }))
      } else if (os === 'openbsd' || os === 'raspbian') {
        shape = h('path', { d: outline, fill: color, stroke: color, strokeWidth: 0.2, strokeLinejoin: 'round' })
      } else if (os === 'esxi') {
        shape = h('g', { fill: 'none', strokeWidth: 2.4 },
          h('rect', { x: 2, y: 2, width: 13, height: 13, rx: 3, stroke: '#5291c9' }),
          h('rect', { x: 9, y: 9, width: 13, height: 13, rx: 3, stroke: '#78b74a' }),
          h('path', { d: 'M6 15h6', stroke: '#5291c9' }))
      } else if (os === 'synology' || os === 'qnap') {
        shape = h('g', null,
          h('rect', { x: 2, y: 2, width: 20, height: 12, rx: 2, fill: color }),
          h('path', { fill: '#fff', d: os === 'synology'
            ? 'M5 5h5v6H5zM12 5h5v6h-5zM19 5h1v1h-1zM19 8h1v1h-1z'
            : 'M5 5h2v6H5zM9 5h2v6H9zM13 5h2v6h-2zM17 5h2v6h-2z' }),
          h('path', { d: outline, fill: color, transform: 'translate(0 7.5)' }))
      } else if (outline) {
        shape = path(color, outline)
      } else if (os === 'windows') {
        shape = path('#1684df', 'M3 3h12v12H3zm14 0h12v12H17zM3 17h12v12H3zm14 0h12v12H17z')
      } else if (os === 'centos') {
        shape = ['#a12d94', '#e9a814', '#2874a6', '#78a834'].map((fill, i) =>
          h('path', { key: i, fill, transform: `rotate(${i * 90} 16 16)`,
            d: 'M16 0l3.6 3.6h-7.2zm-5 4.8h4.4V14l-7-7Zm5.6 0H21l2.6 2.6-7 6.6ZM4.8 4.8h4.5L6.7 7.4l7.1 7.9h-9Z' }))
      } else if (os === 'ubuntu') {
        shape = h('g', { transform: 'rotate(-30 16 16)' },
          h('circle', { fill: '#e85420', cx: 16, cy: 16, r: 15 }),
          h('circle', { fill: 'none', stroke: '#fff', strokeWidth: 3, cx: 16, cy: 16, r: 7.9 }),
          ...[0, 120, 240].map(a => h('g', { key: a, transform: `rotate(${a} 16 16)`, stroke: '#e85420', strokeWidth: 1.2 },
            h('circle', { cx: 16, cy: 6.5, r: 2.9, fill: '#fff' }), h('path', { d: 'M16 20v7' }))))
      } else if (os === 'debian') {
        shape = path('#d61955', 'M21 31C8 29 2 19 5 10 7 3 14 0 21 3c8 3 9 11 4 16-4 4-11 3-13-2-2-5 2-9 6-8-3 0-6 4-4 7 2 4 7 4 9 0 3-5 0-11-6-11C11 5 7 10 8 17c0 6 6 12 13 14ZM17 14c1 2 3 1 4-1 0 3-3 5-4 1Z')
      } else if (os === 'rocky') {
        shape = h('g', null, h('circle', { cx: 16, cy: 16, r: 14.5, fill: '#19ad8c' }),
          path('#fff', 'M3.2 22.9 16 10l9.5 9.5-4.2 4.2-5.3-5.3-9.3 9.3Z'))
      }
      return h('span', { className: 'sv-logo', role: 'img', title, 'aria-label': title, style: { flex: 'none', color: C.textDim } },
        shape ? h('svg', { width: 30, height: 30, viewBox: outline || os === 'esxi' ? '-1 -1 26 26' : '0 0 32 32', 'aria-hidden': true, style: { display: 'block' } }, shape)
          : h(SshSettingsIcon, { size: 30 }))
    }

    function ConnectionMenu({ alias, children }) {
      const t = useT()
      const [open, setOpen] = useState(false)
      const wrapper = useRef(null)
      const button = useRef(null)
      const popup = useRef(null)
      useEffect(() => {
        if (!open || !popup.current) return
        const menu = popup.current
        // 设置内容在可滚动面板内，尽量向有空间的一侧打开。
        const box = wrapper.current.getBoundingClientRect()
        const height = menu.offsetHeight
        if (box.bottom + height > window.innerHeight && box.top >= height) menu.style.bottom = '100%'
        menu.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        const dismiss = event => { if (!wrapper.current?.contains(event.target)) setOpen(false) }
        document.addEventListener('pointerdown', dismiss)
        return () => document.removeEventListener('pointerdown', dismiss)
      }, [open])

      return h('div', {
        ref: wrapper, className: 'sv-end', style: { position: 'relative' },
        onBlur: e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false) },
        onKeyDown: e => {
          if (open && e.key === 'Escape') {
            e.stopPropagation()
            setOpen(false)
            button.current?.focus()
          }
        },
      },
      h('button', {
        ref: button, type: 'button', className: 'sv-btn sv-icon', title: t('more'),
        'aria-label': alias + ' · ' + t('more'), 'aria-expanded': open, onClick: () => setOpen(!open),
      }, icon('more', 19)),
      open && h('div', {
        className: 'sv-menu', ref: popup, role: 'group', 'aria-label': t('more'),
        onClick: e => {
          if (e.target.closest('button')) { setOpen(false); button.current?.focus() }
        },
      }, children))
    }

    // inline style 表达不了的状态。选择器与宿主的 hover / active / disabled 行为对齐：
    // 主按钮用 data-variant 排除，改走宿主自己的 button-primary-hover。
    const SCOPE = 'dsh-ssh-vault'
    const EDITOR_CSS = `
      .${SCOPE} .sv-browse:not([hidden]) { display: contents; }
      .${SCOPE} .sv-editor { min-width: 0; margin: 0; }
      .${SCOPE} .sv-editor-head {
        position: sticky; top: 0; z-index: 2; background: var(--dsw-alias-bg-layer-2, Canvas);
        padding: 4px 0 14px; border-bottom: 1px solid ${C.border}; flex-wrap: wrap;
      }
      .${SCOPE} .sv-editor-head h3 { flex: 1; min-width: 7ch; margin: 0 0 0 4px; font-size: 17px; font-weight: 600; }
      .${SCOPE} .sv-editor-head button { min-height: 32px; padding: 0 15px; }
      .${SCOPE} .sv-editor fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
      .${SCOPE} .sv-editor section { display: grid; gap: 12px; padding: 17px 0 19px; }
      .${SCOPE} .sv-editor section h4 { margin: 0; font-size: 14px; font-weight: 600; }
      .${SCOPE} .sv-editor section + section, .${SCOPE} .sv-editor details { border-top: 1px solid ${C.border}; }
      .${SCOPE} .sv-editor summary { display: flex; gap: 10px; align-items: center; cursor: pointer; padding: 13px 2px; list-style: none; }
      .${SCOPE} .sv-editor summary::-webkit-details-marker { display: none; }
      .${SCOPE} .sv-editor summary > span:first-of-type { font-weight: 500; flex: none; }
      .${SCOPE} .sv-editor summary svg { color: ${C.textDim}; }
      .${SCOPE} .sv-preview { flex: 1; min-width: 0; font-size: 12px; color: ${C.textDim}; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; text-align: right; }
      .${SCOPE} .sv-editor details[open] > summary svg:last-child { transform: rotate(180deg); }
      .${SCOPE} .sv-editor details[open] .sv-preview { visibility: hidden; }
      .${SCOPE} .sv-fold-body { display: grid; gap: 12px; padding: 0 0 16px; }
      .${SCOPE} .sv-pair, .${SCOPE} .sv-endpoint { display: grid; gap: 12px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .${SCOPE} .sv-endpoint { grid-template-columns: minmax(0, 1fr) minmax(0, 1.45fr) 82px; }
      .${SCOPE} .sv-control { display: flex; flex-direction: column; gap: 5px; min-width: 0; font-size: 12px; color: ${C.textDim}; }
      .${SCOPE} .sv-control :is(input, select) {
        box-sizing: border-box; min-width: 0; width: 100%; height: 34px; padding: 0 10px; scroll-margin-top: 74px;
        border: 1px solid ${C.borderSubtle}; border-radius: ${C.radiusSm}; background: ${C.inputBg}; color: ${C.text}; font: inherit; font-size: 13px;
      }
      .${SCOPE} .sv-control select { cursor: pointer; }
      .${SCOPE} .sv-editor [aria-invalid=true] { border-color: ${C.bad}; }
      .${SCOPE} .sv-editor :is(input,select,button):disabled { opacity: .55; cursor: not-allowed; }
      .${SCOPE} .sv-credential { padding: 8px 10px; border-radius: ${C.radiusSm}; background: ${C.surface}; font-size: 12px; }
      .${SCOPE} .sv-credential .sv-btn { min-height: 27px; font-size: 12px; padding: 0 9px; }
      .${SCOPE} .sv-key-source { display: flex; flex-wrap: wrap; gap: 3px; padding: 3px; background: ${C.surface}; border-radius: ${C.radiusSm}; }
      .${SCOPE} .sv-key-source button { border: none; flex: 1; font-size: 12px; min-height: 28px; }
      .${SCOPE} .sv-key-source button[aria-pressed=true] { background: ${C.inputBg}; box-shadow: 0 1px 3px rgba(0,0,0,.12); }
      .${SCOPE} .sv-editor .sv-check { display: flex; align-items: center; gap: 6px; font-size: 12px; }
      .${SCOPE} .sv-editor .sv-check input { margin: 0; }
      .${SCOPE} .sv-identity { display: grid; gap: 10px; min-width: 0; }
      .${SCOPE} .sv-identity > div, .${SCOPE} .sv-identity select { min-width: 0; }
      .${SCOPE} .sv-identity .sv-key-head { padding-top: 14px; border-top: 1px solid ${C.border}; }
      .${SCOPE} .sv-fingerprint { padding: 8px 10px; border-radius: ${C.radiusSm}; background: ${C.surface}; }
      .${SCOPE} .sv-fingerprint code { font-size: 12px; overflow-wrap: anywhere; }
      .${SCOPE} .sv-fingerprint button { flex: none; }
      .${SCOPE} .sv-warning { font-size: 12px; color: var(--dsw-alias-state-warn-primary, ${C.textDim}); }
      @container sv-list (max-width: 460px) {
        .${SCOPE} .sv-endpoint { grid-template-columns: minmax(0,1fr) 76px; }
        .${SCOPE} .sv-endpoint > :first-child { grid-column: 1/-1; }
        .${SCOPE} .sv-pair { grid-template-columns: minmax(0,1fr); }
        .${SCOPE} .sv-editor-head button { padding: 0 10px; }
        .${SCOPE} .sv-editor-head h3 { font-size: 15px; }
      }
    `
    // 容器宽度取决于设置侧栏，不能用整个桌面窗口的宽度决定布局。
    const LIST_CSS = `
      .${SCOPE} { container: sv-list / inline-size; min-width: 0; overflow-wrap: anywhere; }
      .${SCOPE} .sv-bar { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .${SCOPE} .sv-grow { flex: 1; min-width: 0; }
      .${SCOPE} .sv-btn {
        display: inline-flex; align-items: center; justify-content: center; gap: 6px;
        flex: none; box-sizing: border-box; min-height: 34px; padding: 0 11px;
        appearance: none; border: 1px solid ${C.border};
        border-radius: ${C.radiusSm}; cursor: pointer; color: ${C.text};
        font: inherit; font-weight: 500; line-height: 1.4; white-space: nowrap; text-decoration: none;
      }
      .${SCOPE} .sv-btn[aria-expanded=true], .${SCOPE} .sv-btn[aria-pressed=true],
      .${SCOPE} a.sv-btn:hover { background: ${C.surface}; border-color: ${C.border}; }
      .${SCOPE} .sv-icon { width: 32px; padding: 0; color: ${C.textDim}; border-color: transparent; }
      .${SCOPE} .sv-search { padding: 0 11px; border-radius: ${C.radiusMd}; color: ${C.textDim}; background: ${C.surface}; }
      .${SCOPE} .sv-search:focus-within { outline: 1px solid ${C.border}; }
      .${SCOPE} .sv-search input {
        min-width: 0; width: 100%; height: 35px; margin: 0; padding: 0;
        font: inherit; color: ${C.text}; background: transparent; border: none; box-shadow: none;
      }
      .${SCOPE} .sv-filters { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)) auto; gap: 8px; margin-top: 10px; }
      .${SCOPE} .sv-item { padding: 0; }
      .${SCOPE} .sv-item + .sv-item { border-top: 1px solid ${C.border}; }
      .${SCOPE} .sv-line { min-height: 68px; }
      .${SCOPE} .sv-name {
        display: flex; align-items: center; gap: 14px; padding: 6px 3px;
        background: transparent; text-align: left; white-space: normal; border: 0;
        border-radius: ${C.radiusMd}; cursor: pointer; font: inherit; color: inherit;
      }
      .${SCOPE} .sv-name[aria-pressed=true] { background: ${C.surface}; }
      .${SCOPE} .sv-name strong { font-size: 14px; font-weight: 600; line-height: 1.45; }
      .${SCOPE} .sv-name .sv-chevron { visibility: hidden; }
      .${SCOPE} .sv-name:is(:hover,:focus-visible,[aria-expanded=true]) .sv-chevron { visibility: visible; }
      .${SCOPE} .sv-stat { display: block; color: ${C.textDim}; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; margin-top: 2px; }
      .${SCOPE} .sv-status { width: 82px; font-size: 12px; flex: none; gap: 7px; }
      .${SCOPE} .sv-test { min-height: 29px; min-width: 59px; font-size: 12.5px; }
      .${SCOPE} .sv-menu {
        position: absolute; right: 0; z-index: 10; width: min(178px, 84cqi); max-height: 75vh; overflow-y: auto;
        background: var(--dsw-alias-bg-layer-1, Canvas); border: 1px solid ${C.borderSubtle};
        border-radius: 11px; box-shadow: 0 5px 24px rgba(0,0,0,.14); padding: 5px;
      }
      .${SCOPE} .sv-menu button { width: 100%; min-height: 32px; white-space: normal; justify-content: flex-start; border: none; }
      .${SCOPE} .sv-menu hr { border: none; border-top: 1px solid ${C.borderSubtle}; margin: 4px 6px; }
      .${SCOPE} .sv-detail { display: grid; grid-template-columns: minmax(0, 8em) minmax(0,1fr); gap: 6px 16px; font-size: 12px; }
      .${SCOPE} .sv-footer { border-top: 1px solid ${C.border}; padding-top: 12px; flex-wrap: wrap; }
      .${SCOPE} .sv-footer .sv-btn { min-height: 29px; font-size: 12px; padding: 0 9px; }
      .${SCOPE} .sv-filters select { min-width: 0; }
      .${SCOPE} .sv-panels { border: 1px solid ${C.border}; border-radius: ${C.radiusMd}; padding: 12px; }
      .${SCOPE} .sv-panels > div + div:not([hidden]) { margin-top: 12px; }
      .${SCOPE} .sv-panels .sv-tab { min-height: 29px; font-size: 12px; padding: 0 8px; border: none; }
      .${SCOPE} .sv-config { padding: 0 8px 10px; }
      .${SCOPE} .sv-tools details { border-top: 1px solid ${C.border}; }
      .${SCOPE} .sv-tools summary { display: flex; align-items: center; gap: 8px; padding: 10px 8px; cursor: pointer; list-style: none; }
      .${SCOPE} .sv-tools summary::-webkit-details-marker { display: none; }
      .${SCOPE} .sv-tools summary:hover { background: ${C.surface}; }
      .${SCOPE} .sv-tools summary svg { color: ${C.textDim}; }
      .${SCOPE} .sv-tools details[open] > summary svg:last-child { transform: rotate(180deg); }
      .${SCOPE} .sv-tool-body { display: flex; flex-direction: column; gap: 8px; padding: 0 8px 12px; }
      .${SCOPE} .sv-tool-body input:not([type]), .${SCOPE} .sv-tool-body input[type=password] { min-width: min(180px, 100%); }
      .${SCOPE} .sv-tool-body label { display: flex; align-items: flex-start; gap: 6px; }
      .${SCOPE} .sv-info:not([hidden]) { display: grid; gap: 10px; font-size: 12px; }
      .${SCOPE} .sv-info-row { display: grid; grid-template-columns: 8em minmax(0, 1fr) auto; align-items: center; gap: 4px 8px; }
      .${SCOPE} .sv-extra { display: grid; gap: 8px; padding-bottom: 12px; }
      .${SCOPE} .sv-extra:empty { display: none; }
      @container sv-list (max-width: 500px) {
        .${SCOPE} .sv-filters { grid-template-columns: repeat(2,minmax(0,1fr)); }
        .${SCOPE} .sv-bar { gap: 5px; }
        .${SCOPE} .sv-name { gap: 9px; }
        .${SCOPE} .sv-info-row { grid-template-columns: minmax(0, 1fr) auto; }
        .${SCOPE} .sv-info-row > :first-child { grid-column: 1 / -1; }
        .${SCOPE} .sv-status { width: 66px; }
        .${SCOPE} .sv-test { min-width: 49px; padding: 0 8px; }
      }
      @container sv-list (max-width: 420px) {
        .${SCOPE} .sv-label, .${SCOPE} .sv-chevron { display: none; }
        .${SCOPE} .sv-toolbar .sv-btn, .${SCOPE} .sv-add { width: 34px; padding: 0; }
        .${SCOPE} .sv-toolbar .sv-btn.sv-filtered { width: auto; padding: 0 6px; }
        .${SCOPE} .sv-line { display: grid; grid-template-columns: minmax(0,1fr) auto auto; gap: 3px 6px; padding: 7px 0; }
        .${SCOPE} .sv-name { grid-area: 1/1/3/2; }
        .${SCOPE} .sv-name strong { font-size: 13px; }
        .${SCOPE} .sv-stat { font-size: 11.5px; }
        .${SCOPE} .sv-status { grid-area: 1/2; justify-content: center; width: auto; }
        .${SCOPE} .sv-line:not(:has(.sv-test)) .sv-status { grid-row: 1/3; }
        .${SCOPE} .sv-test { grid-area: 2/2; }
        .${SCOPE} .sv-end { grid-area: 1/3/3/4; }
        .${SCOPE} .sv-detail { column-gap: 9px; }
      }
      @container sv-list (max-width: 315px) {
        .${SCOPE} .sv-name .sv-logo svg { width: 22px; height: 22px; }
      }
    `
    const CSS = [
      `.${SCOPE} button { transition: background-color .12s ease, border-color .12s ease; }`,
      `.${SCOPE} :is(button, select) { background: transparent; }`,
      `.${SCOPE} button:not([data-variant="primary"]):hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.12)); }`,
      `.${SCOPE} button:not([data-variant="primary"]):active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, rgba(127,127,127,0.18)); }`,
      `.${SCOPE} button[data-variant="primary"] { background: ${C.primaryFill}; }`,
      `.${SCOPE} button[data-variant="primary"]:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, ${C.primaryFill}); }`,
      `.${SCOPE} button:disabled { opacity: .4; cursor: not-allowed; }`,
      `.${SCOPE} :is(button, a, summary, input, select):focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, currentColor); outline-offset: 1px; }`,
      `.${SCOPE} input::placeholder { color: var(--dsw-alias-label-tertiary, ${C.textDim}); }`,
      LIST_CSS,
      EDITOR_CSS,
    ].join('\n')

    /**
     * 调一次宿主路由。
     * @param action - 路由末段。
     * @param payload - JSON 请求体。
     * @param t - 当前语言的取词函数，用于本地生成的错误文案。
     * @returns `{ ok: true, value }` 或 `{ ok: false, error }`。
     */
    async function call(action, payload, t = fallbackT, signal) {
      let response
      try {
        // document-relative：页面用 <base href="./">，绝对路径会逃出部署前缀。
        response = await fetch(`ssh-vault/${action}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}), signal,
        })
      } catch {
        return { ok: false, error: t('transportError') }
      }
      // 404 与 401/403 的含义完全不同：前者是宿主根本没注册路由（进程跑的还是旧代码），
      // 后者只是这次请求没被信任。混成一句话会把排查引向错误方向。
      if (response.status === 404) return { ok: false, error: t('routeMissing') }
      if (response.status === 401 || response.status === 403) return { ok: false, error: t('notAuthorized') }
      if (!response.ok) return { ok: false, error: `${t('transportError')} (HTTP ${response.status})` }
      try {
        const envelope = await response.json()
        if (envelope && envelope.ok === true) return { ok: true, value: envelope.value }
        const message = envelope && envelope.error && envelope.error.message ? envelope.error.message : t('transportError')
        return { ok: false, error: message, code: envelope?.error?.code, details: envelope?.error?.details }
      } catch {
        return { ok: false, error: t('transportError') }
      }
    }

    /** 把一个文件读成 base64（去掉 data URL 前缀）。 */
    function readAsBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => {
          const text = String(reader.result ?? '')
          const comma = text.indexOf(',')
          resolve(comma >= 0 ? text.slice(comma + 1) : text)
        }
        reader.onerror = () => reject(reader.error ?? new Error('read failed'))
        reader.readAsDataURL(file)
      })
    }

    /**
     * 先在本机看一眼选中的文件到底是不是私钥。
     *
     * 这才是真正管用的限制：`accept` 只能按扩展名过滤，而最常见的私钥
     * （`id_rsa`、`id_ed25519`）恰恰没有扩展名——只靠扩展名会把主用途挡在门外。
     * 内容检查既拦得住无关文件，也不会误伤它们。
     *
     * @param file - 用户选中的文件。
     * @param t - 当前语言的取词函数。
     * @returns 问题描述；看起来是私钥时返回 `null`。
     */
    async function inspectKeyFile(file, t = fallbackT) {
      if (file.size > 64 * 1024) return t('keyTooLarge')
      let text
      try {
        text = (await file.text()).slice(0, 8192)
      } catch {
        return t('keyReadError')
      }
      const first = (text.split(/\r?\n/, 1)[0] ?? '').trim()
      if (/^(ssh-rsa|ssh-ed25519|ssh-dss|ecdsa-sha2-|sk-ssh-|sk-ecdsa-)/.test(first)) return t('keyIsPublic')
      if (/^PuTTY-User-Key-File-/.test(first)) return t('keyIsPpk')
      if (!/^-----BEGIN (?:OPENSSH |RSA |DSA |EC |ENCRYPTED )?PRIVATE KEY-----/m.test(text)) return t('keyNotPrivate')
      return null
    }

    /**
     * 认证方式徽章。
     * @param host - 列表里的一条主机记录。
     * @param t - 当前语言的取词函数。
     * @returns 徽章文字数组。
     */
    const externalAuth = { 'keyboard-interactive': 'Keyboard-interactive / OTP', fido: 'FIDO2 / SSH Agent', gssapi: 'GSSAPI / Kerberos' }
    function authBadges(host, t) {
      const badges = []
      if (host.authType === 'key') badges.push(t('keyBadge'))
      else if (host.authType === 'agent') badges.push(t('agentBadge'))
      else if (externalAuth[host.authType]) badges.push(externalAuth[host.authType])
      else if (host.hasPassword) badges.push(t('passwordBadge'))
      else badges.push(t('noPasswordBadge'))
      if (host.hasSudoPassword) badges.push(t('sudoBadge'))
      if (host.credentialRef) badges.push(`credentialRef: ${host.credentialRef}`)
      return badges
    }

    /**
     * 虚拟机兼容状态的一行文字。
     *
     * 状态由 Host 侧的兼容层给出，这里只做翻译与拼接；协议层不认识的状态一律按
     * 「未安装」呈现——那是最保守、也最不可能误导人的结论。
     *
     * @param status - `list` 返回的 `vmControl` 字段。
     * @param t - 当前语言的取词函数。
     * @returns 状态文字。
     */
    function vmCompatText(status, t) {
      if (status?.lifecycle) return t('vmLifecycle')
      if (status === null || status === undefined || typeof status !== 'object') return t('vmCompatUnavailable')
      if (status.state === 'ready') return t('vmCompatReady').replace('{version}', String(status.version ?? '—'))
      if (status.state === 'degraded') return t('vmCompatDegraded').replace('{version}', String(status.version ?? '—'))
      if (status.state === 'incompatible') return t('vmCompatIncompatible')
      if (status.state === 'error') return t('vmError')
      if (status.state === 'disabled') return t('vmCompatDisabled')
      return t('vmCompatUnavailable')
    }

    /** SSH 和 FTP 共用双行列表，敏感操作放在更多菜单。 */
    function SecurityPanel({ record, source, close, reload }) {
      const t = useT()
      const [form, set] = useState(record.security)
      const [busy, wait] = useState(false)
      const [error, fail] = useState('')
      const keys = ['agent', 'read', 'write', ...(source === 'host' ? ['command', 'terminal', 'sudo', 'jump', 'tunnel'] : [])]
      const change = patch => set(old => ({ ...old, ...patch }))
      const save = async e => {
        e.preventDefault()
        wait(true)
        const result = await call('security', { ...form, source, alias: record.alias, days: Number(form.days), confirm: true }, t)
        if (result.ok) { close(); await reload() }
        else { fail(result.error); wait(false) }
      }
      return h('form', { className: 'sv-panels', onSubmit: save },
        h('strong', null, t('secTitle') + ' · ' + record.alias),
        h('div', { style: S.hint }, t('secHint')),
        h('div', { style: S.row }, [['secReadOnly', keys.filter(k => k !== 'read')], ['secFull', []]].map(([label, denied]) =>
          h('button', { type: 'button', key: label, className: 'sv-btn', onClick: () => change({ denied }) }, t(label)))),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(155px,1fr))', gap: 10 } },
          keys.map(key => h('label', { key }, h('input', { type: 'checkbox', checked: !form.denied.includes(key),
            onChange: e => change({ denied: e.target.checked ? form.denied.filter(k => k !== key) : [...form.denied, key] }) }), ' ', t('sec_' + key)))),
        h('div', { style: S.row },
          h('label', null, t('secExpires'), h('input', { style: S.input, type: 'date', value: form.expires, onChange: e => change({ expires: e.target.value }) })),
          h('label', null, t('secDays'), h('input', { style: S.input, type: 'number', required: true, min: 0, max: 365, value: form.days, onChange: e => change({ days: e.target.value }) }))),
        h('div', { style: S.hint }, t('secExpiryHint')),
        error && h('div', { style: S.error }, error),
        h('div', { style: S.row },
          h('button', { type: 'submit', className: 'sv-btn', style: S.primary, disabled: busy }, t('save')),
          h('button', { type: 'button', className: 'sv-btn', disabled: busy, onClick: close }, t('cancel'))))
    }

    function ConnectionRow({ host, site, health, test, onTest, onEdit, onRemove, actions, choice, reload }) {
      const t = useT()
      const [expanded, setExpanded] = useState(false)
      const [showTest, setShowTest] = useState(false)
      const [showFiles, setShowFiles] = useState(false)
      const [securityOpen, setSecurityOpen] = useState(false)
      const nameRef = useRef(null)
      const record = host ?? site
      const running = test?.status === 'running'
      const resultLabel = site
        ? t(test?.status === 'ok' ? 'siteTestOk' : 'siteTestFail')
        : t(test?.status === 'ok' ? 'testOk' : 'testFail')
      const status = (site ? (running ? 'checking' : test?.status) : health?.status) ?? 'idle'
      const color = HEALTH_DOT[status].background
      const statusText = site ? (!test ? t('healthIdle') : running ? t('testing') : resultLabel) : healthTitle(health, t)
      const address = `${record.host}:${record.port || '—'}`
      const endpoint = record.username ? `${record.username}@${address}` : address
      const protocol = site?.protocol === 'ftps' ? `ftps:${site.ftpsMode || 'explicit'}` : site?.protocol
      const subtitle = [endpoint, host?.shell || protocol, host?.vmLinked && t('vmLinked')].filter(Boolean).join(' · ')
      const toggle = () => setExpanded(!expanded)
      const field = (label, value) => value ? [
        h('span', { key: label, style: S.label }, t(label)), h('span', { key: label + '-value' }, value),
      ] : null
      return h('div', { className: 'sv-item', role: 'group', 'aria-label': record.alias },
        h('div', { className: 'sv-bar sv-line' },
          h('button', {
            ref: nameRef, className: 'sv-name sv-grow', title: choice?.disabled ? t('manualOnly') : subtitle,
            'aria-expanded': choice ? undefined : expanded, 'aria-pressed': choice?.checked,
            disabled: choice?.disabled, onClick: choice ? choice.onChange : toggle,
          },
          h(ConnectionIcon, { host }),
          h('span', { className: 'sv-grow' },
            h('span', { className: 'sv-bar' }, h('strong', null, record.alias),
              !choice && h('span', { className: 'sv-chevron', style: S.label }, icon(expanded ? 'up' : 'down', 13))),
            h('span', { className: 'sv-stat' }, subtitle))),
          h('span', { className: 'sv-bar sv-status', style: { color }, title: statusText },
            h('span', { style: { ...S.dot, background: color } }), t(status)),
          !choice && h('button', { type: 'button', className: 'sv-btn sv-icon', title: t('fmOpen'),
            'aria-label': t('fmOpen') + ' ' + record.alias, onClick: () => setShowFiles(true) }, icon('folder')),
          !choice && h('button', {
            className: 'sv-btn sv-test', disabled: status === 'checking', title: t('test'),
            'aria-label': `${t('test')} ${record.alias}`, onClick: () => { setShowTest(true); onTest() },
          }, t('testShort')),
          choice ? h('input', { type: 'checkbox', className: 'sv-end', 'aria-label': record.alias, ...choice })
            : h(ConnectionMenu, { alias: record.alias },
              h('button', { className: 'sv-btn', onClick: toggle }, icon('info'), t('details')),
              h('button', { className: 'sv-btn', onClick: () => onEdit(nameRef.current) }, icon('edit'), t('edit')),
              record.security && h('button', { className: 'sv-btn', onClick: () => setSecurityOpen(true) }, icon('info'), t('secTitle')),
              actions,
              h('hr'),
              h('button', { className: 'sv-btn', style: { color: C.bad }, onClick: onRemove }, icon('remove'), t('remove')))),
        showFiles && h(FilesDialog, { queue: transfers, initial: { alias: record.alias, source: site ? 'site' : 'host' },
          close: () => setShowFiles(false) }),
        h('div', { className: 'sv-extra' },
          record.security?.denied.length > 0 && h('small', null, t('secRestricted')),
          record.security?.due !== undefined && h('strong', { style: S.badText },
            t(record.security.due < 0 ? 'secExpired' : 'secDue', { n: record.security.due }) + ' · ' + record.security.expires),
          securityOpen && h(SecurityPanel, { record, source: site ? 'site' : 'host', close: () => setSecurityOpen(false), reload }),
          host?.pendingCleanup ? h('strong', { style: S.badText }, t('cleanupBadge')) : null,
          site?.protocol === 'ftp' ? h('strong', { style: S.badText }, t('siteCleartextBadge')) : null,
          site?.insecure ? h('strong', { style: S.badText }, t('siteInsecureBadge')) : null,
          expanded && h('div', { className: 'sv-detail' },
            field('host', endpoint), field('authType', authBadges(record, t).join(' · ')),
            field('shellLabel', host?.shell), field('jump', host?.jump),
            field('siteProtocol', protocol), field('siteRootBadge', site?.rootPath),
            field('description', record.description), field('tagList', record.tags.join(', ')),
            field('updatedAt', record.updatedAt?.slice(0, 19).replace('T', ' '))),
          showTest && test && !running ? h('div', { role: 'status' },
            h('div', { className: 'sv-bar' },
              h('span', { className: 'sv-grow', style: test.status === 'ok' ? S.okText : S.badText }, resultLabel),
              h('button', { className: 'sv-btn sv-icon', 'aria-label': t('done'), onClick: () => setShowTest(false) }, icon('close'))),
            test.detail ? h('pre', { style: S.pre }, test.detail) : null,
            test.notes?.length ? h('pre', { style: S.pre }, test.notes.join('\n')) : null) : null))
    }

    // 列表只含脱敏地址。先读取地址再创建草稿，避免迟到的响应覆盖输入。
    function ConnectionEditor({ record, site, entries, onDone, onCancel, reload }) {
      const t = useT()
      const tRef = useRef(t)
      tRef.current = t
      const [attempt, setAttempt] = useState(0)
      const [address, setAddress] = useState(null)
      const [error, setError] = useState('')
      const root = useRef(null)
      const alias = record?.alias
      useEffect(() => {
        root.current?.scrollIntoView({ block: 'start' })
        if (!alias) return
        root.current?.focus({ preventScroll: true })
        let active = true
        call(site ? 'revealSite' : 'reveal', { alias }, tRef.current).then((result) => {
          if (!active) return
          if (!result.ok) setError(result.error)
          else if (!result.value?.host || !result.value.username) setError(tRef.current('loadFailed'))
          else setAddress(result.value)
        })
        return () => { active = false }
      }, [alias, site, attempt])

      const title = site ? t(record ? 'editSite' : 'addSite') : t(record ? 'editHost' : 'add')
      const loading = record && !address
      return h('div', { ref: root, className: 'sv-editor', tabIndex: loading ? -1 : undefined, 'aria-label': title,
        onKeyDown: (event) => {
          if (loading && event.key === 'Escape') { event.stopPropagation(); onCancel() }
        } },
        loading ? h('div', { style: S.page },
          h('div', { className: 'sv-bar sv-editor-head' },
            h('h3', null, title),
            h('button', { className: 'sv-btn', onClick: onCancel }, t('cancel'))),
          error ? h('div', { style: S.row },
            h('span', { style: S.error, role: 'alert' }, error),
            h('button', { style: S.button, onClick: () => { setError(''); setAttempt(attempt + 1) } }, t('retry')))
            : h('span', { role: 'status', style: S.label }, t('loading')))
          : h(ConnectionForm, { record: record ? { ...record, ...address } : null, site, entries, title, onCancel, onDone, reload }))
    }

    const sitePorts = { ftp: 21, ftps: 21, 'ftps-implicit': 990, sftp: 22 }

    /** 连接草稿不进入列表。认证方式决定可见字段和提交内容。 */
    function ConnectionForm({ record, site, entries, title, onCancel, onDone, reload, vm }) {
      const t = useT()
      const form = useRef(null)
      const fileInput = useRef(null)
      useEffect(() => { form.current?.elements.namedItem('alias')?.focus({ preventScroll: true }) }, [])
      const [initial, setInitial] = useState(() => {
        const protocol = record?.protocol === 'ftps' && record.ftpsMode === 'implicit' ? 'ftps-implicit' : record?.protocol || 'ftp'
        return {
        alias: record?.alias ?? '', host: record?.host ?? '', port: String(record?.port || (site ? sitePorts[protocol] : 22)),
        username: record?.username ?? '', authType: record?.authType ?? 'password',
        password: '', passphrase: '', keyPath: record?.privateKeyPath ?? '', certificatePath: record?.certificatePath ?? '',
        keySource: record?.privateKeyPath ? 'path' : 'upload', keyFile: null,
        uploadPassphrase: '', uploadCertificatePath: '',
        ...(site ? {
          protocol, rootPath: record?.rootPath ?? '', caCert: record?.caCert ?? '', siteInsecure: !!record?.insecure,
        } : {
          jump: record?.jump ?? '', shell: record?.shell ?? 'bash',
          osIcon: record?.osIcon ?? 'auto',
          strict: record?.hostKeyPolicy === 'strict', compression: !!record?.compression,
        }),
        bindAddress: record?.bindAddress ?? '',
        description: record?.description ?? '', tags: record?.tags.join(', ') ?? '',
        ...(vm ? {
          alias: vm.seed.alias, host: vm.seed.host, port: String(vm.seed.port), username: vm.seed.username,
          description: vm.seed.description, tags: vm.seed.tags.join(', '), shell: vm.seed.shell,
          keySource: 'path', strict: true,
        } : {}),
        }
      })
      const [draft, setDraft] = useState(initial)
      const [replacePassword, setReplacePassword] = useState(false)
      const [errors, setErrors] = useState({})
      const [busy, setBusy] = useState(false)
      const [reading, setReading] = useState(false)
      const [identityBusy, setIdentityBusy] = useState(false)
      const [syncFailed, setSyncFailed] = useState(false)
      const [showIdentity, setShowIdentity] = useState(false)
      const { protocol, keySource, keyFile } = draft
      const ftps = protocol === 'ftps' || protocol === 'ftps-implicit'
      const passwordOnly = site && protocol !== 'sftp'
      const authType = passwordOnly ? 'password' : draft.authType
      const saving = busy || reading || identityBusy
      const external = !!externalAuth[authType]
      const upload = keySource === 'upload'
      // 口令和证书只跟随各自来源的私钥，来回切换不丢失草稿。
      const passphrase = upload ? 'uploadPassphrase' : 'passphrase'
      const certificate = upload ? 'uploadCertificatePath' : 'certificatePath'
      const savedPassword = !!(record?.hasPassword || record?.credentialRef)
      const keepPassword = savedPassword && !replacePassword
      const changes = Object.keys(initial).filter((key) => draft[key] !== initial[key])
      const pendingVm = useRef(null)
      useEffect(() => () => pendingVm.current?.abort(), [])
      useEffect(() => {
        const guard = vm?.guard
        if (!guard) return
        guard.current = () => !saving && (!changes.length || window.confirm(t('discard')))
        return () => { guard.current = null }
      }, [vm?.guard, saving, changes.length, t])
      const identityBlocked = changes.some((key) => !['description', 'tags', 'osIcon'].includes(key))
      const cancel = () => {
        if (!busy && !identityBusy && (!changes.length || window.confirm(t('discard')))) onCancel()
      }
      const update = (name, value) => {
        setDraft((current) => ({ ...current, [name]: value,
          ...(vm && name === 'authType' ? { password: '', passphrase: '' } : {}) }))
        setErrors((current) => name === 'authType' || name === 'keySource' ? {}
          : { ...current, [name]: '', save: '' })
      }

      const changeProtocol = (event) => {
        const next = event.target.value
        // 默认端口跟着协议变，保留用户配置的非标准端口。
        const auto = !draft.port.trim() || Number(draft.port) === sitePorts[protocol]
        setDraft({ ...draft, protocol: next, port: auto ? String(sitePorts[next]) : draft.port })
        setErrors({})
      }

      // 轮换即使未完成清理，也可能已经切换了登录私钥。保留备注草稿，不能用旧路径覆盖新密钥。
      const syncIdentity = async () => {
        const next = (await reload())?.hosts.find((entry) => entry.alias === record.alias)
        setSyncFailed(!next)
        if (!next) return
        const keyPath = next.privateKeyPath || ''
        setInitial((value) => ({ ...value, keyPath }))
        setDraft((value) => ({ ...value, keyPath }))
      }
      const useKey = (keyPath, secret) => {
        setDraft((value) => ({ ...value, authType: 'key', keySource: 'path', keyPath, passphrase: secret, certificatePath: '' }))
        setErrors({})
        form.current.elements.namedItem('authType')?.focus()
      }

      const pickFile = async (event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return
        setReading(true)
        const problem = await inspectKeyFile(file, t)
        update('keyFile', problem ? null : file)
        if (problem) setErrors((current) => ({ ...current, keyFile: problem }))
        setReading(false)
      }

      const submit = async (event) => {
        event.preventDefault()
        if (saving || syncFailed || pendingVm.current) return
        const alias = draft.alias.trim()
        const host = draft.host.trim()
        const username = draft.username.trim()
        const port = site && !draft.port.trim() ? sitePorts[protocol] : Number(draft.port)
        const invalid = {}
        if (!alias) invalid.alias = t('required')
        else if (!/^[A-Za-z0-9._-]+$/.test(alias)) invalid.alias = t('invalidAlias')
        else if (alias !== record?.alias && entries.some((item) => vm ? item.alias.toLowerCase() === alias.toLowerCase() : item.alias === alias)) invalid.alias = t('duplicateAlias')
        if (!host) invalid.host = t('required')
        if ((draft.port.trim() && !/^\d+$/.test(draft.port.trim())) || port < 1 || port > 65535) invalid.port = t('invalidPort')
        if (!username) invalid.username = t('required')
        if (authType === 'password' && !keepPassword && !draft.password) invalid.password = t('required')
        if (authType === 'key') {
          if (upload && !keyFile) invalid.keyFile = errors.keyFile || t('selectPrivateKey')
          if (!upload && !draft.keyPath.trim()) invalid.keyPath = t('required')
        }
        if (draft.jump) {
          const hops = new Map(entries.map((entry) => [entry.alias, entry.jump]))
          const seen = new Set([alias, record?.alias])
          let depth = 0
          for (let hop = draft.jump; hop; hop = hops.get(hop)) {
            if (seen.has(hop)) { invalid.jump = t('jumpLoop'); break }
            if (++depth > 8) { invalid.jump = t('jumpLimit'); break }
            seen.add(hop)
          }
          if (authType === 'keyboard-interactive') invalid.jump = t('otpDirect')
        }
        setErrors(invalid)
        const first = Object.keys(invalid)[0]
        if (first) {
          const input = form.current.elements.namedItem(first)
          const group = input?.closest('details')
          if (group) group.open = true
          input?.focus()
          return
        }
        if (vm && !window.confirm([t('vmCreateConfirm'), vm.name, alias, host + ':' + port].join('\n'))) return
        const detach = record?.vmLinked && (host !== record.host || port !== record.port || draft.jump !== (record.jump || ''))
        if (detach && !window.confirm(t('vmDetachConfirm'))) return
        const payload = {
          alias, host, port, username, authType,
          ...(vm ? { vm: { key: vm.key, instance: vm.instance, revision: '' }, confirm: true } : {}),
          ...(record ? { renameFrom: record.alias } : {}),
          ...(record?.vmLinked ? { vmRevision: record.vmRevision, confirmDetach: !!detach } : {}),
          ...(site ? {
            protocol: ftps ? 'ftps' : protocol, rootPath: draft.rootPath.trim(),
            ...(ftps ? {
              ftpsMode: protocol === 'ftps-implicit' ? 'implicit' : 'explicit',
              insecure: draft.siteInsecure, caCert: draft.caCert.trim(),
            } : {}),
          } : {
            jump: draft.jump, compression: draft.compression,
            hostKeyPolicy: external || draft.strict ? 'strict' : 'accept-new',
            shell: draft.shell.trim() || 'bash',
            osIcon: draft.osIcon,
          }),
          bindAddress: draft.bindAddress.trim(),
          description: draft.description,
          tags: draft.tags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean),
        }
        setBusy(true)
        if (authType === 'password') payload.password = keepPassword ? '' : draft.password
        if (authType === 'key') {
          payload.certificatePath = draft[certificate].trim()
          if (draft[passphrase]) payload.passphrase = draft[passphrase]
          if (!upload) payload.privateKeyPath = draft.keyPath.trim()
          else {
            try {
              payload.privateKeyFile = { name: keyFile.name, base64: await readAsBase64(keyFile) }
            } catch {
              setBusy(false)
              setErrors({ keyFile: t('keyReadError') })
              return
            }
          }
        }
        const controller = vm ? new AbortController() : null
        pendingVm.current = controller
        const timer = controller && setTimeout(() => {
          if (pendingVm.current !== controller) return
          controller.abort()
          pendingVm.current = null
          setBusy(false)
          setErrors({ save: t('vmSaveTimeout') })
        }, 50000)
        controller?.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
        const request = call(vm ? 'vmCreate' : site ? 'saveSite' : 'save', payload, t, controller?.signal)
        if (vm) {
          // Only the vault editor handles credentials. Discard after synchronous
          // serialization even if the request fails, times out or is cancelled.
          delete payload.password
          delete payload.passphrase
          setDraft(current => ({ ...current, password: '', passphrase: '' }))
        }
        const result = await request
        if (timer) clearTimeout(timer)
        if (controller?.signal.aborted) return
        pendingVm.current = null
        if (!result.ok) {
          setBusy(false)
          setErrors({ save: result.error })
          form.current?.scrollIntoView({ block: 'start' })
          return
        }
        if (vm) await onDone(result.value.link)
        else await onDone(alias)
      }

      const message = (name) => errors[name] ? h('span', { role: 'alert', style: S.error }, errors[name]) : null
      const field = (name, label, props = {}, options) => {
        const control = {
          name, 'aria-label': t(label), 'aria-invalid': !!errors[name], value: draft[name],
          onChange: (e) => update(name, e.target.value), ...props,
        }
        return h('label', { className: 'sv-control' }, t(label),
          options ? h('select', control, ...options.map(([value, text]) => h('option', { key: value, value }, text)))
            : h('input', control), message(name))
      }
      const check = (name, forced = false) => h('label', { className: 'sv-check' },
        h('input', { type: 'checkbox', checked: forced || draft[name], disabled: forced,
          onChange: (event) => update(name, event.target.checked) }), t(name))
      const fold = (symbol, label, preview, ...body) => h('details', null,
        h('summary', null, icon(symbol), h('span', null, t(label)), h('span', { className: 'sv-preview' }, preview), icon('down')),
        h('div', { className: 'sv-fold-body' }, ...body))

      const passwordField = keepPassword
        ? h('div', { className: 'sv-bar sv-credential' },
          icon('key'), h('span', { className: 'sv-grow' }, t(record.credentialRef ? 'storedCredential' : 'storedPassword')),
          h('button', { type: 'button', className: 'sv-btn', onClick: () => setReplacePassword(true) }, t('replacePassword')))
        : h('div', { style: S.row },
          h('div', { className: 'sv-grow' }, field('password', 'password', {
            type: 'password', autoComplete: 'new-password', autoFocus: replacePassword,
          })),
          savedPassword && h('button', { type: 'button', style: { ...S.button, alignSelf: 'flex-end' },
            onClick: () => { update('password', ''); setReplacePassword(false) } }, t('keepPassword')))

      const keyFields = authType === 'key' && h('div', { className: 'sv-fold-body' },
        !vm && h('div', { className: 'sv-key-source', role: 'group', 'aria-label': t('keySource') },
          ...['path', 'upload'].map((mode) => h('button', {
            key: mode, type: 'button', className: 'sv-btn', 'aria-pressed': keySource === mode,
            onClick: () => update('keySource', mode),
          }, t(mode === 'path' ? 'localPath' : 'upload')))),
        upload ? h('div', null,
          h('div', { style: S.row },
            h('input', { ref: fileInput, type: 'file', hidden: true, onChange: pickFile }),
            h('button', { type: 'button', name: 'keyFile', style: S.button, 'aria-invalid': !!errors.keyFile,
              onClick: () => fileInput.current?.click() }, t('chooseFile')),
            h('span', { className: 'sv-grow', style: S.label }, keyFile?.name || t('keyFormats'))),
          message('keyFile'))
          : field('keyPath', 'privateKey', { placeholder: 'C:\\keys\\id_ed25519' }),
        field(passphrase, 'passphrase', { type: 'password', autoComplete: 'new-password',
          placeholder: !upload && record?.privateKeyPath === draft.keyPath.trim() ? t('keepPassphrase') : '' }),
        field(certificate, 'certificatePath', { placeholder: 'C:\\keys\\id_ed25519-cert.pub' }))

      const jumpOptions = site ? [] : entries.filter((item) => item.alias !== record?.alias).map((item) => [item.alias, item.alias])
      if (draft.jump && !jumpOptions.some(([name]) => name === draft.jump)) jumpOptions.push([draft.jump, draft.jump])
      const authHint = { agent: 'agentHint', 'keyboard-interactive': 'otpHint', fido: 'fidoHint', gssapi: 'kerberosHint' }[authType]
      return h('form', {
        ref: form, tabIndex: -1, noValidate: true, onSubmit: submit, 'aria-label': title, 'aria-busy': saving,
        onKeyDown: (event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.stopPropagation()
            cancel()
          }
        },
      },
      h('div', { className: 'sv-editor-head sv-bar' },
        site ? icon('folder', 23) : h(ConnectionIcon, { host: { detectedOs: record?.detectedOs, osIcon: draft.osIcon } }),
        h('h3', null, title),
        h('button', { type: 'button', className: 'sv-btn', disabled: busy || identityBusy, onClick: cancel }, t('cancel')),
        h('button', { type: 'submit', className: 'sv-btn', 'data-variant': 'primary', style: S.primary,
          disabled: saving || syncFailed }, t(busy ? 'saving' : vm ? 'vmCreate' : 'save'))),
      message('save'),
      syncFailed && h('div', { role: 'alert', style: S.row },
        h('span', { style: S.badText }, t('identitySync')),
        h('button', { type: 'button', style: S.button, disabled: saving, onClick: syncIdentity }, t('retry'))),
      h('fieldset', { disabled: saving },
        h('section', null,
          h('h4', null, t('connection')),
          h('div', { className: 'sv-endpoint' },
            field('alias', 'alias', { placeholder: site ? 'files' : 'web-01' }),
            field('host', site ? 'siteHost' : 'host', { placeholder: site ? 'files.example.com' : '192.0.2.10' }),
            field('port', 'port', { inputMode: 'numeric', placeholder: site ? String(sitePorts[protocol]) : '22' })),
          site && h('div', { className: 'sv-pair' },
            field('protocol', 'siteProtocol', { onChange: changeProtocol }, [
              ['ftp', t('siteProtocolFtp')], ['ftps', t('siteFtpsExplicit')],
              ['ftps-implicit', t('siteFtpsImplicit')], ['sftp', t('siteProtocolSftp')],
            ]),
            field('rootPath', 'siteRootPath', { placeholder: '/', title: t('siteRootPathHint') })),
          protocol === 'ftp' && h('span', { className: 'sv-warning' }, t('siteFtpWarning')),
          ftps && draft.siteInsecure && h('span', { className: 'sv-warning' }, t('siteInsecureHint'))),
        h('section', null,
          h('h4', null, t('login')),
          h('div', { className: passwordOnly ? undefined : 'sv-pair' },
            field('username', 'username', { autoComplete: 'off' }),
            !passwordOnly && field('authType', 'authType', {}, [
              ['password', t('authPassword')], ['key', t('authKey')], ['agent', 'SSH Agent'], ...site ? [] : Object.entries(externalAuth),
            ])),
          authType === 'password' ? passwordField : keyFields,
          authHint && h('div', { style: S.label }, t(authHint))),
        !site && record && h('details', { onToggle: (e) => { if (e.currentTarget.open) setShowIdentity(true) } },
          h('summary', null, icon('key'), h('span', null, t('identity')),
            h('span', { className: 'sv-preview', style: record.pendingCleanup ? S.badText : undefined },
              record.pendingCleanup ? t('cleanupBadge') : ''), icon('down')),
          h('div', { className: 'sv-fold-body' },
            identityBlocked ? h('span', { style: S.label }, t('identitySave'))
              : showIdentity && h(IdentityPanel, { alias: record.alias, syncIdentity, onBusy: setIdentityBusy, useKey }))),
        site ? fold('settings', 'advanced',
          [ftps && t(draft.siteInsecure ? 'siteInsecureBadge' : 'verifyCert'), draft.bindAddress].filter(Boolean).join(' · '),
          field('bindAddress', 'bindAddress'),
          ftps && field('caCert', 'siteCaCert', { placeholder: 'C:\\certs\\ca.pem', disabled: draft.siteInsecure }),
          ftps && check('siteInsecure'))
        : fold('settings', 'advanced', [draft.jump || t('connectDirect'), draft.shell || 'bash'].join(' · '),
          h('div', { className: 'sv-pair' },
            !vm && field('jump', 'jump', { disabled: authType === 'keyboard-interactive' && !draft.jump },
              [['', t('connectDirect')], ...jumpOptions]),
            field('bindAddress', 'bindAddress')),
          h('div', { className: 'sv-pair' },
            field('shell', 'shell', { placeholder: 'bash', title: t('shellHint') }),
            field('osIcon', 'osIcon', {}, [
              ['auto', [t('osAuto'), record?.detectedOs?.prettyName].filter(Boolean).join(' · ')],
              ['terminal', t('osTerminal')],
              ...Object.entries(OS_ICONS).map(([id, [name]]) => [id, name]),
            ])),
          h('span', { style: S.hint }, t('defaultShell')),
          h('div', { style: S.row }, check('strict', !!vm || external), check('compression'))),
        fold('edit', 'notesTags', [draft.description, draft.tags].filter(Boolean).join(' · '),
          field('description', 'description'),
          field('tags', 'tagList', { placeholder: t('tagsHint') }))))
    }


    // 互斥折叠，切换时保留未提交的表单内容。旧版浏览器不支持 name 时仍可独立展开。
    function vaultTool(symbol, title, { status, onToggle }, ...children) {
      return h('details', { name: 'ssh-vault-tools', onToggle },
        h('summary', null, icon(symbol), h('span', { className: 'sv-grow' }, title), status, icon('down')),
        h('div', { className: 'sv-tool-body' }, ...children))
    }

    /**
     * 诊断日志卡片：一个开关、日志路径、最近几条记录。
     *
     * 开关独立于主机表单——它不属于任何一台主机，改动立即生效，不需要「保存」。
     * 关闭时插件完全不写日志；开启后记录的是错误与关键事件，口令字段在落盘前已被抹掉。
     */
    function DiagnosticsCard() {
      const t = useT()
      const tRef = useRef(t)
      tRef.current = t
      const [state, setState] = useState({ status: 'loading', enabled: false, path: '', bytes: 0, entries: [], error: '' })
      const [busy, setBusy] = useState(false)
      const [cleared, setCleared] = useState(false)

      const apply = (value) => {
        setState({
          status: 'ready',
          enabled: value?.enabled === true,
          path: typeof value?.path === 'string' ? value.path : '',
          bytes: Number.isFinite(value?.bytes) ? value.bytes : 0,
          entries: Array.isArray(value?.entries) ? value.entries : [],
          error: '',
        })
      }

      const load = useCallback(async () => {
        const result = await call('diagnostics', undefined, tRef.current)
        if (result.ok) apply(result.value)
        else setState((s) => ({ ...s, status: 'ready', error: result.error }))
      }, [])

      useEffect(() => { load() }, [load])

      const run = async (action, payload) => {
        setBusy(true)
        const result = await call(action, payload, tRef.current)
        setBusy(false)
        if (result.ok) apply(result.value)
        else setState((s) => ({ ...s, error: result.error }))
        return result.ok
      }

      const toggle = async () => {
        setCleared(false)
        await run('setDiagnostics', { enabled: !state.enabled })
      }

      const clear = async () => {
        if (await run('clearDiagnostics', {})) setCleared(true)
      }

      const openLogs = async () => {
        const result = await call('openLogs', {}, tRef.current)
        if (!result.ok) setState((s) => ({ ...s, error: result.error }))
      }

      const size = state.bytes > 0 ? ` · ${(state.bytes / 1024).toFixed(1)} KB` : ''

      const status = state.status === 'ready' && !state.error
        ? h('span', { style: state.enabled ? S.okText : S.label }, t(state.enabled ? 'diagOn' : 'diagOff'))
        : null
      return vaultTool('log', t('diagTitle'), { status },
        h('div', { style: S.hint }, t('diagIntro')),
        state.path.length > 0
          ? h('div', { style: S.metaRow },
            h('span', { style: S.label }, t('diagPath')),
            h('span', { style: S.metaPath, title: state.path }, `${state.path}${size}`))
          : null,
        h('div', { style: S.row },
          h('button', {
            ...(state.enabled ? {} : { 'data-variant': 'primary' }),
            style: state.enabled ? S.button : { ...S.button, ...S.primary },
            disabled: busy || state.status === 'loading',
            onClick: toggle,
          }, state.enabled ? t('diagDisable') : t('diagEnable')),
          h('button', { style: S.button, disabled: busy, onClick: openLogs }, t('diagOpen')),
          h('button', { style: { ...S.button, ...S.danger }, disabled: busy, onClick: clear }, t('diagClear')),
          busy ? h('span', { style: S.hint }, t('diagBusy')) : null,
          cleared && !busy ? h('span', { style: S.okText }, t('diagCleared')) : null),
        state.entries.length > 0
          ? h('pre', { style: S.pre }, state.entries.join('\n\n'))
          : h('div', { style: S.hint }, t('diagEmpty')),
        h('div', { style: S.hint }, t('diagHint')),
        state.error.length > 0 ? h('div', { style: S.error }, state.error) : null)
    }

    function downloadText(name, text) {
      const link = document.createElement('a')
      link.download = name
      link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    }

    function AuditPanel() {
      const t = useT()
      const [view, setView] = useState(null)
      const [busy, setBusy] = useState(false)
      const [alias, setAlias] = useState('')
      const [error, setError] = useState('')
      const [filter, setFilter] = useState({})
      const refresh = async (enabled, offset = 0) => {
        setBusy(true)
        const result = await call('audit', { ...filter, alias: alias.trim(), enabled, offset }, t)
        if (result.ok) setView(result.value)
        setError(result.ok ? '' : result.error)
        setBusy(false)
      }
      return vaultTool('audit', t('auditTitle'), {
        onToggle: (e) => { if (e.currentTarget.open && !busy) refresh() },
      },
        h('div', { style: S.hint }, t('auditHint')),
        h('label', null, h('input', { type: 'checkbox', checked: !!view?.enabled, disabled: busy || !view,
          onChange: (e) => refresh(e.target.checked) }), t('auditEnabled')),
        view?.enabled ? h('div', { style: S.row },
          h('input', { style: { ...S.input, flex: 1 }, value: alias, placeholder: t('auditAlias'), onChange: (e) => setAlias(e.target.value) }),
          ...['query', 'from', 'to'].map(k => h('label', { key: k }, t({ query: 'auditQuery', from: 'auditFrom', to: 'auditTo' }[k]),
            h('input', { style: S.input, type: k === 'query' ? 'search' : 'date', value: filter[k] || '',
              onChange: e => setFilter({ ...filter, [k]: e.target.value }) }))),
          h('select', { style: S.input, value: filter.status || '', onChange: e => setFilter({ ...filter, status: e.target.value }) },
            ['', 'ok', 'failed', 'denied', 'timeout', 'cancelled'].map(k => h('option', { key: k, value: k }, t(k ? 'audit_' + k : 'auditStatus')))),
          h('button', { style: S.button, disabled: busy, onClick: () => refresh() }, t('auditRead')),
          h('button', { style: S.button, disabled: busy || !view.entries.length, onClick: () =>
            downloadText('ssh-audit.jsonl', view.entries.map((e) => JSON.stringify(e)).join('\n') + '\n') }, t('auditDownload'))) : null,
        view?.enabled && h('div', { style: S.row }, t('auditTotal', { page: view.offset / 50 + 1, n: view.total }),
          h('button', { style: S.button, disabled: busy || !view.offset, onClick: () => refresh(undefined, view.offset - 50) }, t('auditBack')),
          h('button', { style: S.button, disabled: busy || view.offset + 50 >= view.total, onClick: () => refresh(undefined, view.offset + 50) }, t('auditMore'))),
        view?.entries.length ? h('pre', { style: S.pre }, view.entries.slice().reverse().map((e) =>
          [e.at, e.tool, e.alias, e.action, e.owner, e.status, e.durationMs + 'ms'].filter(Boolean).join('  ')).join('\n')) : null,
        error || view?.warning ? h('div', { style: S.error }, error || t('auditWarning')) : null)
    }

    /** 设置页主体。 */
    function VaultControls({ state, reload }) {
      const t = useT()
      const configFile = useRef(null)
      const backupFile = useRef(null)
      const [password, setPassword] = useState('')
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [busy, setBusy] = useState(false)
      const [full, setFull] = useState(false)
      const [oldMaster, setOldMaster] = useState('')
      const [nextMaster, setNextMaster] = useState('')
      const [repeat, setRepeat] = useState('')
      const perform = async (action, file) => {
        if (action === 'backup' && full && !window.confirm(t('exportWarning'))) return
        if (action === 'restore' && !window.confirm(t('importPrompt'))) return
        setError('')
        setNotice('')
        setBusy(true)
        try {
          if (file && file.size > 15 * 1024 * 1024) throw new Error('size')
          const payload = file ? { password, confirm: true, backup: JSON.parse(await file.text()) }
            : action === 'changePassword' ? { password: oldMaster, nextPassword: nextMaster }
              : action === 'backup' ? { password, includeSecrets: full, confirm: full }
                : action === 'lock' ? {} : { password }
          const response = await call(action, payload, t)
          if (!response.ok) { setError(response.error); return }
          setPassword('')
          setFull(false)
          setOldMaster('')
          setNextMaster('')
          setRepeat('')
          if (action === 'changePassword') setNotice(t('changedMaster'))
          if (action === 'backup') {
            const link = document.createElement('a')
            link.download = `ssh-vault-${full ? 'full-' : ''}${new Date().toISOString().slice(0, 10)}.json`
            link.href = URL.createObjectURL(new Blob([JSON.stringify(response.value)], { type: 'application/json' }))
            link.click()
            setTimeout(() => URL.revokeObjectURL(link.href), 30000)
          } else {
            if (action === 'restore') setNotice(t('restored', response.value))
            await reload()
          }
        } catch { setError(t('invalidBackup')) } finally { setBusy(false) }
      }
      const importHosts = async (file) => {
        setBusy(true)
        setError('')
        setNotice('')
        try {
          if (file.size > 262144) throw new Error('256 KiB')
          const text = await file.text()
          const preview = await call('importConfig', { text }, t)
          if (!preview.ok) { setError(preview.error); return }
          const { aliases, ignored, skipped } = preview.value
          const details = `${t('skipped')} · ${[...skipped, ...ignored].join(', ') || '—'}`
          if (!aliases.length) { setError(details); return }
          if (!window.confirm([t('configPrompt'), aliases.join(', '), details].join('\n\n'))) return
          const result = await call('importConfig', { text, confirm: true }, t)
          if (!result.ok) setError(result.error)
          else { setNotice(t('restored', result.value)); await reload() }
        } catch { setError(t('invalidBackup')) } finally { setBusy(false) }
      }
      const input = h('input', {
        style: { ...S.input, flex: 1 }, type: 'password', autoComplete: 'new-password',
        value: password, placeholder: t(state.locked ? 'master' : 'backupPassword'),
        onChange: (e) => setPassword(e.target.value),
      })
      const failure = error ? h('div', { style: S.error }, error) : null
      if (state.locked) return h('div', { style: S.card },
        h('p', { style: S.hint }, t('lockHint')),
        h('div', { style: S.row }, input,
          h('button', { style: S.button, disabled: busy || !password, onClick: () => perform('unlock') }, t('unlock'))), failure)
      return h('div', null,
        h('div', { className: 'sv-config', style: S.sectionHead },
          h('span', { className: 'sv-bar' }, icon('ssh'), t('sshConfig')),
          h('div', { style: S.row },
            h('input', { type: 'file', ref: configFile, hidden: true, disabled: busy,
              onChange: (e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) importHosts(file) } }),
            h('button', { style: S.button, disabled: busy, title: t('importConfig'), 'aria-label': t('importConfig'),
              onClick: () => configFile.current?.click() }, t('importShort')),
            h('button', { style: S.button, disabled: busy || !state.hosts.length, title: t('exportConfig'),
              'aria-label': t('exportConfig'), onClick: async () => {
                if (!window.confirm(t('exportConfigPrompt'))) return
                const result = await call('exportConfig', { confirm: true }, t)
                if (result.ok) downloadText('ssh_config', result.value)
                else setError(result.error)
              } }, t('exportShort')),
            state.keyMode === 'passphrase' ? h('button', { style: S.button, disabled: busy, onClick: () => perform('lock') }, t('lock')) : null)),
        state.keyMode === 'passphrase' ? vaultTool('key', t('changePassword'), {},
          h('input', { style: S.input, type: 'password', autoComplete: 'current-password', placeholder: t('master'), value: oldMaster, onChange: (e) => setOldMaster(e.target.value) }),
          h('input', { style: S.input, type: 'password', autoComplete: 'new-password', placeholder: t('newMaster'), value: nextMaster, onChange: (e) => setNextMaster(e.target.value) }),
          h('input', { style: S.input, type: 'password', autoComplete: 'new-password', placeholder: t('repeatMaster'), value: repeat, onChange: (e) => setRepeat(e.target.value) }),
          h('button', { style: S.button, disabled: busy || !oldMaster || nextMaster.length < 12 || repeat !== nextMaster || oldMaster === nextMaster,
            onClick: () => perform('changePassword') }, t('changePassword'))) : null,
        vaultTool('backup', t('backupTitle'), {},
          h('div', { style: S.hint }, t('backupHint')),
          h('label', null, h('input', { type: 'checkbox', checked: full, disabled: busy,
            onChange: (e) => setFull(e.target.checked) }), t('fullBackup')),
          h('div', { style: S.row }, input,
            h('div', { style: S.row },
              h('button', { style: S.button, disabled: busy || password.length < 12, onClick: () => perform('backup'),
                title: t('exportBackup'), 'aria-label': t('exportBackup') }, t('downloadShort')),
              h('input', { ref: backupFile, type: 'file', hidden: true, accept: '.json', disabled: busy || !password,
                onChange: (e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) perform('restore', file) } }),
              h('button', { style: S.button, disabled: busy || !password, title: t('importBackup'),
                'aria-label': t('importBackup'), onClick: () => backupFile.current?.click() }, t('restoreShort'))))),
        notice ? h('span', { style: S.okText }, notice) : null, failure)
    }

    // 只在展开时读取本地记录。远端操作要求明确点击，不能触发外层连接表单的提交。
    function IdentityPanel({ alias, syncIdentity, onBusy, useKey }) {
      const t = useT()
      const [keys, setKeys] = useState(null)
      const [busy, setBusy] = useState(true)
      const [message, setMessage] = useState('')
      const [type, setType] = useState('ed25519')
      const [passphrase, setPassphrase] = useState('')
      const [managed, setManaged] = useState([])
      const [selected, setSelected] = useState('')
      const [old, setOld] = useState('')
      const [outcome, setOutcome] = useState('')
      const pending = managed.find((entry) => entry.pendingOldFingerprint)
      const pair = pending || managed.find((entry) => entry.fingerprint === selected)
      const oldFingerprint = pending?.pendingOldFingerprint || old
      const select = (fingerprint) => {
        setSelected(fingerprint)
        setOld('')
        setPassphrase('')
        setOutcome('')
        setMessage('')
      }

      useEffect(() => {
        let active = true
        Promise.all([call('identity', { action: 'known', alias }, t), call('manageKey', { action: 'list', alias }, t)])
          .then(([known, list]) => {
            if (!active) return
            if (known.ok) setKeys(known.value)
            if (list.ok) setManaged(list.value)
            setMessage(known.error || list.error || '')
            setBusy(false)
          })
        return () => { active = false }
      }, [alias])

      const request = async (action, fingerprint) => {
        const rotate = action === 'rotate'
        const refresh = rotate || action === 'dismiss'
        const prompt = rotate && pending ? 'cleanupPrompt' : action + 'Prompt'
        if (fingerprint && !window.confirm([t(prompt), alias, fingerprint, ...(refresh ? [t('previousKey'), oldFingerprint] : [])].join('\n'))) return
        setBusy(true)
        onBusy(true)
        setMessage('')
        setOutcome('')
        try {
          const login = ['generate', 'deploy', 'rotate', 'revoke', 'dismiss'].includes(action)
          const result = await call(login ? 'manageKey' : 'identity', {
            action, alias, fingerprint, confirm: !!fingerprint, ...(refresh ? { oldFingerprint } : {}),
            ...(login && !['revoke', 'dismiss'].includes(action) ? { type, passphrase } : {}),
          }, t)
          if (refresh) {
            const list = await call('manageKey', { action: 'list', alias }, t)
            if (list.ok) setManaged(list.value)
            else setMessage(list.error)
            await syncIdentity()
          }
          if (!result.ok) { setMessage(result.error); return }
          if (!login) { setKeys(result.value); return }
          if (action === 'generate') {
            setManaged((items) => [...items, result.value])
            setSelected(result.value.fingerprint)
            return
          }
          if (action !== 'deploy') setPassphrase('')
          setOld('')
          setOutcome({ deploy: 'verified', rotate: 'rotated', revoke: 'revoked', dismiss: 'dismissed' }[action])
        } finally {
          setBusy(false)
          onBusy(false)
        }
      }

      const button = (text, onClick, disabled = false, style = S.button) =>
        h('button', { type: 'button', style, disabled, onClick }, t(text))
      const row = (entry, action) => h('div', { className: 'sv-bar sv-fingerprint', key: action + entry.fingerprint },
        h('code', { className: 'sv-grow' }, entry.type + ' ' + entry.fingerprint),
        entry.trusted ? h('span', { style: S.okText }, t('trusted'))
          : button(action, () => request(action, entry.fingerprint), false, S.miniButton))
      const option = (entry) => h('option', { key: entry.fingerprint, value: entry.fingerprint }, entry.fingerprint)
      return h('fieldset', { disabled: busy, className: 'sv-identity', 'aria-label': t('identity') },
        h('div', { style: S.label }, t('identityHint')),
        h('div', { className: 'sv-bar' }, h('strong', { className: 'sv-grow' }, t('stored')),
          button('scan', () => request('scan'))),
        keys?.known.length === 0 && h('span', { style: S.label }, t('unknownKey')),
        keys?.known.map((entry) => row(entry, 'forget')),
        !!keys?.scanned.length && h('span', { style: S.label }, t('verifyHint')),
        keys?.scanned.map((entry) => row(entry, 'trust')),
        h('div', { className: 'sv-key-head' }, h('strong', null, t('loginKeys'))),
        pending ? h('span', { style: S.badText }, t('pendingKey'))
          : !!managed.length && h('select', { style: S.input, 'aria-label': t('chooseKey'), value: selected,
            onChange: (e) => select(e.target.value) },
            h('option', { value: '' }, t('keyPair')), ...managed.map(option)),
        pair ? h('pre', { style: S.pre }, [pair.privateKeyPath, pair.fingerprint, pair.publicKey].join('\n'))
          : h('span', { style: S.label }, t('keyHint')),
        h('div', { style: S.row },
          !pair && h('select', { style: S.button, 'aria-label': t('keyType'), value: type, onChange: (e) => setType(e.target.value) },
            h('option', { value: 'ed25519' }, 'Ed25519'), h('option', { value: 'rsa' }, 'RSA 3072')),
          h('input', { style: { ...S.input, flex: '1 1 120px', minWidth: 0 }, type: 'password', autoComplete: 'new-password',
            placeholder: t('keySecret'), 'aria-label': t('keySecret'), value: passphrase,
            onKeyDown: (e) => { if (e.key === 'Enter') e.preventDefault() },
            onChange: (e) => { setPassphrase(e.target.value); setOutcome('') } }),
          !pair && button('generate', () => request('generate'), !passphrase),
          pair && !pending && button('deploy', () => request('deploy', pair.fingerprint), !passphrase),
          pair && !pending && button('revoke', () => request('revoke', pair.fingerprint), false, { ...S.button, ...S.danger })),
        pending ? h('div', { style: S.row },
          h('code', { style: { overflowWrap: 'anywhere' } }, t('previousKey') + ' ' + oldFingerprint),
          button('retryRotation', () => request('rotate', pair.fingerprint), !passphrase),
          button('dismiss', () => request('dismiss', pair.fingerprint)))
        : pair && managed.length > 1 && h('div', { style: S.row },
          h('select', { style: { ...S.input, flex: '1 1 150px' }, value: old, 'aria-label': t('previousKey'), onChange: (e) => setOld(e.target.value) },
            h('option', { value: '' }, t('previousKey')),
            ...managed.filter((entry) => entry !== pair).map(option)),
          button('rotate', () => request('rotate', pair.fingerprint), !passphrase || !old)),
        outcome && h('div', { style: S.row, role: 'status' },
          h('span', { style: S.okText }, t(outcome)),
          outcome === 'verified' && button('useKey', () => useKey(pair.privateKeyPath, passphrase))),
        busy && h('span', { style: S.label, role: 'status' }, t('running')),
        message && h('div', { style: S.error, role: 'alert' }, message))
    }

    // The sidebar page, settings dialog and workspace picker share the same browser.
    const FILE_PANEL = 'ssh-vault.files'
    const fmStyles = `
      .svf { --line:var(--dsw-alias-border-l4,rgba(125,130,145,.22)); --dim:var(--dsw-alias-label-secondary,#787f8d);
        --ink:var(--dsw-alias-label-primary,light-dark(#20232a,#e8ebf1)); --paper:var(--dsw-alias-bg-layer-1,light-dark(#fff,#22252b));
        --soft:color-mix(in srgb,var(--ink) 4%,transparent); --blue:var(--dsw-alias-brand-primary,light-dark(#315ed4,#93adff));
        --wash:color-mix(in srgb,var(--blue) 10%,transparent); --red:var(--dsw-alias-state-error-primary,#d34f48);
        display:flex; flex-direction:column; gap:14px; height:100%; min-height:0; width:100%; min-width:0;
        font-size:13px; line-height:1.5; color:var(--ink); padding:22px clamp(12px,2.5vw,38px);
        container:files / inline-size; overflow:auto; box-sizing:border-box; }
      .svf *, .svf *::before,.svf *::after { box-sizing:border-box }
      .svf button,.svf input,.svf select { color:inherit; background:transparent; font:inherit; border:1px solid var(--line);
        min-width:0; border-radius:8px; min-height:31px; padding:4px 9px; margin:0 }
      .svf option { color:var(--ink); background:var(--paper) }
      .svf button { display:inline-flex; gap:5px; align-items:center; justify-content:center; cursor:pointer; flex:none; white-space:nowrap }
      .svf button:hover:not(:disabled) { background:var(--soft) }
      .svf :disabled { opacity:.4; cursor:default }
      .svf :focus-visible { outline:2px solid var(--blue); outline-offset:-2px }
      .svf .sf-icon { padding:4px; width:28px; border-color:transparent; min-height:28px }
      .svf .sf-em { background:var(--ink); border-color:var(--ink); color:var(--paper); font-weight:550 }
      .svf .sf-em:hover:not(:disabled) { background:color-mix(in srgb,var(--ink) 88%,var(--paper)) }
      .svf .sf-bar { display:flex; align-items:center; gap:8px; min-width:0 }
      .svf .sf-header { flex-wrap:wrap; gap:12px }
      .svf .sf-title { display:flex; gap:10px; align-items:center; font-size:21px; font-weight:620; letter-spacing:-.4px; margin-right:12px }
      .svf .sf-title svg { color:var(--blue) }
      .svf .sf-header select { max-width:300px; min-width:130px; flex:1; height:35px }
      .svf .sf-mute,.svf small { color:var(--dim); font-size:12px }
      .svf .sf-led { width:7px; height:7px; border-radius:50%; background:var(--dim) }
      .svf .sf-grow { flex:1; min-width:0 }
      .svf .sf-clip { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0 }
      .svf .sf-card { border:1px solid var(--line); background:var(--paper); border-radius:14px; overflow:hidden; display:flex; flex-direction:column; min-height:0 }
      .svf .sf-panes { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); flex:1 0 320px }
      .svf .sf-pane { display:flex; flex-direction:column; min-width:0; min-height:0; overflow:hidden }
      .svf .sf-pane+.sf-pane { border-left:1px solid var(--line) }
      .svf .sf-panehead { padding:13px 14px 10px; flex-wrap:wrap; gap:6px }
      .svf .sf-panehead strong { display:inline-flex; align-items:center; gap:8px; font-size:14px; margin-right:auto }
      .svf .sf-path { gap:3px; padding:0 10px 11px }
      .svf .sf-path input { width:100%; background:var(--soft); font-size:12px; min-height:30px }
      .svf .sf-path form { flex:1; min-width:0 }
      .svf .sf-tools { border-top:1px solid var(--line); gap:2px; padding:5px 10px; min-height:42px; flex-wrap:wrap }
      .svf .sf-filter { gap:4px; color:var(--dim); padding-left:5px; min-width:78px; max-width:180px }
      .svf .sf-filter input { border:0; padding:2px; min-height:26px; width:100%; color:var(--ink); font-size:12px }
      .svf .sf-browser { display:flex; flex:1; min-height:0 }
      .svf .sf-table { flex:1; display:flex; flex-direction:column; min-width:0; min-height:0 }
      .svf .sf-tree { min-width:104px; width:26%; overflow:auto; border-top:1px solid var(--line); border-right:1px solid var(--line); padding:5px; scrollbar-width:thin }
      .svf .sf-tree button { width:100%; font-size:12px; padding:4px 6px; border:none; justify-content:start; min-height:28px }
      .svf .sf-tree button[aria-current] { background:var(--wash); color:var(--blue) }
      .svf .sf-tree svg { color:#d79731; fill:#f9c45f }
      .svf .sf-pane { container:filepane / inline-size }
      @container filepane (width < 610px) { .svf .sf-browser:has(.sf-tree) .sf-row { grid-template-columns:20px minmax(0,1fr) 60px }
        .svf .sf-browser:has(.sf-tree) .sf-row>*:nth-child(4) { display:none } }
      @container filepane (width < 430px) { .svf .sf-browser:has(.sf-tree) .sf-row { grid-template-columns:20px minmax(0,1fr) }
        .svf .sf-browser:has(.sf-tree) .sf-row>*:nth-child(n+3) { display:none } }
      .svf .sf-scroll { overflow:auto; min-height:100px; height:0; flex:1; overscroll-behavior:contain; scrollbar-width:thin }
      .svf .sf-row { display:grid; grid-template-columns:22px minmax(90px,1fr) 76px 105px; gap:5px; align-items:center;
        padding:0 12px; min-height:34px; min-width:0; font-variant-numeric:tabular-nums }
      .svf .sf-head { background:var(--soft); color:var(--dim); font-size:12px; min-height:31px; border-block:1px solid var(--line) }
      .svf .sf-head button { border:none; padding:0; min-height:25px; justify-content:start }
      .svf .sf-head button:nth-child(3) { justify-content:end }
      .svf .sf-head button:last-child { justify-content:end }
      .svf .sf-entry { cursor:pointer; user-select:none }
      .svf .sf-entry:hover { background:var(--soft) }
      .svf .sf-entry[aria-selected=true] { background:var(--wash) }
      .svf .sf-entry[aria-disabled=true] { opacity:.58; cursor:default }
      .svf .sf-row small { text-align:right; font-variant-numeric:tabular-nums }
      .svf .sf-row input[type=checkbox] { width:14px; height:14px; min-height:0; padding:0; cursor:pointer; accent-color:var(--blue) }
      .svf .sf-row .sf-folder { color:#d79731; fill:#f9c45f }
      .svf .sf-row .sf-folder svg { fill:inherit }
      .svf .sf-empty { height:100%; min-height:100px; padding:18px; text-align:center; color:var(--dim); display:flex;
        flex-direction:column; justify-content:center; align-items:center; gap:12px }
      .svf .sf-empty svg { opacity:.7 }
      .svf .sf-footer { border-top:1px solid var(--line); min-height:35px; padding:5px 14px }
      .svf .sf-error { color:var(--red); font-size:12px; overflow-wrap:anywhere }
      .svf .sf-edit { flex-wrap:wrap; padding:7px 12px; background:var(--soft); overflow-wrap:anywhere }
      .svf .sf-work { display:grid; grid-template-columns:clamp(235px,27%,335px) minmax(0,1fr); flex:1 0 345px }
      .svf .sf-work-nav { display:flex; flex-direction:column; gap:8px; min-height:0; border-right:1px solid var(--line); padding:10px; min-width:0 }
      .svf .sf-work-nav input { width:100% }
      .svf .sf-work-nav .sf-scroll { min-height:60px }
      .svf .sf-work-nav .sf-work-row { width:100%; border:none; padding-block:3px; text-align:left; justify-content:flex-start; gap:5px }
      .svf .sf-work-row[aria-current=true] { color:var(--blue); background:var(--wash) }
      .svf .sf-work-row .sf-folder { color:#d79731; display:flex }
      .svf .sf-work-row .sf-folder svg { fill:#f9c45f }
      .svf .sf-work-page { overflow:hidden; min-width:0; min-height:0 }
      .svf .sf-work-page .sf-editor { padding:14px; gap:10px }
      .svf .sf-work-page .sf-code { flex-basis:145px }
      .svf .sf-work-nav .sf-work-actions { flex-wrap:wrap; gap:4px }
      @container files (width < 720px) {
        .svf .sf-work { grid-template-columns:minmax(0,1fr); grid-template-rows:235px minmax(390px,1fr); flex-basis:640px }
        .svf .sf-work-nav { border-right:none; border-bottom:1px solid var(--line) }
      }
      .svf .sf-editor { gap:12px; padding:18px; overflow:auto }
      .svf .sf-editor .sf-bar { flex-wrap:wrap }
      .svf .sf-editor .sf-doc { background:var(--soft); border-radius:10px; padding:10px 12px; border:1px solid var(--line) }
      .svf .sf-code { flex:1 0 180px; min-height:0; overflow:auto; width:100%; margin:0; resize:none; padding:12px;
        border-radius:10px; background:var(--paper); color:var(--ink); border:1px solid var(--line);
        font:13px/1.65 ui-monospace,Consolas,monospace; tab-size:4; white-space:pre; font-variant-ligatures:none }
      .svf .sf-code.sf-diff { padding:8px 0 }
      .svf .sf-diff>div { min-width:100%; width:max-content }
      .svf .sf-diff-line { display:grid; grid-template-columns:5ch 5ch 3ch 1fr; gap:6px; padding:0 10px }
      .svf .sf-diff-line span { text-align:right; user-select:none; color:var(--dim) }
      .svf .sf-diff-line b { text-align:center; user-select:none }
      .svf .sf-diff-line i { color:var(--dim); margin-inline:2ch; font-size:11px }
      .svf .sf-add { background:color-mix(in srgb,#26b576 14%,transparent) }
      .svf .sf-add b { color:var(--dsw-alias-state-success-primary,#29966a) }
      .svf .sf-del { background:color-mix(in srgb,var(--red) 13%,transparent) }
      .svf .sf-del b { color:var(--red) }
      .svf .sf-gap { background:var(--soft); color:var(--dim); padding:3px 12ch; font-size:12px }
      .svf .sf-warn { background:color-mix(in srgb,#df9b2d 12%,transparent); padding:9px 12px; border-radius:8px }
      .svf .sf-bar button[aria-pressed=true] { background:var(--wash); color:var(--blue); border-color:transparent }
      .svf .sf-editor .sf-error { font-size:13px }
      dialog.svf-editor { max-width:1050px; max-height:820px }
      .svf .sf-queue { flex:0 0 clamp(148px,24%,240px) }
      .svf:has(> .sf-expanded) > .sf-panes { display:none }
      .svf .sf-expanded { flex:1 0 340px }
      .svf .sf-task-head { padding:8px 14px; flex-wrap:wrap }
      .svf .sf-task-head input { min-width:min(210px,100%) }
      .svf .sf-task-name { border:none; justify-content:start; padding:0; min-height:27px; text-align:left }
      .svf .sf-task-name svg { color:var(--blue) }
      .svf .sf-task-info { padding:8px 16px; background:var(--soft); font-size:12px; overflow-wrap:anywhere; user-select:text }
      .svf .sf-task+.sf-task { border-top:1px solid var(--line) }
      .svf .sf-job { display:grid; grid-template-columns:minmax(112px,1.5fr) minmax(85px,1fr) minmax(100px,1fr) 76px minmax(84px,1fr) 92px 30px;
        align-items:center; gap:12px; padding:3px 16px; min-height:32px; font-size:12px }
      .svf .sf-job progress { width:100%; height:7px; accent-color:var(--blue) }
      .svf .sf-job .sf-ok { color:var(--dsw-alias-state-success-primary,#29966a) }
      .svf .sf-idle { display:flex; justify-content:center; align-items:center; min-height:60px }
      .svf .sf-hint { font-size:12px; color:var(--dim); line-height:1.6 }
      .svf .sf-pick { display:flex; flex:1 0 290px }
      .svf .sf-pick .sf-pane { flex:1 }
      .svf .sf-pick .sf-tools { border-top:0 }
      .svf .sf-tail { justify-content:flex-end; flex-wrap:wrap }
      dialog.svf-dialog { width:min(1180px,95vw); height:min(800px,91vh); background:var(--dsw-alias-bg-layer-1,light-dark(white,#22252b));
        color:inherit; padding:0; margin:auto; border:0; border-radius:18px; box-shadow:0 18px 80px #0003; overflow:hidden }
      dialog.svf-dialog::backdrop { background:rgba(15,17,21,.36) }
      dialog.svf-small { width:min(630px,94vw); height:min(650px,90vh) }
      @container files (width < 830px) {
        .svf .sf-row { grid-template-columns:20px minmax(0,1fr) 68px }
        .svf .sf-row>*:last-child,.svf .sf-job>*:nth-child(5),.svf .sf-job>*:nth-child(6) { display:none }
        .svf .sf-job { grid-template-columns:minmax(96px,1fr) 90px minmax(64px,1fr) 70px 25px; gap:6px; padding-inline:10px }
        .svf .sf-panehead { padding:9px 8px }
        .svf .sf-path { padding-inline:6px; gap:0 }
      }
      @container files (width < 630px) {
        .svf .sf-panes { grid-template-columns:minmax(0,1fr); grid-template-rows:repeat(2,minmax(260px,1fr)); flex-basis:580px }
        .svf .sf-pane+.sf-pane { border-left:0; border-top:1px solid var(--line) }
        .svf .sf-job { grid-template-columns:minmax(0,1fr) 75px 60px 25px }
        .svf .sf-job>*:nth-child(4) { display:none }
        .svf .sf-title { font-size:17px; margin-right:0 }
      }
    `

    const fmButton = (t, label, symbol, click, disabled = false, type = 'icon') => h('button', {
      type: 'button', title: t(label), 'aria-label': t(label), className: 'sf-' + type,
      onClick: click, disabled,
    }, symbol && icon(symbol), type !== 'icon' && t(label))

    const sizeText = bytes => {
      let value = bytes, index = 0
      while (value >= 1024 && index < 4) { value /= 1024; index++ }
      return value.toFixed(index && value < 100 ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][index]
    }
    const joinRemote = (path, name) => path.replace(/\/$/, '') + '/' + name
    const fileKey = row => row.source + ':' + row.alias
    const optionFor = row => ({ alias: row.alias, source: row.source })
    const fileMeta = row => ({ name: row.name, stamp: row.stamp })
    const fileFailure = (error, t) => {
      const message = String(error?.message ?? error)
      if (/Checkpoint content mismatch/i.test(message)) return t('fmMismatch')
      if (/Not enough disk space/i.test(message)) return t('fmNoSpace')
      if (/Invalid|unsupported file name|unsupported SFTP/i.test(message)) return t('fmUnsafe')
      if (/entry changed|Directory changed|Connection changed/.test(message)) return t('fmChanged')
      if (/exists|Source missing/.test(message)) return t('fmExists')
      if (/256 MiB/.test(message)) return t('fmTooBig')
      if (/Remote operation failed/.test(message)) return t('fmConnectFailed')
      return message
    }

    // Keep the final LF in comparisons. Trim common edges, then cap both
    // memory and work for very different documents by replacing the middle.
    function textDiff(before, after) {
      const lines = text => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
      const a = lines(before), b = lines(after), rows = []
      let i = 0, j = 0, n = a.length, m = b.length, added = 0, removed = 0
      const same = count => {
        for (let k = 0; k < count; k++) {
          if (k === 3 && count > 8) {
            const gap = count - 6
            rows.push({ gap })
            i += gap
            j += gap
            k += gap - 1
          } else rows.push({ text: a[i], left: ++i, right: ++j })
        }
      }
      let prefix = 0
      while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++
      same(prefix)
      while (n > i && m > j && a[n - 1] === b[m - 1]) { n--; m-- }
      const width = m - j + 1, cells = width * (n - i + 1)
      const grid = cells <= 2000000 ? new Uint16Array(cells) : null
      const index = (x, y) => (x - prefix) * width + y - prefix
      if (grid) for (let x = n - 1; x >= i; x--) {
        for (let y = m - 1; y >= j; y--) {
          const p = index(x, y)
          grid[p] = a[x] === b[y] ? grid[p + width + 1] + 1 : Math.max(grid[p + 1], grid[p + width])
        }
      }
      while (i < n || j < m) {
        const p = index(i, j)
        if (i < n && j < m && a[i] === b[j]) {
          let count = 1
          while (i + count < n && j + count < m && a[i + count] === b[j + count]) count++
          same(count)
        } else if (i < n && (j === m || !grid || grid[p + width] >= grid[p + 1])) {
          rows.push({ text: a[i], left: ++i, sign: '-' })
          removed++
        } else {
          rows.push({ text: b[j], right: ++j, sign: '+' })
          added++
        }
      }
      same(a.length - i)
      return { rows, added, removed }
    }

    function DiffPreview({ before, after }) {
      const t = useT()
      const { rows, added, removed } = React.useMemo(() => textDiff(before, after), [before, after])
      return h('div', { className: 'sf-code sf-diff', tabIndex: 0, 'aria-label': t('editPreview') },
        !added && !removed ? h('div', { className: 'sf-empty' }, t('editUnchanged')) :
          h('div', null, h('div', { className: 'sf-gap' }, '+ ' + added + '   − ' + removed),
            rows.map(({ text, left, right, sign, gap }, key) => gap
              ? h('div', { key, className: 'sf-gap' }, t('editGap', { count: gap }))
              : h('div', { key, className: 'sf-diff-line' + (sign === '+' ? ' sf-add' : sign ? ' sf-del' : '') },
                h('span', null, left), h('span', null, right), h('b', null, sign),
                h('div', null, text.replace(/\n$/, ''), !text.endsWith('\n') && h('i', null, t('editNoNewline')))))))
    }

    function TerminalSurface({ alias, manual, report, api }) {
      const t = useT(), mount = useRef(null)
      useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        let terminal, token, observer, stopped = false, ended = false
        const disconnect = () => {
          controller.abort()
          observer?.disconnect()
          if (token) {
            void call('pty', { action: 'close', token }, t)
            token = null
          }
        }
        const fail = () => {
          if (stopped || ended) return
          ended = true
          terminal?.clear()
          terminal?.reset()
          disconnect()
          report('ptyFailed')
        }
        const url = name => new URL('ssh-vault/' + name, document.baseURI).href
        const start = async () => {
          const root = mount.current.shadowRoot || mount.current.attachShadow({ mode: 'open' })
          const style = document.createElement('link'), node = document.createElement('div')
          style.rel = 'stylesheet'
          style.href = url('xterm.css')
          node.style.cssText = 'height:100%;width:100%;overflow:hidden'
          const ready = new Promise((resolve, reject) => { style.onload = resolve; style.onerror = reject })
          root.replaceChildren(style, node)
          const [{ Terminal }, { FitAddon }] = await Promise.all([import(url('xterm.mjs')), import(url('addon-fit.mjs')), ready])
          if (stopped) return
          terminal = new Terminal({
            cursorBlink: true, scrollback: 4000, fontFamily: 'Consolas, "Cascadia Mono", monospace', fontSize: 14,
            lineHeight: 1.16, theme: { background: '#131722', foreground: '#e1e7f0', cursor: '#a2bdfb', selectionBackground: '#364977' },
          })
          const fit = new FitAddon()
          terminal.loadAddon(fit)
          terminal.open(node)
          terminal.parser.registerOscHandler(52, () => true)
          const measure = () => {
            const size = fit.proposeDimensions()
            if (size) terminal.resize(Math.min(500, Math.max(2, size.cols)), Math.min(250, Math.max(1, size.rows)))
          }
          measure()
          const opened = await call('pty', { action: 'open', alias, interactiveAuth: manual, confirm: true,
            cols: terminal.cols, rows: terminal.rows }, t, signal)
          if (!opened.ok) return fail()
          token = opened.value.token
          if (stopped) return disconnect()
          report('ptyConnected')
          let sequence = 0, chain = Promise.resolve(), pending = 0
          const send = data => {
            if (stopped || ended || !token) return
            if (++pending > 128) { fail(); return }
            chain = chain.then(async () => {
              if (signal.aborted || ended) return
              const result = await call('pty', { ...data, token, sequence: ++sequence }, t, signal)
              pending--
              if (!result.ok || result.value.sequence !== sequence) fail()
            }).catch(fail)
          }
          const write = data => {
            if (data.length > 1024 * 1024) return
            if (data.length > 1 && /[\r\n]/.test(data) && !window.confirm(t('ptyPaste'))) return
            for (let index = 0; index < data.length;) {
              let end = Math.min(index + 16384, data.length)
              if (end < data.length && /[\ud800-\udbff]/.test(data[end - 1])) end--
              send({ action: 'input', data: data.slice(index, end) })
              index = end
            }
          }
          api.current = { clear: () => { terminal.clear(); terminal.focus() }, write }
          terminal.onData(write)
          terminal.onResize(({ cols, rows }) => send({ action: 'resize', cols, rows }))
          observer = new ResizeObserver(measure)
          observer.observe(mount.current)
          terminal.focus()
          let cursor = 0
          while (!signal.aborted) {
            const response = await call('pty', { action: 'poll', token, cursor }, t, signal)
            if (!response.ok || signal.aborted) { fail(); return }
            const frame = response.value
            if (frame.data) await new Promise(resolve => terminal.write(frame.data, resolve))
            cursor = frame.cursor
            if (frame.ended) {
              ended = true
              disconnect()
              report('ptyClosed', frame.exitCode)
              return
            }
          }
        }
        void start().catch(fail)
        return () => {
          stopped = true
          api.current = null
          disconnect()
          terminal?.dispose()
        }
      }, [])
      return h('div', { ref: mount, role: 'region', 'aria-label': t('ptyTitle'),
        style: { flex: 1, minHeight: 0, minWidth: 0, padding: '12px', borderRadius: '10px', background: '#131722' } })
    }

    function TerminalDialog({ alias, close }) {
      const t = useT(), ref = useRef(null), api = useRef(null)
      const [manual, setManual] = useState(false), [attempt, restart] = useState(0)
      const [state, setState] = useState({ key: 'ptyReady' })
      const active = ['ptyConnected', 'ptyConnecting'].includes(state.key)
      const exit = () => { if (!active || window.confirm(t('ptyCloseAsk'))) close() }
      const report = (key, code) => setState({ key, code })
      useEffect(() => {
        const dialog = ref.current
        dialog.showModal()
        return () => dialog.close()
      }, [])
      return h('dialog', { ref, className: 'svf-dialog', 'aria-label': t('ptyTitle'),
        onCancel: e => { e.stopPropagation(); e.preventDefault(); if (!active) close() },
        onKeyDown: e => e.stopPropagation() },
      h('style', null, fmStyles),
      h('div', { className: 'svf' },
        h('div', { className: 'sf-bar sf-header' }, icon('ssh', 22), h('strong', { className: 'sf-grow sf-clip' }, alias),
          active && fmButton(t, 'ptyClear', null, () => api.current?.clear(), !api.current, 'plain'),
          fmButton(t, active ? 'ptyDisconnected' : 'fmClose', 'close', exit, false, 'plain')),
        h('div', { role: state.key === 'ptyFailed' ? 'alert' : 'status', className: state.key === 'ptyFailed' ? 'sf-error' : 'sf-hint' },
          t(state.key), state.code !== undefined && ' · ' + t('tcExit', { code: state.code })),
        attempt > 0 && h(TerminalSurface, { key: attempt, alias, manual, api, report }),
        active ? h('div', { className: 'sf-bar sf-header' },
          ...[['Ctrl+C', '\x03'], ['Tab', '\t'], ['Esc', '\x1b'], ['↑', '\x1b[A'], ['↓', '\x1b[B']].map(([label, data]) =>
            h('button', { type: 'button', key: label, onMouseDown: e => e.preventDefault(), onClick: () => api.current?.write(data) }, label)),
          h('small', { className: 'sf-grow' }, t('ptyKeyboard')))
          : h('div', { className: 'sf-bar sf-header' },
            h('label', { className: 'sf-bar' }, h('input', { type: 'checkbox', checked: manual,
              onChange: e => setManual(e.target.checked) }), t('interactiveAuth')),
            h('span', { className: 'sf-grow' }),
            fmButton(t, attempt ? 'ptyReconnect' : 'ptyStart', 'ssh', () => {
              report('ptyConnecting')
              restart(n => n + 1)
            }, false, 'em'))))
    }

    function RemoteEditor({ request, close, refresh, warning, guard }) {
      const t = useT()
      const dialog = useRef(null), controller = useRef(null)
      const [base, setBase] = useState(null), [draft, setDraft] = useState('')
      const [latest, setLatest] = useState(null), [view, setView] = useState('draft')
      const [saving, setSaving] = useState(false), [error, setError] = useState(''), [note, setNote] = useState('')
      const dirty = !!base && (base.creating || draft !== base.text)
      const route = request.id ? 'workspaceFiles' : 'files'
      const path = request.alias + ' · ' + joinRemote(request.path, request.name)
      const encoded = () => (base.bom ? '\ufeff' : '') + (base.eol === 'CRLF' ? draft.replaceAll('\n', '\r\n') : draft)
      const count = draft.split('\n').length
      const size = base ? new TextEncoder().encode(encoded()).length : 0
      const oversized = count > 8000 || size > 192 * 1024
      const update = row => {
        setBase(row)
        setDraft(row.text)
        setLatest(null)
        setView('draft')
        setNote('')
        setError('')
      }
      const failure = result => {
        if (result.code === 'editConflict' && result.details) {
          setLatest(result.details)
          setView('latest')
        } else setError(/^edit[A-Z]/.test(result.code) ? t(result.code) : fileFailure(result.error, t))
      }
      const canLeave = () => !saving && (!dirty || window.confirm(t('editDiscard')))
      if (guard) guard.current = canLeave
      const exit = () => { if (canLeave()) close() }
      useEffect(() => {
        const ref = dialog.current
        if (!guard) ref.showModal()
        const abort = controller.current = new AbortController()
        if (request.operation === 'createText') update({ creating: true, text: '', bom: false, eol: 'LF' })
        else void call(route, request, t, abort.signal).then(result => {
          if (!abort.signal.aborted) result.ok ? update(result.value) : failure(result)
        })
        return () => { abort.abort(); if (!guard) ref.close() }
      }, [])
      useEffect(() => {
        if (!dirty) return
        const warn = e => { e.preventDefault(); e.returnValue = '' }
        window.addEventListener('beforeunload', warn)
        return () => window.removeEventListener('beforeunload', warn)
      }, [dirty])
      const save = async () => {
        if (saving || latest || !dirty || oversized || view !== 'diff') return
        setSaving(true)
        setError('')
        setNote('')
        const result = await call(route, { ...request, operation: base.creating ? 'createText' : 'saveText', stamp: base.stamp,
          revision: base.revision, text: draft, confirm: true }, t, controller.current.signal)
        if (controller.current.signal.aborted) return
        setSaving(false)
        if (!result.ok) { failure(result); return }
        update(result.value)
        setNote('editSaved')
        refresh(result.value)
      }
      const download = () => {
        const url = URL.createObjectURL(new Blob([encoded()], { type: 'application/octet-stream' }))
        const link = document.createElement('a')
        link.href = url
        link.download = request.name
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 30000)
      }
      const tab = (key, label) => h('button', {
        type: 'button', 'aria-pressed': view === key, onClick: () => setView(key), disabled: saving,
      }, t(label))
      return h(guard ? 'section' : 'dialog', { className: guard ? 'sf-work-page' : 'svf-dialog svf-editor', ref: dialog, 'aria-label': t('editOpen'),
        onCancel: e => { e.preventDefault(); e.stopPropagation(); exit() },
        onKeyDown: e => {
          e.stopPropagation()
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault()
            if (dirty && !saving && !latest) setView('diff')
          }
        } },
      h('div', { className: 'svf sf-editor' },
        h('div', { className: 'sf-bar' }, icon('edit', 19), h('strong', null, t('editOpen')),
          h('span', { className: 'sf-grow sf-clip', title: path }, path),
          dirty && h('span', { style: { color: 'var(--blue)' } }, '● ' + t('editDirty')),
          fmButton(t, 'fmClose', 'close', exit, saving)),
        warning && h('div', { className: 'sf-warn' }, t(warning)),
        error && h('div', { role: 'alert', className: 'sf-error' }, error),
        latest && h('div', { className: 'sf-warn', role: 'alert' }, t('editConflict')),
        note && h('div', { className: note === 'editSaved' ? 'sf-mute' : 'sf-warn', role: 'status' }, t(note)),
        !base && !error && h('div', { className: 'sf-empty' }, t('fmReading')),
        base && h(React.Fragment, null,
          h('div', { className: 'sf-bar' },
            tab('draft', 'editDraft'),
            latest ? tab('latest', 'editCompareLatest') : tab('diff', 'editCompare'),
            latest && tab('original', 'editCompareOriginal'),
            h('small', { className: 'sf-grow' }),
            h('small', { title: t('editLimitHint') }, 'UTF-8' + (base.bom ? ' BOM' : '') + ' · ' + base.eol + ' · ' + t('editLines', { count }) + ' · ' + sizeText(size))),
          view === 'draft' ? h('textarea', { className: 'sf-code', 'aria-label': t('editDraft'), wrap: 'off', spellCheck: false,
            autoCapitalize: 'off', autoComplete: 'off', autoCorrect: 'off', value: draft, readOnly: saving,
            onChange: e => { setDraft(e.target.value); if (note === 'editSaved') setNote('') } })
            : h(DiffPreview, { key: view, before: view === 'latest' ? latest.text : base.text, after: view === 'original' ? latest.text : draft }),
          oversized && h('div', { role: 'alert', className: 'sf-error' }, t('editTooLarge')),
          h('div', { className: 'sf-bar' },
            fmButton(t, 'editDownload', 'backup', download, false, 'plain'),
            h('span', { className: 'sf-grow sf-hint' }, t(saving ? 'editSaving' : view === 'diff' ? 'editReviewHint' : 'editLimitHint')),
            latest ? h(React.Fragment, null,
              fmButton(t, 'editReload', 'refresh', () => {
                if (!dirty || window.confirm(t('editDiscard'))) update(latest)
              }, false, 'plain'),
              fmButton(t, 'editRebase', 'edit', () => {
                setBase(latest); setLatest(null); setView('draft'); setNote('editRebased')
              }, false, 'em'))
              : view === 'draft' ? fmButton(t, 'editPreview', 'right', () => setView('diff'), !dirty || oversized, 'em')
                : h(React.Fragment, null,
                  fmButton(t, 'editBack', 'edit', () => setView('draft'), saving, 'plain'),
                  fmButton(t, 'editSave', 'tick', save, saving || !dirty || oversized, 'em'))))))
    }

    // XHR reports only the browser↔DSH leg. Display the SSH/FTP leg as a separate phase.
    function moveFile(job, changed, t) {
      const upload = job.direction === 'upload'
      const xhr = new XMLHttpRequest()
      job.abort = () => xhr.abort()
      return new Promise((resolve, reject) => {
        xhr.open('POST', 'ssh-vault/' + (upload ? 'fileUpload' : 'files'))
        const metadata = JSON.stringify(job.request)
        xhr.responseType = 'blob'
        xhr.setRequestHeader('content-type', upload ? 'application/octet-stream' : 'application/json')
        if (upload) xhr.setRequestHeader('x-ssh-vault-file', encodeURIComponent(metadata))
        const target = upload ? xhr.upload : xhr
        target.onprogress = e => {
          if (e.lengthComputable) changed(upload ? 'fmSending' : 'fmReceiving', e.loaded / (e.total || 1))
        }
        if (upload) target.onload = () => changed('fmWriting')
        xhr.onabort = () => reject(new Error(t('fmCancelled')))
        xhr.onerror = () => reject(new Error(t('transportError')))
        xhr.onload = async () => {
          try {
            if (xhr.status === 401 || xhr.status === 403) throw new Error(t('notAuthorized'))
            if (xhr.status !== 200) throw new Error(t('transportError'))
            if (!upload && xhr.response.type === 'application/octet-stream') {
              if (xhr.response.size !== job.size) throw new Error(t('fmChanged'))
              resolve(xhr.response)
            } else {
              const result = JSON.parse(await xhr.response.text())
              if (!result?.ok || !upload) throw new Error(result?.error?.message || t('transportError'))
              resolve()
            }
          } catch (error) { reject(error) }
        }
        xhr.send(upload ? job.file : metadata)
      })
    }

    async function saveLocal(job, blob, t) {
      if (!job.handle) {
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = job.name
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 30000)
        return 'fmHanded'
      }
      let file
      try { file = await job.handle.getFileHandle(job.name) }
      catch (error) { if (error.name !== 'NotFoundError') throw error }
      if (file && !window.confirm(t('fmReplace') + '\n' + job.name)) return 'fmSkip'
      file ??= await job.handle.getFileHandle(job.name, { create: true })
      const stream = await file.createWritable()
      try { await stream.write(blob); await stream.close() }
      catch (error) { await stream.abort().catch(() => {}); throw error }
      return 'fmSaved'
    }

    const chunkBytes = 4 * 1024 * 1024
    const taskUuid = () => {
      if (window.crypto.randomUUID) return window.crypto.randomUUID()
      const bytes = window.crypto.getRandomValues(new Uint8Array(16))
      bytes[6] = (bytes[6] & 15) | 64
      bytes[8] = (bytes[8] & 63) | 128
      return Array.from(bytes, (value, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + value.toString(16).padStart(2, '0')).join('')
    }
    async function fileFingerprint(file, signal, change) {
      const digests = new Uint8Array(Math.ceil(file.size / chunkBytes) * 32)
      for (let i = 0; i < file.size; i += chunkBytes) {
        signal.throwIfAborted()
        const bytes = await file.slice(i, i + chunkBytes).arrayBuffer()
        digests.set(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), i / chunkBytes * 32)
        change('fmVerifying', (i + bytes.byteLength) / file.size)
      }
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', digests)), n => n.toString(16).padStart(2, '0')).join('')
    }
    const cacheName = id => 'dsh-vault-' + id + '.part'
    async function dropLocalPart(id) {
      try { await (await navigator.storage.getDirectory()).removeEntry(cacheName(id)) } catch { /* no cached download here */ }
    }
    async function transferChunk(meta, blob, signal, t) {
      const data = JSON.stringify(meta)
      const result = await fetch('ssh-vault/' + (blob ? 'transferChunk' : 'transfers'), {
        method: 'POST', signal, body: blob || data,
        headers: blob ? { 'content-type': 'application/octet-stream', 'x-ssh-vault-file': encodeURIComponent(data) }
          : { 'content-type': 'application/json' },
      })
      if (!result.ok) throw new Error(t('transportError'))
      if (!blob && result.headers.get('content-type') === 'application/octet-stream') return result.arrayBuffer()
      const response = await result.json()
      if (!blob || !response.ok) throw new Error(response.error?.message || t('transportError'))
      return response.value
    }

    async function moveLarge(job, change, t) {
      const controller = new AbortController()
      const { signal } = controller
      job.abort = () => controller.abort()
      const { file, request, size } = job
      const upload = job.direction === 'upload'
      const id = request.taskId
      if (!window.crypto?.subtle || (!upload && !navigator.storage?.getDirectory)) throw new Error(t('fmNeedStorage'))
      if (file && (file.size !== size || job.name !== file.name)) throw new Error(t('fmMismatch'))
      const fingerprint = file ? await fileFingerprint(file, signal, change) : undefined
      const post = async (route, payload) => {
        const result = await call(route, { ...payload, confirm: true }, t, signal)
        if (!result.ok) throw new Error(result.error)
        return result.value
      }
      if (!job.resume) {
        await post('files', { ...request, operation: upload ? 'prepareUpload' : 'prepareDownload', fingerprint })
      }
      job.checkpoint = true
      const lease = await post('transfers', { action: 'open', id, fingerprint })
      const meta = { id, token: lease.token, confirm: true }
      let finished = false
      try {
        if (lease.chunk !== chunkBytes || lease.size !== size) throw new Error(t('fmMismatch'))
        if (upload) {
          let offset = lease.offset
          if (offset < size && !file) throw new Error(t('fmReselect'))
          while (offset < size) {
            change('fmSending', offset / size)
            const blob = file.slice(offset, offset + chunkBytes)
            const next = await transferChunk({ ...meta, action: 'append', offset }, blob, signal, t)
            if (next.offset !== offset + blob.size) throw new Error(t('fmMismatch'))
            offset = next.offset
          }
        }
        change(upload ? 'fmWriting' : 'fmReading')
        const result = await post('transfers', { ...meta, action: 'run' })
        if (upload) { finished = true; return 'fmSaved' }

        // Browser-private storage permits a second resume point, independent of
        // the Host cache. Never write a partial download over a chosen local file.
        const root = await navigator.storage.getDirectory()
        const part = await root.getFileHandle(cacheName(id), { create: true })
        let offset = (await part.getFile()).size
        if (offset > size) offset = 0
        const writer = await part.createWritable({ keepExistingData: !!offset })
        try {
          await writer.seek(offset)
          while (offset < size) {
            change('fmReceiving', offset / size)
            const bytes = await transferChunk({ ...meta, action: 'read', offset }, null, signal, t)
            if (bytes.byteLength !== Math.min(chunkBytes, size - offset)) throw new Error(t('fmMismatch'))
            await writer.write(bytes)
            offset += bytes.byteLength
          }
        } finally { await writer.close() }
        const cached = await part.getFile()
        const received = await fileFingerprint(cached, signal, change)
        if (received !== result.fingerprint) {
          await dropLocalPart(id)
          throw new Error(t('fmMismatch'))
        }
        signal.throwIfAborted()
        change('fmSaving')
        const status = await saveLocal(job, cached, t)
        if (status === 'fmSkip') return 'fmPaused'
        await post('transfers', { ...meta, action: 'finish', fingerprint: received })
        finished = true
        if (status === 'fmHanded') setTimeout(() => dropLocalPart(id), 60000)
        else await dropLocalPart(id)
        return status
      } finally {
        if (!finished) await call('transfers', { ...meta, action: 'pause' }, t)
      }
    }

    // Keep transfers alive while switching panels. Drop File and directory handles as soon as each job ends.
    function transferQueue() {
      const listeners = new Set()
      let jobs = [], running = false, seq = 0
      const notify = (finished) => listeners.forEach(listener => listener([...jobs], finished))
      async function run(t) {
        if (running) return
        running = true
        let job
        while ((job = jobs.find(item => item.status === 'fmWaiting'))) {
          const change = (status, progress) => { Object.assign(job, { status, progress }); notify() }
          const upload = job.direction === 'upload'
          try {
            change(upload ? 'fmSending' : 'fmReading')
            if (job.large) {
              job.status = await moveLarge(job, change, t)
              continue
            }
            const blob = await moveFile(job, change, t)
            job.abort = null
            if (job.cancelled) throw new Error(t('fmCancelled'))
            if (blob) change('fmSaving')
            job.status = upload ? 'fmSaved' : await saveLocal(job, blob, t)
          } catch (error) {
            job.status = job.cancelled ? job.checkpoint ? 'fmPaused' : 'fmCancelled' : 'fmFailed'
            job.error = fileFailure(error, t)
          } finally {
            job.done = true
            job.ended = Date.now()
            job.abort = job.handle = job.file = null
            if (jobs.length > 200) jobs = jobs.filter(j => !j.done || j.id > seq - 150)
            notify(job)
          }
        }
        running = false
      }
      const cancel = job => {
        if (job.done || job.status === 'fmSaving') return
        job.cancelled = true
        if (job.status === 'fmWaiting') {
          job.status = 'fmCancelled'
          job.ended = Date.now()
          job.file = job.handle = null
          job.done = true
        }
        job.abort?.()
        notify()
      }
      return {
        subscribe(listener) { listeners.add(listener); listener([...jobs]); return () => listeners.delete(listener) },
        add(items, t) {
          const ids = new Set(items.map(item => item.request.taskId))
          jobs = jobs.filter(j => !(j.done && ids.has(j.request.taskId)))
          jobs = [...jobs.filter(j => !j.done), ...items.map(item => ({ ...item, id: ++seq, started: Date.now(), status: 'fmWaiting' })),
            ...jobs.filter(j => j.done).slice(-100)]
          notify()
          void run(t)
        },
        cancel,
        lock() {
          const prior = jobs
          jobs = []
          prior.forEach(cancel)
          notify()
        },
        clear() { jobs = jobs.filter(job => !job.done); notify() },
        forget(id) { jobs = jobs.filter(job => !job.done || job.request.taskId !== id); notify() },
        dispose() { listeners.clear(); jobs.forEach(cancel); jobs = [] },
      }
    }

    const taskActive = row => ['queued', 'running', 'cancelling'].includes(row.status)
    function mergeTasks(history, items) {
      const rows = new Map(history.map(row => [row.id, row]))
      for (const job of items) {
        const { alias, taskId, path } = job.request
        const host = rows.get(taskId)
        if (job.done && host?.resumable) {
          rows.set(taskId, { ...host, error: job.status === 'fmFailed' ? job.error : '' })
          continue
        }
        const status = !job.done ? job.status === 'fmWaiting' ? 'queued' : 'running'
          : job.status === 'fmFailed' ? 'failed' : job.status === 'fmPaused' ? 'paused' : job.cancelled ? 'cancelled' : 'completed'
        rows.set(taskId, {
          id: taskId, alias, name: job.name, size: job.size, path, status, started: job.started, updated: job.ended,
          kind: job.direction === 'upload' ? 'webUpload' : 'webDownload', job,
          phase: host?.phase, bytes: host?.bytes,
          cancellable: !job.done && job.status !== 'fmSaving',
        })
      }
      return [...rows.values()].sort((a, b) => Number(taskActive(b)) - Number(taskActive(a)) || b.started - a.started)
    }

    function TaskList({ items, queue, onLock, onUnlock, resume }) {
      const t = useT()
      const [history, setHistory] = useState([]), [error, setError] = useState('')
      const [expanded, expand] = useState(false), [filter, setFilter] = useState('tcAll'), [query, setQuery] = useState('')
      const [detail, select] = useState(null), [pending, setPending] = useState(false)
      const [reload, trigger] = useState(0)
      const picker = useRef(null), selected = useRef(null)
      const refresh = () => trigger(n => n + 1)
      const latest = useRef(null), locked = useRef(false)
      latest.current = { t, onLock, onUnlock }
      useEffect(() => {
        const controller = new AbortController()
        let timer
        const poll = async () => {
          const result = await call('tasks', { action: 'list' }, latest.current.t, controller.signal)
          if (controller.signal.aborted) return
          if (result.ok) {
            if (locked.current) latest.current.onUnlock()
            locked.current = false
            setHistory(result.value.items)
            setError('')
          } else {
            if (result.code === 'locked') {
              setHistory([])
              select(null)
              selected.current = null
              setQuery('')
              if (!locked.current) latest.current.onLock()
              locked.current = true
            }
            setError(result.code === 'locked' ? latest.current.t('fmLocked') : result.error)
          }
          timer = setTimeout(poll, result.ok && result.value.items.some(taskActive) ? 1200 : 3500)
        }
        void poll()
        return () => { clearTimeout(timer); controller.abort() }
      }, [reload])
      const action = async (op, row) => {
        if (op === 'cancel' && row?.job?.large && row.job.status !== 'fmWaiting') { queue.cancel(row.job); return }
        if (pending || !window.confirm(t(op === 'clear' ? 'tcClear' : 'tcCancel'))) return
        if (row?.job) { queue.cancel(row.job); return }
        setPending(true)
        const result = await call('tasks', { action: op, id: row?.id, confirm: true }, t)
        if (result.ok) {
          if (op === 'clear') { queue.clear(); select(null) }
          refresh()
        } else setError(result.error)
        setPending(false)
      }
      const discard = async row => {
        if (pending || !window.confirm(t('fmDiscardAsk'))) return
        setPending(true)
        const payload = { action: 'discard', id: row.id, confirm: true }
        let result = await call('transfers', payload, t)
        if (!result.ok && row.kind === 'webUpload' && window.confirm(t('fmDiscardLocal'))) {
          result = await call('transfers', { ...payload, localOnly: true }, t)
        }
        if (result.ok) {
          await dropLocalPart(row.id)
          queue.forget(row.id)
          refresh()
        } else setError(fileFailure(result.error, t))
        setPending(false)
      }
      const rows = mergeTasks(history, items)
      const live = rows.filter(taskActive).length
      const matches = row => {
        if (filter === 'tcActive' && !taskActive(row)) return false
        if (filter === 'tcIssues' && !['failed', 'interrupted', 'paused'].includes(row.status)) return false
        if (filter === 'tcDone' && taskActive(row)) return false
        return [row.alias, row.name, row.jobId, row.id, t('tc_' + row.kind)].join(' ').toLowerCase().includes(query.trim().toLowerCase())
      }
      const visible = expanded ? rows.filter(matches) : rows
      const render = row => {
        const { job, id, status, name, kind, started, updated, alias, size, count } = row
        const active = taskActive(row)
        const title = name || t('tc_' + kind)
        const target = count ? t('tcHosts', { count }) : alias
        const elapsed = Math.max(0, Math.round(((active ? Date.now() : updated) - started) / 1000))
        const time = Math.floor(elapsed / 60) + ':' + String(elapsed % 60).padStart(2, '0')
        const progress = job?.progress ?? (row.phase === 'fmReading' && size ? row.bytes / size : undefined)
        const note = row.error || job?.error || (row.reason && t('tc_' + row.reason))
          || (status === 'interrupted' ? t('tcInterrupt') : status === 'cancelled' ? t('tcCancelled')
            : !job && kind === 'webDownload' && status === 'completed' ? t('tcSent') : '')
        const info = [t('tc_' + kind), target, row.path, new Date(started).toLocaleString(),
          t('tcTime', { time }), row.exitCode !== undefined ? t('tcExit', { code: row.exitCode }) : ''].filter(Boolean).join('  ·  ')
        return h('div', { key: id, className: 'sf-task' },
          h('div', { className: 'sf-job' },
            h('button', { type: 'button', title: title + '\n' + info, className: 'sf-task-name',
              'aria-expanded': detail === id, onClick: () => select(detail === id ? null : id) },
              icon(kind === 'command' || kind === 'terminal' ? 'ssh' : kind.startsWith('sync') ? 'refresh' :
                kind.toLowerCase().endsWith('upload') ? 'right' : 'left', 15), h('span', { className: 'sf-clip' }, title)),
            h('span', { className: status === 'completed' ? 'sf-ok' : ['failed', 'interrupted'].includes(status) ? 'sf-error' : '',
              title: note }, t(active && row.phase && (!job || ['fmReading', 'fmWriting'].includes(job.status)) ? row.phase : job?.status || 'tc_' + status)),
            active ? h('progress', { value: progress, max: 1, 'aria-label': title })
              : h('span', { className: 'sf-clip', title: note || info }, note || t('tcTime', { time })),
            h('small', null, size === undefined ? '—' : sizeText(size)),
            h('span', { className: 'sf-clip', title: info }, target),
            h('small', { title: info }, new Date(started).toLocaleTimeString()),
            row.cancellable && fmButton(t, job?.large && job.status !== 'fmWaiting' ? 'fmPause' : 'cancel',
              job?.large && job.status !== 'fmWaiting' ? 'pause' : 'close', () => action('cancel', row), pending)),
          row.resumable && h('div', { className: 'sf-bar sf-task-head' },
            h('small', { className: 'sf-grow sf-clip', title: row.path }, t('fmCache', { size: sizeText(row.bytes || 0) }) + ' · ' + row.path),
            fmButton(t, 'fmDiscard', 'remove', () => discard(row), pending, 'plain'),
            row.kind === 'webUpload' && row.bytes < size ? fmButton(t, 'fmChooseSame', 'folder', () => {
              selected.current = row
              picker.current.click()
            }, pending, 'em') : fmButton(t, 'fmResume', 'right', () => resume(row), pending, 'em')),
          detail === id && h('div', { className: 'sf-task-info' },
            h('div', null, info),
            h('code', null, t('tcJobId') + '  ' + (row.jobId || id)),
            note && h('div', null, note),
            row.resumable && kind === 'webDownload' && h('div', null, t('fmLocalResume')),
            row.jobId && h('div', null, t('tcJob')),
            kind.startsWith('sync') && !active && h('div', null, t('tcSync'))))
      }
      return h('section', { className: 'sf-card sf-queue' + (expanded ? ' sf-expanded' : ''), 'aria-label': t('tc') },
        h('input', { hidden: true, type: 'file', ref: picker, onChange: e => {
          const file = e.target.files[0]
          if (file && selected.current) resume(selected.current, file)
          e.target.value = ''
        } }),
        h('div', { className: 'sf-bar sf-task-head' },
          h('strong', null, t('tc')), h('small', { className: 'sf-grow' }, t('tcCount', { active: live, count: rows.length })),
          fmButton(t, 'fmReload', 'refresh', refresh, pending),
          fmButton(t, 'fmClear', null, () => action('clear'), pending || !rows.some(row => !taskActive(row) && !row.resumable), 'plain'),
          fmButton(t, expanded ? 'tcFold' : 'tcOpen', expanded ? 'down' : 'up', () => expand(!expanded), false, 'plain')),
        expanded && h('div', { className: 'sf-bar sf-task-head' },
          ['tcAll', 'tcActive', 'tcIssues', 'tcDone'].map(key => h('button', {
            type: 'button', key, 'aria-pressed': filter === key, onClick: () => setFilter(key),
          }, t(key))),
          h('input', { type: 'search', className: 'sf-grow', 'aria-label': t('tcSearch'), value: query,
            placeholder: t('tcSearch'), onChange: e => setQuery(e.target.value) })),
        error && h('div', { className: 'sf-error sf-task-head', role: 'alert' }, error),
        h('div', { className: 'sf-job sf-head' }, ...['tcType', 'fmState', 'fmProgress', 'fmSize', 'tcTarget', 'tcWhen']
          .map(label => h('span', { key: label }, t(label)))),
        h('div', { className: 'sf-scroll', style: { minHeight: 0 } },
          !visible.length && h('div', { className: 'sf-idle sf-mute' }, t(expanded ? 'tcEmpty' : 'fmIdle')),
          visible.map(render)),
        expanded && h('div', { className: 'sf-task-head sf-hint' }, t('tcHint')))
    }

    function FolderTable({ tree, trail, ...props }) {
      const t = useT()
      const branch = (name, depth, open, active, key) => h('button', {
        type: 'button', key, title: name, disabled: props.disabled, onClick: open,
        'aria-current': active ? 'location' : undefined, style: { paddingLeft: 6 + Math.min(depth, 4) * 9 },
      }, icon('folder', 15), h('span', { className: 'sf-clip' }, name))
      return h('div', { className: 'sf-browser' },
        tree && trail.length > 0 && h('nav', { className: 'sf-tree', 'aria-label': t('fmTree') },
          trail.map(({ name, open }, i) => branch(name, i, open, i === trail.length - 1, i)),
          props.rows.filter(item => item.kind === 'dir' && item.supported)
            .map(item => branch(item.name, trail.length, () => props.activate(item), false, 'dir:' + item.name))),
        h('div', { className: 'sf-table' }, h(FileTable, props)))
    }

    function FileTable({ rows, selected, choose, activate, empty, disabled, folderOnly }) {
      const t = useT()
      const [sort, setSort] = useState({ field: 'name', direction: 1 })
      const list = [...rows].sort((a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir')
        || (sort.field === 'size' ? a.size - b.size : a[sort.field].localeCompare(b[sort.field], undefined, { numeric: true })) * sort.direction)
      const files = list.filter(row => row.supported && row.kind === 'file')
      const checked = files.length > 0 && files.every(row => selected.includes(row))
      const toggle = row => choose(selected.includes(row) ? selected.filter(item => item !== row) : [...selected, row])
      return h(React.Fragment, null,
        h('div', { className: 'sf-row sf-head' },
          folderOnly ? h('span') : h('input', { type: 'checkbox', checked, disabled: disabled || !files.length, 'aria-label': t('fmSelectAll'),
            onChange: () => choose(checked ? [] : files) }),
          ...[['name', 'fmName'], ['size', 'fmSize'], ['modified', 'fmTime']].map(([field, label]) => h('button', {
            key: field, type: 'button', onClick: () => setSort({ field, direction: sort.field === field ? -sort.direction : 1 }),
          }, t(label), sort.field === field && icon(sort.direction === 1 ? 'up' : 'down', 12)))),
        h('div', { className: 'sf-scroll', role: 'listbox', 'aria-multiselectable': true },
          list.length ? list.map(row => {
            const folder = row.kind === 'dir', unavailable = disabled || !row.supported
            const open = () => { if (!unavailable) activate(row) }
            return h('div', { className: 'sf-row sf-entry', key: row.name, role: 'option',
              title: row.supported ? row.name : t('fmUnsupported'), tabIndex: unavailable ? -1 : 0,
              'aria-selected': selected.includes(row), 'aria-disabled': unavailable,
              onClick: e => {
                if (unavailable) return
                if (folderOnly) open()
                else if (e.ctrlKey || e.metaKey) toggle(row)
                else choose([row])
              },
              onDoubleClick: folderOnly ? undefined : open,
              onKeyDown: e => {
                if (e.target !== e.currentTarget || unavailable) return
                if (e.key === 'Enter') open()
                if (e.key === ' ') { e.preventDefault(); toggle(row) }
              },
            },
            folderOnly ? h('span') : h('input', { type: 'checkbox', checked: selected.includes(row), disabled: unavailable,
              'aria-label': row.name, onClick: e => e.stopPropagation(), onDoubleClick: e => e.stopPropagation(), onChange: () => toggle(row) }),
            h('div', { className: 'sf-bar' },
              h('span', { className: folder ? 'sf-folder' : '', style: { display: 'flex', flex: 'none' } }, icon(folder ? 'folder' : 'file', 17)),
              h('span', { className: 'sf-clip' }, row.name)),
            h('small', null, folder ? '—' : sizeText(row.size)), h('small', { className: 'sf-clip' }, row.modified))
          }) : h('div', { className: 'sf-empty' }, icon('folder', 34), empty)))
    }

    // Prefer browser-granted handles. A directory input supplies a read-only tree on older webviews.
    function fileTree(files) {
      const root = { name: files[0]?.webkitRelativePath?.split('/')[0] || '', children: new Map() }
      for (const file of files) {
        const parts = file.webkitRelativePath?.split('/').slice(1) || []
        let dir = root
        for (const name of parts.slice(0, -1)) {
          if (!dir.children.has(name)) dir.children.set(name, { kind: 'directory', name, children: new Map() })
          dir = dir.children.get(name)
        }
        dir.children.set(file.name, { kind: 'file', name: file.name, getFile: async () => file })
      }
      return root
    }
    async function localRows(dir) {
      const rows = []
      for await (const item of (dir.children ?? dir).values()) {
        const folder = item.kind === 'directory'
        rows.push({ name: item.name, kind: folder ? 'dir' : 'file', size: 0, modified: '', item, supported: true })
      }
      for (let i = 0; i < rows.length; i += 32) {
        await Promise.all(rows.slice(i, i + 32).map(async row => {
          if (row.kind === 'dir') return
          try {
            const file = await row.item.getFile()
            row.size = file.size
            row.modified = new Date(file.lastModified).toLocaleDateString()
          } catch { row.supported = false }
        }))
      }
      return rows
    }
    function useRemoteBrowser() {
      const [catalog, setCatalog] = useState([])
      const [target, setTarget] = useState(null)
      const [listing, setListing] = useState(null)
      const [path, setPath] = useState('')
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      const [selected, choose] = useState([])
      const [filter, setFilter] = useState('')
      const [history, setHistory] = useState({ paths: [], index: -1 })
      const stamp = useRef(0)
      const t = useT()
      const load = async (directory, next = target, position, reset = false) => {
        const id = ++stamp.current
        setError('')
        choose([])
        setLoading(true)
        if (reset) { setTarget(next); setListing(null); setPath(''); setHistory({ paths: [], index: -1 }) }
        const result = await call('files', { ...optionFor(next), operation: 'list', path: directory }, t)
        if (id !== stamp.current) return
        setLoading(false)
        if (!result.ok) { setError(fileFailure(result.error, t)); setListing(null); setPath(directory || ''); return }
        const value = result.value
        setListing(value)
        setPath(value.path)
        setFilter('')
        setHistory(prev => {
          if (position !== undefined) return { ...prev, index: position }
          if (!reset && prev.paths[prev.index] === value.path) return prev
          const paths = [...(reset ? [] : prev.paths.slice(0, prev.index + 1)), value.path].slice(-50)
          return { paths, index: paths.length - 1 }
        })
      }
      const init = async initial => {
        const id = ++stamp.current
        setLoading(true)
        const result = await call('list', {}, t)
        if (id !== stamp.current) return
        setLoading(false)
        if (!result.ok || result.value.locked) { setError(result.error || t('fmLocked')); return }
        const rows = [...result.value.hosts.map(item => ({ ...item, source: 'host', embeddedTerminal: result.value.embeddedTerminal })),
          ...result.value.sites.map(item => ({ ...item, source: 'site' }))]
        setCatalog(rows)
        if (!rows.length) setError(t('fmNoHosts'))
        else setError('')
        if (initial) {
          const next = rows.find(row => fileKey(row) === fileKey(initial))
          if (next) await load(initial.remote, next, undefined, true)
          else setError(t('fmDisconnected'))
        }
      }
      const lock = () => {
        stamp.current++
        setLoading(false)
        setCatalog([])
        setTarget(null)
        setListing(null)
        choose([])
        setPath('')
        setFilter('')
        setHistory({ paths: [], index: -1 })
        setError(t('fmLocked'))
      }
      return { catalog, init, load, target, listing, selected, choose, loading, error, setError, path, setPath, lock,
        history, filter, setFilter, stop: () => { stamp.current++ } }
    }

    function FileManager({ initial, queue, close, attach, create, picker = false }) {
      const t = useT()
      const browser = useRemoteBrowser()
      const { target, listing, catalog, path, setPath, selected, choose, load, history, setError, error } = browser
      const [local, setLocal] = useState({ stack: [], rows: [] })
      const [checked, check] = useState([])
      const [query, setQuery] = useState('')
      const [items, setItems] = useState([])
      const [pending, setPending] = useState(null)
      const [edit, setEdit] = useState('')
      const [busy, setBusy] = useState(false)
      const [localBusy, setLocalBusy] = useState(false)
      const [localTree, setLocalTree] = useState(() => window.innerWidth >= 1400)
      const [remoteTree, setRemoteTree] = useState(() => !picker && window.innerWidth >= 1400)
      const [message, setMessage] = useState('')
      const [editor, setEditor] = useState(null)
      const [resumable, setResumable] = useState(false)
      const [terminal, setTerminal] = useState(null)
      const [workspace, setWorkspace] = useState(false)
      const folder = useRef(null), files = useRef(null), current = useRef(null), generation = useRef(0)
      const dir = local.stack.at(-1)
      const disabled = busy || browser.loading
      const connected = !!listing && !disabled && !pending && (!picker || path === listing.path)
      const localPath = local.stack.map(entry => entry.name).join('/')
      const refresh = () => load(listing?.path || path || undefined)
      const onLock = () => {
        browser.lock()
        setEditor(null)
        setTerminal(null)
        setWorkspace(false)
        setPending(null)
        setEdit('')
        setMessage('')
        queue.lock()
      }
      const localLoad = async stack => {
        const id = ++generation.current
        setLocalBusy(true)
        try {
          const rows = await localRows(stack.at(-1))
          if (generation.current !== id) return
          setLocal({ stack, rows })
          check([])
          setQuery('')
        } catch (reason) { setError(reason.message || t('fmUnknown')) }
        finally { if (generation.current === id) setLocalBusy(false) }
      }
      current.current = job => {
        if (job.direction === 'upload' && target && listing?.path === job.request.path && fileKey(target) === fileKey(job.request)) {
          if (!disabled && !pending && !items.some(item => !item.done && item.direction === 'upload')) refresh()
        } else if (job.direction === 'download' && job.destination === localPath && dir && !dir.children) {
          void localLoad(local.stack)
        }
      }
      useEffect(() => {
        void browser.init(initial)
        // The folder picker has no task list to report a vault lock.
        const timer = picker && setInterval(async () => {
          const state = await call('lockState', {}, t)
          if (state.ok && state.value.locked) close()
        }, 3000)
        const off = picker ? null : queue.subscribe((jobs, job) => {
          setItems(jobs)
          if (job?.done && job.status !== 'fmCancelled') current.current(job)
        })
        return () => { if (timer) clearInterval(timer); generation.current++; browser.stop(); off?.() }
      }, [])
      const pickLocal = async () => {
        setError('')
        if (!window.showDirectoryPicker) return folder.current.click()
        try { await localLoad([await window.showDirectoryPicker({ mode: 'readwrite' })]) }
        catch (reason) {
          if (reason.name !== 'AbortError') folder.current.click()
        }
      }
      const request = (operation, extra) => ({ ...optionFor(target), operation, path: listing.path, endpoint: listing.endpoint, ...extra })
      const resume = (row, file) => {
        const upload = row.kind === 'webUpload'
        if (file && (file.size !== row.size || file.name !== row.name)) { setError(t('fmMismatch')); return }
        queue.add([{
          resume: true, large: true, name: row.name, size: row.size, direction: upload ? 'upload' : 'download',
          file, destination: localPath, handle: !upload && dir && !dir.children ? dir : undefined,
          request: { taskId: row.id, source: row.source, alias: row.alias, path: row.path },
        }], t)
      }
      const enqueue = async (direction, entries) => {
        if (!connected || !entries.length) return
        const upload = direction === 'upload'
        const jobs = []
        setError('')
        try {
          if (entries.some(row => row.size > 64 * 1024 ** 3)) throw new Error(t('fmLargeLimit'))
          const large = row => row.size > 0 && (resumable || row.size > 32 * 1024 * 1024)
          if (entries.some(large) && !window.confirm(t('fmResumeAsk'))) return
          for (const row of entries) {
            if (!row.supported || row.kind !== 'file') continue
            const existing = upload && listing.entries.find(entry => entry.name === row.name)
            if (existing && (!existing.supported || existing.kind !== 'file')) throw new Error(t('fmExists') + ' · ' + row.name)
            if (existing && !window.confirm(t('fmReplace') + '\n' + target.alias + ' · ' + joinRemote(listing.path, row.name))) continue
            jobs.push({
              name: row.name, direction, size: row.size, destination: localPath, large: large(row),
              request: request(direction, { taskId: taskUuid(), size: row.size,
                ...(upload ? { name: row.name, confirm: true, replace: !!existing, stamp: existing?.stamp } : fileMeta(row)) }),
              file: upload ? await row.item.getFile() : undefined,
              handle: !upload && dir && !dir.children ? dir : undefined,
            })
          }
          if (jobs.length) queue.add(jobs, t)
        } catch (reason) { setError(reason.message || t('fmUnknown')) }
      }
      const addFiles = input => {
        const list = [...input]
        if (list.length) void localLoad([fileTree(list)])
      }
      const mutate = async (operation, rows) => {
        const enterFolder = picker && operation === 'mkdir'
        if (enterFolder && listing.entries.some(row => row.name === edit)) {
          setError(t('fmExists'))
          return
        }
        setBusy(true)
        setError('')
        try {
          for (const row of rows) {
            const params = operation === 'mkdir' ? { name: edit } : { ...fileMeta(row), to: operation === 'rename' ? edit : undefined }
            const result = await call('files', request(operation, { ...params, confirm: true }), t)
            if (!result.ok) throw new Error(result.error)
          }
          setPending(null)
          if (enterFolder) await load(joinRemote(listing.path, edit))
          else await refresh()
        } catch (reason) {
          if (!enterFolder) {
            setPending(null)
            await refresh()
          }
          setError(fileFailure(reason, t))
        } finally { setBusy(false) }
      }
      const add = async action => {
        setBusy(true)
        setError('')
        try {
          const result = await call('files', request('workspace', { confirm: true }), t)
          if (!result.ok) throw new Error(result.error)
          await action(result.value.path, t)
          setMessage(t('fmCreated'))
          if (picker) close()
        } catch (reason) { setError(fileFailure(reason, t)) }
        finally { setBusy(false) }
      }
      const changeTarget = e => {
        const next = catalog.find(row => fileKey(row) === e.target.value)
        if (!next) return
        setPending(null)
        setMessage('')
        void load(undefined, next, undefined, true)
      }
      const nav = (index) => {
        setPending(null)
        void load(history.paths[index], target, index)
      }
      const up = () => load(listing.path.slice(0, listing.path.lastIndexOf('/')) || '/')
      const selector = h('select', { 'aria-label': t('fmConnect'), value: target ? fileKey(target) : '', onChange: changeTarget, disabled: !catalog.length || busy },
        h('option', { value: '', disabled: true }, t('fmConnect')),
        catalog.map(item => h('option', { key: fileKey(item), value: fileKey(item) },
          item.alias + '  ·  ' + (item.protocol || 'SSH').toUpperCase())))
      const filter = (value, fn) => h('div', { className: 'sf-bar sf-filter sf-grow' }, icon('search', 15),
        h('input', { type: 'search', 'aria-label': t('fmSearch'), placeholder: t('fmSearch'), value, onChange: e => fn(e.target.value) }))
      const contains = (row, query) => row.name.toLowerCase().includes(query.toLowerCase())
      const canTransfer = rows => connected && rows.length && rows.every(row => row.kind === 'file' && row.supported)
      const treeButton = (show, toggle) => h('button', {
        type: 'button', className: 'sf-icon', title: t('fmTree'), 'aria-label': t('fmTree'), 'aria-pressed': show,
        onClick: () => toggle(!show), style: show ? { color: 'var(--blue)', background: 'var(--wash)' } : {},
      }, icon('tree'))
      const parts = listing ? ['', ...listing.path.split('/').filter(Boolean)] : []
      const remoteTrail = parts.map((name, i) => ({ name: name || '/', open: () => load(parts.slice(0, i + 1).join('/') || '/') }))
      const localPane = !picker && h('section', {
        className: 'sf-pane', 'aria-label': t('fmLocal'), onDragOver: e => e.preventDefault(),
        onDrop: e => { e.preventDefault(); addFiles(e.dataTransfer.files) },
      },
      h('div', { className: 'sf-bar sf-panehead' },
        h('strong', null, icon('monitor', 18), t('fmLocal')),
        h('input', { hidden: true, type: 'file', multiple: true, ref: files, onChange: e => { addFiles(e.target.files); e.target.value = '' } }),
        h('input', { hidden: true, type: 'file', multiple: true, webkitdirectory: '', ref: folder, onChange: e => { addFiles(e.target.files); e.target.value = '' } }),
        fmButton(t, 'fmChoose', 'folder', pickLocal, localBusy, 'plain'),
        fmButton(t, 'fmUpload', 'right', () => enqueue('upload', checked), !canTransfer(checked) || localBusy, 'em')),
      h('div', { className: 'sf-bar sf-path' },
        fmButton(t, 'fmUp', 'parent', () => localLoad(local.stack.slice(0, -1)), local.stack.length < 2 || localBusy),
        h('input', { className: 'sf-grow', 'aria-label': t('fmPickLocal'), value: localPath || (dir ? t('fmBrowse') : ''), readOnly: true, placeholder: t('fmChoose') }),
        fmButton(t, 'fmReload', 'refresh', () => localLoad(local.stack), !dir || localBusy)),
      h('div', { className: 'sf-bar sf-tools' },
        treeButton(localTree, setLocalTree), filter(query, value => { setQuery(value); check([]) }), h('span', { className: 'sf-grow' }),
        fmButton(t, 'fmBrowse', 'plus', () => files.current.click(), localBusy, 'text')),
      h(FolderTable, { key: localPath, tree: localTree,
        trail: local.stack.map((item, i) => ({ name: item.name || t('fmLocal'), open: () => localLoad(local.stack.slice(0, i + 1)) })), rows: local.rows.filter(row => contains(row, query)), selected: checked, choose: check, disabled: localBusy,
        activate: row => row.kind === 'dir' ? localLoad([...local.stack, row.item]) : enqueue('upload', [row]),
        empty: t(localBusy ? 'loading' : query ? 'fmNone' : dir ? 'fmEmpty' : 'fmDrop') }),
      h('div', { className: 'sf-bar sf-footer sf-mute' },
        h('span', null, t(checked.length ? 'fmSelect' : 'fmItems', { count: checked.length || local.rows.length })),
        (!dir || dir.children) && h('span', { className: 'sf-clip' }, '· ' + t('fmNative'))))

      const remotePane = h('section', { className: 'sf-pane', 'aria-label': t('fmRemote') },
        !picker && h('div', { className: 'sf-bar sf-panehead' },
          h('strong', null, icon('server', 18), t('fmRemote')),
          fmButton(t, 'editOpen', 'edit', () => {
            if (selected[0].size > 192 * 1024) { setError(t('editTooLarge')); return }
            setError('')
            setEditor(request('readText', fileMeta(selected[0])))
          }, !canTransfer(selected) || selected.length !== 1, 'plain'),
          fmButton(t, 'fmDownload', 'left', () => enqueue('download', selected), !canTransfer(selected), 'em')),
        h('div', { className: 'sf-bar sf-path' },
          fmButton(t, 'fmLast', 'left', () => nav(history.index - 1), disabled || history.index < 1),
          fmButton(t, 'fmForward', 'right', () => nav(history.index + 1), disabled || history.index >= history.paths.length - 1),
          fmButton(t, 'fmUp', 'parent', () => { setPending(null); up() }, !connected || listing.path === '/'),
          h('form', { onSubmit: e => { e.preventDefault(); if (!disabled && target) { setPending(null); load(path) } } },
            h('input', { 'aria-label': t('fmPath'), title: t('fmPathHint'), placeholder: '/', disabled: !target || disabled || (picker && !!pending), value: path,
              onChange: e => setPath(e.target.value) })),
          fmButton(t, 'fmReload', 'refresh', () => { setPending(null); refresh() }, disabled || !target)),
        h('div', { className: 'sf-bar sf-tools' },
          treeButton(remoteTree, setRemoteTree), filter(browser.filter, value => { browser.setFilter(value); choose([]); setPending(null) }),
          h('span', { className: 'sf-grow' }),
          fmButton(t, 'fmNew', 'newFolder', () => { setPending('mkdir'); setEdit(''); setError('') },
            !connected, picker ? 'plain' : 'icon'),
          !picker && fmButton(t, 'fmRename', 'edit', () => { setPending('rename'); setEdit(selected[0].name) }, !connected || selected.length !== 1),
          !picker && fmButton(t, 'remove', 'remove', () => {
            if (window.confirm(t('fmDelete') + '\n' + target.alias + ' · ' + listing.path + '\n' + selected.map(row => row.name).join('\n'))) {
              void mutate('delete', selected)
            }
          }, !connected || !selected.length)),
        pending && h('form', { className: 'sf-bar sf-edit', onSubmit: e => {
          e.preventDefault()
          if (!disabled && edit.trim()) void mutate(pending, pending === 'mkdir' ? [{}] : selected)
        } },
        h('input', { className: 'sf-grow', autoFocus: true, required: true, disabled, 'aria-label': t('fmName'), value: edit, placeholder: t('fmNewHint'),
          onChange: e => { setEdit(e.target.value); setError('') },
          onKeyDown: e => { if (e.key === 'Escape') { e.preventDefault(); setPending(null); setError('') } } }),
        h('button', { type: 'submit', className: 'sf-em', disabled: disabled || !edit.trim() }, t(picker ? 'fmCreateAndOpen' : 'fmConfirm')),
        fmButton(t, 'cancel', 'close', () => { setPending(null); setError('') }, busy)),
        h(FolderTable, { key: listing?.path, tree: remoteTree, trail: remoteTrail, rows: (listing?.entries || []).filter(row => (!picker || row.kind === 'dir') && contains(row, browser.filter)),
          selected, choose, disabled: disabled || !!pending, folderOnly: picker,
          activate: row => row.kind === 'dir' ? load(joinRemote(listing.path, row.name)) : enqueue('download', [row]),
          empty: t(browser.loading ? 'loading' : !target ? 'fmStart' : browser.filter ? 'fmNone' : listing ? 'fmEmpty' : 'fmConnectFailed') }),
        h('div', { className: 'sf-bar sf-footer sf-mute' },
          browser.loading ? t('loading') : listing && t(selected.length ? 'fmSelect' : 'fmItems', { count: selected.length || listing.entries.length }),
          target?.protocol === 'ftp' && h('span', { className: 'sf-error' }, t('fmPlain')),
          target?.insecure && h('span', { className: 'sf-error' }, t('fmUnverified'))))

      return h('div', { className: 'svf' },
        h('style', null, fmStyles),
        h('div', { className: 'sf-bar sf-header' },
          h('div', { className: 'sf-title' }, icon('cloudFolder', 25), t(picker ? 'fmAdd' : 'fm')),
          selector,
          h('span', { className: 'sf-bar sf-mute' },
            h('span', { className: 'sf-led', style: { background: browser.loading ? '#d79731' : listing ? C.ok : undefined } }),
            t(browser.loading ? 'loading' : listing ? 'fmOnline' : 'fmOffline')),
          h('span', { className: 'sf-grow' }),
          !picker && target?.embeddedTerminal && fmButton(t, 'ptyTitle', 'ssh', () => setTerminal(target.alias), busy, 'plain'),
          !picker && fmButton(t, 'wsOpen', 'cloudFolder', () => setWorkspace(true), busy, 'plain'),
          !picker && h('button', { type: 'button', title: t('fmResumeAsk'), 'aria-pressed': resumable,
            onClick: () => setResumable(!resumable) }, icon('refresh', 15), t('fmResumeMode')),
          !picker && create && fmButton(t, 'fmCreate', 'plus', () => add(create), !connected, 'plain'),
          close && fmButton(t, 'fmClose', 'close', close, busy)),
        error && h('div', { role: 'alert', className: 'sf-bar sf-error' }, h('span', { className: 'sf-grow' }, error),
          !catalog.length && fmButton(t, 'fmRetry', 'refresh', () => browser.init(initial), disabled, 'plain'),
          fmButton(t, 'fmClose', 'close', () => setError(''))),
        message && h('div', { role: 'status', className: 'sf-bar', style: { color: C.ok } }, icon('tick'), message,
          fmButton(t, 'fmClose', 'close', () => setMessage(''))),
        h('div', { className: 'sf-card ' + (picker ? 'sf-pick' : 'sf-panes') }, localPane, remotePane),
        editor && h(RemoteEditor, { request: editor, refresh, close: () => setEditor(null),
          warning: target?.protocol === 'ftp' ? 'fmPlain' : target?.insecure ? 'fmUnverified' : undefined }),
        terminal && h(TerminalDialog, { alias: terminal, close: () => setTerminal(null) }),
        workspace && h(WorkspaceDialog, { close: () => { setWorkspace(false); if (connected) refresh() },
          linkCurrent: connected ? async signal => {
            const result = await call('files', request('workspace', { confirm: true }), t, signal)
            if (!result.ok) throw new Error(fileFailure(result.error, t))
            return result.value
          } : undefined }),
        !picker && h(TaskList, { items, queue, resume, onLock, onUnlock: () => browser.init() }),
        (picker || create) && h('div', { className: 'sf-hint' }, t('fmStaging')),
        picker && h('div', { className: 'sf-bar sf-tail' },
          fmButton(t, 'cancel', null, close, busy, 'plain'),
          create && fmButton(t, 'fmCreate', 'plus', () => add(create), !connected, 'plain'),
          attach && fmButton(t, create ? 'fmAttach' : 'fmPick', 'tick', () => add(attach), !connected, 'em')))
    }

    // This view always operates on remote paths. The encrypted link id,
    // not the local staging path, selects the workspace on the Host.
    function WorkspaceDialog({ initial, linkCurrent, close }) {
      const t = useT()
      const dialog = useRef(null), guard = useRef(null), loading = useRef(null), serial = useRef(0)
      const [roots, setRoots] = useState([]), [root, setRoot] = useState(null)
      const [tree, setTree] = useState({}), [expanded, setExpanded] = useState([])
      const [directory, setDirectory] = useState(''), [file, setFile] = useState(null)
      const [query, setQuery] = useState(''), [hits, setHits] = useState(null)
      const [operation, setOperation] = useState(''), [name, setName] = useState('')
      const [busy, setBusy] = useState(false), [error, setError] = useState('')
      const leave = () => !file || !guard.current || guard.current()
      const exit = () => { if (leave()) close() }
      const rel = (dir, child) => dir ? dir + '/' + child : child
      const send = async (payload, signal) => {
        const result = await call('workspaceFiles', { id: root?.id, ...payload }, t, signal)
        if (!result.ok) throw new Error(fileFailure(result.error, t))
        return result.value
      }
      const work = async action => {
        loading.current?.abort()
        const controller = loading.current = new AbortController()
        setBusy(true)
        setError('')
        try { await action(controller.signal) }
        catch (err) { if (!controller.signal.aborted) setError(err.message || t('wsReadError')) }
        finally { if (!controller.signal.aborted) setBusy(false) }
      }
      const list = async (path, signal, id = root.id) => {
        const row = await send({ operation: 'list', id, relative: path }, signal)
        if (!signal.aborted) setTree(old => ({ ...old, [path]: row }))
        return row
      }
      const reset = async (item, signal) => {
        setRoot(item)
        setTree({})
        setExpanded([])
        setDirectory('')
        setHits(null)
        setOperation('')
        setFile(null)
        setQuery('')
        if (item) await list('', signal, item.id)
      }
      const init = async (id, signal) => {
        const [links, catalog] = await Promise.all([send({ operation: 'folders' }, signal), call('list', {}, t, signal)])
        if (signal.aborted) return
        const available = links.map(link => {
          const site = link.source === 'site' && catalog.value?.sites.find(item => item.alias === link.alias)
          return { ...link, warning: site?.protocol === 'ftp' ? 'fmPlain' : site?.insecure ? 'fmUnverified' : undefined }
        })
        setRoots(available)
        const selected = id ? available.find(row => row.id === id) : available[0]
        if (id && !selected) throw new Error(t('fmStale'))
        await reset(selected, signal)
      }
      useEffect(() => {
        const ref = dialog.current
        ref.showModal()
        void work(signal => init(initial?.id, signal))
        const poll = setInterval(async () => {
          const result = await call('lockState', {}, t)
          if (result.ok && result.value.locked) close()
        }, 3000)
        return () => { clearInterval(poll); loading.current?.abort(); ref.close() }
      }, [])
      const toggle = path => {
        setOperation('')
        setHits(null)
        if (expanded.includes(path)) {
          setExpanded(paths => paths.filter(item => item !== path && !item.startsWith(path + '/')))
          setDirectory(path.split('/').slice(0, -1).join('/'))
          return
        }
        void work(async signal => {
          const paths = path.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'))
          for (const dir of paths) if (!tree[dir] || dir === path) await list(dir, signal)
          if (signal.aborted) return
          setExpanded(old => [...new Set([...old, ...paths])])
          setDirectory(path)
        })
      }
      const open = (entry, creating = false) => {
        if (!leave()) return
        setOperation('')
        setError('')
        setFile({ ...entry, key: ++serial.current, operation: creating ? 'createText' : 'readText' })
      }
      const reload = () => work(async signal => {
        setHits(null)
        const folders = ['', ...expanded]
        for (const path of folders) await list(path, signal)
      })
      const search = () => {
        if (!query.trim()) { setHits(null); return }
        void work(async signal => {
          const match = await send({ operation: 'search', query }, signal)
          if (!signal.aborted) setHits(match)
        })
      }
      const start = op => { setOperation(op); setName(op === 'rename' ? file.name : ''); setError('') }
      const submit = op => {
        const editing = op === 'rename' || op === 'delete'
        const target = editing ? file : { relative: directory, endpoint: tree[directory].endpoint, name }
        if (op === 'createText') { open(target, true); return }
        if (editing && !leave()) return
        if (op === 'delete' && !window.confirm(t('fmDelete') + '\n' + root.alias + ' · ' + rel(target.relative, target.name))) return
        void work(async signal => {
          await send({ ...target, operation: op, confirm: true, to: op === 'rename' ? name : undefined }, signal)
          if (signal.aborted) return
          if (editing) setFile(null)
          setOperation('')
          setHits(null)
          await list(target.relative, signal)
        })
      }
      const branch = (entry, depth, searchResult = false) => {
        const path = rel(entry.relative, entry.name), folder = entry.kind === 'dir'
        const shown = folder && !searchResult && expanded.includes(path)
        return h(React.Fragment, { key: path },
          h('button', { type: 'button', disabled: busy || !entry.supported,
            className: 'sf-work-row', style: { paddingLeft: Math.min(7, depth) * 13 + 4 }, title: path,
            'aria-current': folder ? directory === path : file && rel(file.relative, file.name) === path,
            'aria-expanded': folder ? shown : undefined, onClick: () => folder ? toggle(path) : open(entry) },
            folder ? icon(shown ? 'down' : 'right', 12) : h('span', { style: { width: 12 } }),
            h('span', { className: folder ? 'sf-folder' : 'sf-bar sf-mute' }, icon(folder ? 'folder' : 'file')),
            h('span', { className: 'sf-clip' }, searchResult ? path : entry.name)),
          shown && children(path, depth + 1))
      }
      const children = (path, depth) => {
        const listing = tree[path]
        if (!listing) return
        return [...listing.entries].sort((a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir')
          || a.name.localeCompare(b.name, undefined, { numeric: true }))
          .map(row => branch({ ...row, relative: path, endpoint: listing.endpoint }, depth))
      }
      const locked = busy || !tree[directory]
      return h('dialog', { ref: dialog, className: 'svf-dialog', 'aria-label': t('fmWorkspace'),
        onKeyDown: e => e.stopPropagation(), onCancel: e => { e.preventDefault(); e.stopPropagation(); exit() } },
      h('style', null, fmStyles),
      h('div', { className: 'svf' },
        h('div', { className: 'sf-bar sf-header' },
          h('div', { className: 'sf-title' }, icon('cloudFolder', 24), t('fmWorkspace')),
          !!roots.length && h('select', { 'aria-label': t('wsSelect'), value: root?.id || '', disabled: busy, onChange: e => {
            const item = roots.find(row => row.id === e.target.value)
            if (item && leave()) void work(signal => reset(item, signal))
          } }, roots.map(item => h('option', { key: item.id, value: item.id }, item.alias + ' · ' + item.remote))),
          h('span', { className: 'sf-grow' }),
          linkCurrent && fmButton(t, 'wsLink', 'plus', () => {
            if (leave() && window.confirm(t('wsLinkHint'))) void work(async signal => init((await linkCurrent(signal)).id, signal))
          }, busy, 'plain'),
          fmButton(t, 'fmClose', 'close', exit)),
        error && h('div', { role: 'alert', className: 'sf-error' }, error),
        root?.warning && h('div', { className: 'sf-warn' }, t(root.warning)),
        !root ? h('div', { className: 'sf-empty' }, icon('cloudFolder', 36), t(busy ? 'loading' : 'wsEmpty')) :
          h('div', { className: 'sf-work sf-card' },
            h('aside', { className: 'sf-work-nav' },
              h('div', { className: 'sf-bar sf-work-actions' },
                h('strong', { className: 'sf-grow sf-clip' }, t('fmTree')),
                fmButton(t, 'wsCreate', 'plus', () => start('createText'), locked),
                fmButton(t, 'fmNew', 'newFolder', () => start('mkdir'), locked),
                fmButton(t, 'fmRename', 'edit', () => start('rename'), busy || !file?.stamp),
                fmButton(t, 'remove', 'remove', () => submit('delete'), busy || !file?.stamp),
                fmButton(t, 'fmReload', 'refresh', reload, busy)),
              h('button', { type: 'button', className: 'sf-work-row', title: t('wsFolder'),
                onClick: () => { setDirectory(''); setHits(null); setOperation('') } },
                icon('folder'), h('span', { className: 'sf-clip' }, '/' + directory)),
              operation ? h('form', { className: 'sf-bar', onSubmit: e => { e.preventDefault(); if (name.trim() && !busy) submit(operation) } },
                h('input', { autoFocus: true, required: true, value: name, disabled: busy, 'aria-label': t('fmName'),
                  placeholder: t(operation === 'mkdir' ? 'fmNewHint' : operation === 'rename' ? 'wsRename' : 'wsName'),
                  onChange: e => setName(e.target.value) }),
                h('button', { type: 'submit', className: 'sf-icon', disabled: busy || !name.trim(), 'aria-label': t('fmConfirm') }, icon('tick')),
                fmButton(t, 'cancel', 'close', () => setOperation(''), busy))
                : h('form', { className: 'sf-bar', onSubmit: e => { e.preventDefault(); if (!busy) search() } },
                  h('input', { value: query, type: 'search', disabled: busy, 'aria-label': t('wsSearch'), placeholder: t('wsSearch'),
                    onChange: e => { setQuery(e.target.value); if (!e.target.value) setHits(null) } }),
                  fmButton(t, 'wsSearchGo', 'search', search, busy)),
              busy && h('small', { role: 'status' }, t('loading')),
              hits && h('small', null, t(hits.partial ? 'wsPartial' : 'wsResult', { count: hits.scanned })),
              h('div', { className: 'sf-scroll' },
                hits ? hits.results.length ? hits.results.map(row => branch(row, 0, true)) : t('fmNone') : children('', 0))),
            file ? h(RemoteEditor, { key: file.key, guard, close: () => setFile(null),
              request: { ...file, id: root.id, alias: root.alias, path: joinRemote(root.remote, file.relative) },
              refresh: saved => {
                setFile(old => old && old.key === file.key ? { ...old, stamp: saved.stamp } : old)
                setHits(null)
                void work(signal => list(file.relative, signal))
              } })
              : h('section', { className: 'sf-empty' }, icon('file', 34), h('strong', null, t('wsLive')), t('wsPreview'), h('small', null, t('wsUse')))),
        h('div', { className: 'sf-hint' }, t('wsHint'))))
    }

    function FilesDialog(props) {
      const ref = useRef(null)
      useEffect(() => {
        const dialog = ref.current
        dialog.showModal()
        return () => dialog.close()
      }, [])
      return h('dialog', { ref, className: 'svf-dialog' + (props.picker ? ' svf-small' : ''),
        role: 'dialog', 'aria-modal': true, onKeyDown: event => event.stopPropagation(),
        'aria-label': useT()(props.picker ? 'fmAdd' : 'fm'), onCancel: e => { e.preventDefault(); props.close() } },
      h(FileManager, props))
    }

    const transfers = transferQueue()
    function FilesPage({ useRemoteAccess, createWorkspace, close }) {
      const allowed = useRemoteAccess?.('workspace/create')
      return h(FileManager, { queue: transfers, close, create: allowed ? createWorkspace : undefined })
    }

    function RemoteEnvironment({ sessionId, useWorkspaces, useVaultEnvironments, useRemoteAccess, createWorkspace, appendFolder }) {
      const project = useWorkspaces(snapshot => snapshot.items.find(row => row.sessionIds.includes(sessionId)))
      const environment = useVaultEnvironments(rows => rows.find(row => row.environmentId === project?.defaultEnvironmentId))
      const edit = useRemoteAccess('workspace/updateEnvironment')
      const create = useRemoteAccess('workspace/create')
      const paths = (environment?.resources ?? []).map(row => row.path)
      // A slot may stay mounted across session switches, even for identical
      // paths. Discard the previous dialog and cancel its pending requests.
      return h(RemoteEnvironmentRows, { key: JSON.stringify([sessionId, environment?.environmentId, paths]),
        environment, paths, edit, create, createWorkspace, appendFolder })
    }

    function RemoteEnvironmentRows({ environment, paths, edit, create, createWorkspace, appendFolder }) {
      const t = useT()
      const [dialog, setDialog] = useState(null)
      const [links, setLinks] = useState([])
      useEffect(() => {
        if (!paths.some(path => /[/\\]workspaces[/\\][a-f0-9-]{36}[/\\]/i.test(path))) return
        const controller = new AbortController()
        const normalize = path => path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
        const folders = new Set(paths.map(normalize))
        let version = 0, locked = false
        const refresh = async () => {
          const id = ++version
          const result = await call('remoteFolders', {}, t, controller.signal)
          if (controller.signal.aborted || id !== version) return
          setLinks(result.ok ? result.value.filter(row => folders.has(normalize(row.path))) : [])
        }
        void refresh()
        const timer = setInterval(async () => {
          const state = await call('lockState', {}, t, controller.signal)
          if (controller.signal.aborted || !state.ok || state.value.locked === locked) return
          locked = state.value.locked
          if (!locked) return refresh()
          version++
          setLinks([])
          setDialog(null)
        }, 3000)
        window.addEventListener('focus', refresh)
        return () => { controller.abort(); clearInterval(timer); window.removeEventListener('focus', refresh) }
      }, [])
      const row = (label, symbol, open, key) => h('div', { key, 'data-session-panel-row': '' },
        h('button', { type: 'button', 'data-row-part': 'body', title: label, onClick: open,
          style: { background: 'transparent', border: 0, padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer', textAlign: 'left' } },
        h('span', { 'data-row-part': 'icon' }, icon(symbol)),
        h('span', { 'data-row-part': 'content', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label)))
      return h(React.Fragment, null,
        links.map(link => row(link.alias + ' · ' + link.remote, 'cloudFolder', () => setDialog({ initial: link }), link.id)),
        (edit && environment || create) && row(t('fmAdd'), 'plus', () => setDialog({ picker: true, environment }), 'attach'),
        dialog?.initial && h(WorkspaceDialog, { initial: dialog.initial, close: () => setDialog(null) }),
        dialog?.picker && h(FilesDialog, { ...dialog, queue: transfers, close: () => setDialog(null),
          create: create ? createWorkspace : undefined,
          attach: edit && dialog.environment ? path => appendFolder(dialog.environment, path, t) : undefined }))
    }

    // The host's edit dialog owns the draft and its Save/Cancel buttons. Use its onPicked callback,
    // and forward the ordinary folder flow to the same directory.browser factory as the native outlet.
    function RemoteFolderFlow({ renderFactorySlot, open, busy, onPicked, onCancel, onError }) {
      const t = useT()
      const [picking, setPicking] = useState(false)
      useEffect(() => {
        if (open || busy || picking || !globalThis.document) return
        const list = document.querySelector('[data-project-folder]')?.parentElement
        const local = list?.nextElementSibling
        if (local?.tagName !== 'BUTTON' || local.disabled) return
        const button = document.createElement('button')
        button.type = 'button'
        button.className = local.className
        button.textContent = '+  ' + t('fmAdd')
        button.onclick = () => { if (!local.disabled) setPicking(true) }
        local.after(button)
        return () => button.remove()
      }, [open, busy, picking, t, onPicked])
      return h(React.Fragment, null,
        renderFactorySlot('directory.browser', { open, busy, onPicked, onCancel, onError }, { fallback: null }),
        picking && h(FilesDialog, { picker: true, attach: path => onPicked(path), close: () => setPicking(false) }))
    }

    function registerFiles(ctx, loc, locale) {
      const label = () => (locale ? locale.bind(NS)('fm') : fallbackT('fm'))
      const createWorkspace = async path => ctx.get('workspaces').create({ path })
      ctx.inject(['layout'], scope => {
        scope.effect(() => () => transfers.dispose(), 'ssh-vault: file transfers')
        scope.slots.inject('main', () => scope.slots.register({
          name: 'main', key: FILE_PANEL, ...loc,
          inject: () => ({ close: () => scope.layout.selectPanel(null),
            createWorkspace: scope.get('workspaces')?.create ? createWorkspace : undefined }),
        }, withLocale(FilesPage)))
        scope.slots.inject('sidebar.panellist', () => scope.slots.register({
          name: 'sidebar.panellist', id: FILE_PANEL, order: 15, label, ...loc,
        }, ({ size }) => icon('cloudFolder', size)))
      })
      ctx.inject(['workspaces'], scope => {
        const ws = scope.workspaces
        if (!ws?.environments || !ws?.list) return
        scope.slots.inject('conversation.session.panel.environment.row', () => scope.slots.register({
          name: 'conversation.session.panel.environment.row', id: FILE_PANEL, order: 5, ...loc,
          inject: () => ({
            hooks: { vaultEnvironments: ws.environments }, createWorkspace,
            appendFolder: async (base, path, t) => {
              const current = ws.environments.getSnapshot().find(row => row.environmentId === base.environmentId)
              if (!current || JSON.stringify(current.resources) !== JSON.stringify(base.resources)) throw new Error(t('fmStale'))
              if (current.resources.some(row => row.path === path)) throw new Error(t('fmExisting'))
              await ws.updateEnvironment(current.environmentId, [...current.resources, { kind: 'dir', path }])
            },
          }),
        }, withLocale(RemoteEnvironment)))
        const slot = 'workspace.dialogs.directoryFlow'
        const Flow = withLocale(RemoteFolderFlow)
        // Only accompany the stock directory picker. Do not displace another plugin's custom provider.
        if (!scope.slots.entries || !scope.slots.subscribe) return
        scope.slots.inject(slot, () => {
          let off, installing = false
          const update = () => {
            if (installing) return
            const entries = scope.slots.entries(slot)
            const standard = entries.some(entry => (entry.module ?? entry.registrant ?? '').includes('host-directory-picker-auto'))
            const custom = entries.some(entry => (entry.options.priority ?? 0) < 0 && entry.component !== Flow)
            installing = true
            try {
              if (standard && !custom && !off) off = scope.slots.register({ name: slot, priority: -1, ...loc }, Flow)
              if ((!standard || custom) && off) { off(); off = undefined }
            } finally { installing = false }
          }
          const unsubscribe = scope.slots.subscribe(slot, update)
          update()
          return () => { unsubscribe(); off?.() }
        })
      })
    }


    function SshVaultSettings() {
      const t = useT()
      // t 会随语言切换换引用；两个 useCallback 用 ref 取最新 t，保持依赖稳定——
      // 否则切一次语言就会重新拉列表、重测所有主机（串行 SSH，代价很高）。
      const tRef = useRef(t)
      tRef.current = t
      const [state, setState] = useState({
        status: 'loading', hosts: [], sites: [], error: '', keyMode: '', vaultDir: '', version: '', vmControl: null,
      })
      // 体检结果必须对应「当前配置 + 最新一次请求」：编辑保存后旧请求可能晚到。
      const hostsRef = useRef(state.hosts)
      hostsRef.current = state.hosts
      const hostConfigKeyRef = useRef('')
      const hostConfigEpoch = useRef(0)
      const healthRequest = useRef(new Map())
      const [form, setForm] = useState(null)
      const origin = useRef(null)
      const addButton = useRef(null)
      const addSiteButton = useRef(null)
      const openEditor = (record, button, site = false) => {
        origin.current = { button, site }
        setForm({ record, site })
      }
      useEffect(() => {
        if (form || !origin.current) return
        const { button, site } = origin.current
        const target = button.isConnected ? button : (site ? addSiteButton : addButton).current
        origin.current = null
        target?.focus({ preventScroll: true })
        target?.scrollIntoView({ block: 'nearest' })
      }, [form])
      const [query, setQuery] = useState('')
      const [tests, setTests] = useState({})
      /** 站点和主机可以同名，测试结果分开存。 */
      const [siteTests, setSiteTests] = useState({})
      /** 「重新检查」按钮的进行中状态。 */
      const [vmCheck, setVmCheck] = useState({ busy: false, error: '' })
      // 打开按钮的反馈必须留在按钮旁边：失败信息若只出现在页顶，点按钮的人看不到。
      const [openState, setOpenState] = useState({ status: 'idle', detail: '' })
      /** 每台主机的连通体检结果：alias -> { status, detail }。 */
      const [health, setHealth] = useState({})
      const [manage, setManage] = useState(null)
      const [showFilters, setShowFilters] = useState(false)
      const [filters, setFilters] = useState({})
      const [selected, setSelected] = useState(null)
      const [batchBusy, setBatchBusy] = useState(false)
      const [refreshing, setRefreshing] = useState(false)
      const [refreshId, setRefreshId] = useState(0)
      const [terminalAlias, setTerminalAlias] = useState(null)
      const needle = query.trim().toLowerCase()
      const filtered = state.hosts.filter((host) =>
        (!filters.status || (health[host.alias]?.status ?? 'idle') === filters.status)
        && (!filters.auth || host.authType === filters.auth)
        && (!filters.tag || host.tags.includes(filters.tag))
        && [host.alias, host.description, ...host.tags].some((value) => String(value ?? '').toLowerCase().includes(needle)))

      const load = useCallback(async () => {
        const result = await call('list', undefined, tRef.current)
        if (result.ok) {
          if (result.value.locked) {
            setForm(null)
            setTests({})
            setSiteTests({})
            setHealth({})
            setQuery('')
            setManage(null)
            setSelected(null)
            setShowFilters(false)
            setFilters({})
            setVmCheck({ busy: false, error: '' })
            setOpenState({ status: 'idle', detail: '' })
          }
          if (result.value.hosts.some((host) => host.manualProbe)) {
            setHealth((current) => {
              const next = { ...current }
              for (const host of result.value.hosts) if (host.manualProbe) delete next[host.alias]
              return next
            })
          }
          const nextHosts = result.value.hosts
          const nextKey = nextHosts.map((host) => `${host.alias}|${host.updatedAt}`).join(',')
          if (nextKey !== hostConfigKeyRef.current || result.value.locked === true) hostConfigEpoch.current++
          hostConfigKeyRef.current = nextKey
          hostsRef.current = nextHosts
          setState({
            status: 'ready',
            loadedAt: new Date().toTimeString().slice(0, 8),
            locked: result.value.locked === true,
            terminal: result.value.terminal === true,
            embeddedTerminal: result.value.embeddedTerminal === true,
            hosts: result.value.hosts,
            // `sites` 是后加的字段：老宿主进程不返回它时退回空数组，主机管理照旧。
            sites: Array.isArray(result.value.sites) ? result.value.sites : [],
            error: '',
            keyMode: result.value.keyMode,
            vaultDir: result.value.vaultDir,
            version: result.value.version ?? '',
            vmControl: result.value.vmControl ?? null,
          })
          return result.value
        } else {
          if (hostConfigKeyRef.current !== '') hostConfigEpoch.current++
          hostConfigKeyRef.current = ''
          hostsRef.current = []
          setState({
            status: 'ready', hosts: [], sites: [], error: result.error, keyMode: '', vaultDir: '', version: '', vmControl: null,
          })
        }
      }, [])

      /**
       * 重新探测虚拟机插件的兼容状态。
       *
       * 这条路径存在的意义就是「装完虚拟机插件不用重启」：Host 侧的状态有 TTL 缓存，
       * 这里带 `refresh: true` 强制重新读目录与清单。
       */
      const recheckVm = async () => {
        setVmCheck({ busy: true, error: '' })
        const result = await call('vmStatus', { refresh: true }, tRef.current)
        setVmCheck({ busy: false, error: result.ok ? '' : result.error })
        if (result.ok) setState((current) => ({ ...current, vmControl: result.value }))
      }

      useEffect(() => { load() }, [load])
      useEffect(() => {
        if (state.keyMode !== 'passphrase') return
        const timer = setInterval(async () => {
          const response = await call('lockState')
          if (response.ok && response.value.locked !== state.locked) load()
        }, 3000)
        return () => clearInterval(timer)
      }, [state.keyMode, state.locked, load])

      /**
       * 体检一台主机，同时更新卡片上的状态点。
       * @param host - 发起体检时的主机快照。
       * @param automatic - 初次载入列表时可复用已识别的系统。
       * @returns 归一化结果，供下方的详细结果区复用。
       */
      const measureHost = useCallback(async (host, automatic = false) => {
        const { alias, updatedAt } = host
        const epoch = hostConfigEpoch.current
        const token = (healthRequest.current.get(alias) ?? 0) + 1
        healthRequest.current.set(alias, token)
        const current = () => healthRequest.current.get(alias) === token && hostConfigEpoch.current === epoch
        const snapshot = hostsRef.current.find((item) => item.alias === alias)
        if (!snapshot || snapshot.updatedAt !== updatedAt || !current()) {
          return { ok: false, status: 'stale', detail: '', notes: [], stale: true }
        }
        setHealth((map) => ({ ...map, [alias]: { status: 'checking' } }))
        const result = await call('test', { alias, automatic }, tRef.current)
        const ok = result.ok === true && result.value.ok === true
        const detail = result.ok === true ? result.value.detail : result.error
        const notes = result.ok === true ? (result.value.notes ?? []) : []
        const detectedOs = ok && result.value.detectedOs
        const sameConfig = hostsRef.current.some((item) => item.alias === alias && item.updatedAt === updatedAt)
        const fresh = current() && sameConfig
        // 不变更 updatedAt，避免因更新图标而再次触发整批体检。失败、旧配置或旧请求不写状态。
        if (fresh && detectedOs && (detectedOs.icon !== host.detectedOs?.icon || detectedOs.prettyName !== host.detectedOs?.prettyName)) {
          setState((currentState) => {
            if (!current()) return currentState
            return { ...currentState, hosts: currentState.hosts.map((item) =>
              item.alias === alias && item.updatedAt === updatedAt ? { ...item, detectedOs } : item) }
          })
        }
        if (fresh) {
          setHealth((map) => {
            if (!current()) return map
            return { ...map, [alias]: { status: ok ? 'ok' : 'fail', detail } }
          })
        }
        return { ok, status: ok ? 'ok' : 'fail', detail, notes, ...(fresh ? {} : { stale: true }) }
      }, [])

      // 卡片一出现就各自体检一次。串行执行：同时开一批 SSH 连接对远端不友好，而且
      // 一台不通的主机（Host 侧给了 15 秒超时）会让并发的其余连接一起挤在超时上。
      //
      // 依赖里带 updatedAt：编辑连接改的是地址/端口/凭据，别名并不变。只看别名的话
      // 保存后不会重测，旧的红点就一直留在那里。
      const aliasKey = state.hosts.map((host) => `${host.alias}|${host.updatedAt}`).join(',')
      const batchId = useRef(0)
      const lastRefresh = useRef(0)
      useEffect(() => {
        batchId.current++
        setBatchBusy(false)
        if (state.status !== 'ready' || state.hosts.length === 0) return undefined
        const automatic = lastRefresh.current === refreshId
        lastRefresh.current = refreshId
        let cancelled = false
        const run = async () => {
          for (const host of state.hosts) {
            if (cancelled) return
            if (!host.manualProbe) await measureHost(host, automatic)
            if (cancelled) return
          }
        }
        run()
        return () => { cancelled = true; batchId.current++ }
        // 用 aliasKey 而不是 state.hosts：数组引用每次渲染都变，会变成无限重测。
      }, [aliasKey, state.status, refreshId, measureHost])

      const checking = state.hosts.some((host) => health[host.alias]?.status === 'checking')
      const refresh = async () => {
        setRefreshing(true)
        await load()
        setRefreshId((value) => value + 1)
        setRefreshing(false)
      }

      // 多选仅对当前可见且可自动体检的主机生效，切换列表或锁库后停止余下的任务。
      const eligible = filtered.filter((host) => !host.manualProbe).map((host) => host.alias)
      const targets = selected ? eligible.filter((alias) => selected.includes(alias)) : []
      const testSelected = async () => {
        const id = ++batchId.current
        setBatchBusy(true)
        for (const host of filtered.filter((item) => targets.includes(item.alias))) {
          if (batchId.current !== id) return
          await measureHost(host)
        }
        if (batchId.current === id) setBatchBusy(false)
      }

      const runTest = async (host) => {
        const { alias } = host
        setTests((map) => ({ ...map, [alias]: { status: 'running' } }))
        // 手动测试也必须走 measureHost：否则测试成功了，卡片上的点还停在红色。
        const entry = await measureHost(host)
        if (entry.stale) return
        setTests((map) => ({ ...map, [alias]: { status: entry.status, detail: entry.detail, notes: entry.notes } }))
      }

      const removeHost = async (alias) => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function'
          && !window.confirm(t('confirmRemove').replace('{alias}', alias))) return
        const result = await call('remove', { alias }, t)
        if (!result.ok) {
          setState((s) => ({ ...s, error: result.error }))
          return
        }
        await load()
      }

      // —— FTP 站点：与主机分区完全独立的一套状态与动作 ——
      //
      // 站点的体检**不自动跑**：每次都要真连一次 FTP 服务器（含 TLS 握手），给一堆站点
      // 自动体检既慢又会在服务器上留下登录记录。这里只提供手动「测试连接」。
      const runSiteTest = async (alias) => {
        setSiteTests((map) => ({ ...map, [alias]: { status: 'running' } }))
        const result = await call('testSite', { alias }, tRef.current)
        if (!result.ok) {
          setSiteTests((map) => ({ ...map, [alias]: { status: 'fail', detail: result.error, notes: [] } }))
          return
        }
        const value = result.value ?? {}
        setSiteTests((map) => ({
          ...map,
          [alias]: {
            status: value.ok === true ? 'ok' : 'fail',
            detail: typeof value.detail === 'string' ? value.detail : '',
            notes: Array.isArray(value.notes) ? value.notes : [],
          },
        }))
      }

      const removeSite = async (alias) => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function'
          && !window.confirm(t('siteConfirmRemove').replace('{alias}', alias))) return
        const result = await call('removeSite', { alias }, t)
        if (!result.ok) {
          setState((s) => ({ ...s, error: result.error }))
          return
        }
        await load()
      }

      const openVault = async () => {
        setOpenState({ status: 'working', detail: '' })
        const result = await call('openVault', undefined, t)
        setOpenState(result.ok ? { status: 'ok', detail: '' } : { status: 'fail', detail: result.error })
      }

      const footer = h('div', { className: 'sv-bar sv-footer' },
        h('span', { className: 'sv-grow', style: S.label },
          state.loadedAt ? `${t('updatedAt')} ${state.loadedAt}` : null),
        ...PROJECT_LINKS.map(([name, href]) => h('a', {
          key: name, href, title: href, target: '_blank', rel: 'noopener noreferrer', className: 'sv-btn',
        }, name, icon('external', 13))))

      if (state.locked) return h('div', { className: SCOPE, style: S.page },
        h('style', null, CSS), h('h3', { style: S.h }, t('heading')),
        h(VaultControls, { key: 'unlock', state, reload: load }), footer)

      const ready = state.status === 'ready'
      const header = h('div', { className: 'sv-bar' },
        h('div', { className: 'sv-grow' },
          h('h3', { style: S.h, title: t('intro') }, t('heading')),
          ready && !state.error && h('div', { style: S.metaRow },
            t('total', { count: state.hosts.length }),
            h('span', { className: 'sv-bar', style: { color: C.ok } },
              h('span', { style: { ...S.dot, background: C.ok } }),
              t('reachable', { count: state.hosts.filter((host) => health[host.alias]?.status === 'ok').length })))),
        h('button', { className: 'sv-btn sv-icon', title: t('refresh'), 'aria-label': t('refresh'),
          disabled: !ready || refreshing || checking || batchBusy, onClick: refresh }, icon('refresh')),
        h('button', { className: 'sv-btn sv-icon', title: t('manage'), 'aria-label': t('manage'),
          'aria-expanded': !!manage, onClick: () => setManage(manage ? null : 'systemInfo') }, icon('settings')),
        h('button', {
          className: 'sv-btn sv-add', 'data-variant': 'primary', style: S.primary,
          ref: addButton, title: t('add'), 'aria-label': t('add'), disabled: !ready || !!state.error,
          onClick: (event) => openEditor(null, event.currentTarget),
        }, icon('plus'), h('span', { className: 'sv-label' }, t('add'))))

      const protection = state.keyMode === 'dpapi' ? 'DPAPI'
        : state.keyMode === 'passphrase' ? t('master')
          : state.keyMode === 'file' ? t('keyFile') : state.keyMode
      const vm = state.vmControl
      const infoRow = (label, value, action) => h('div', { className: 'sv-info-row' },
        h('span', { style: S.label }, t(label)), h('span', null, value), action)
      const systemInfo = h('div', { className: 'sv-info', hidden: manage !== 'systemInfo' },
        state.version ? infoRow('version', `dsh-ssh-vault v${state.version}`) : null,
        protection ? infoRow('keyMode', protection) : null,
        state.vaultDir ? infoRow('vaultDir', state.vaultDir,
          h('button', { style: S.button, disabled: openState.status === 'working', onClick: openVault },
            openState.status === 'working' ? t('openWorking') : t('openVault'))) : null,
        openState.status === 'ok' ? h('span', { role: 'status', style: S.okText }, t('openDone')) : null,
        openState.status === 'fail' ? h('span', { role: 'alert', style: S.badText }, openState.detail) : null,
        vm ? infoRow('vmCompat',
          h('span', { title: vm.message }, vmCompatText(vm, t)),
          h('button', { style: S.button, disabled: vmCheck.busy, onClick: recheckVm },
            vmCheck.busy ? t('vmCompatChecking') : t('vmCompatRecheck'))) : null,
        vmCheck.error ? h('span', { role: 'alert', style: S.badText }, vmCheck.error) : null)

      const filterCount = Object.values(filters).filter(Boolean).length
      const filterSelect = (key, title, options, label = (value) => value) => h('select', {
        style: S.input, 'aria-label': t(title), value: filters[key] || '',
        onChange: (e) => setFilters({ ...filters, [key]: e.target.value }),
      }, h('option', { value: '' }, t(title)),
      ...[...new Set(options)].map((value) => h('option', { key: value, value }, label(value))))
      const toolbar = h('div', null,
        h('div', { className: 'sv-bar sv-toolbar' },
          h('label', { className: 'sv-bar sv-grow sv-search' }, icon('search'),
            h('input', { type: 'search', value: query, placeholder: t('quickSearch'), title: t('search'),
              'aria-label': t('search'), onChange: (e) => setQuery(e.target.value) })),
          h('button', { className: 'sv-btn' + (filterCount ? ' sv-filtered' : ''), title: t('filters'),
            'aria-label': t('filters'), 'aria-expanded': showFilters, onClick: () => setShowFilters(!showFilters) },
          icon('filter'), h('span', { className: 'sv-label' }, t('filters')), filterCount || null),
          h('button', { className: 'sv-btn', disabled: batchBusy, 'aria-pressed': !!selected,
            title: t(selected ? 'done' : 'multi'), 'aria-label': t(selected ? 'done' : 'multi'),
            onClick: () => setSelected(selected ? null : []) },
          icon(selected ? 'close' : 'select'), h('span', { className: 'sv-label' }, t(selected ? 'done' : 'multi')))),
        showFilters && h('div', { className: 'sv-filters' },
          filterSelect('status', 'allStatuses', Object.keys(HEALTH_DOT), t),
          filterSelect('auth', 'allAuth', state.hosts.map((host) => host.authType),
            (value) => externalAuth[value] || (value === 'key' ? t('authKey') : value === 'agent' ? 'SSH Agent' : t('authPassword'))),
          filterSelect('tag', 'allTags', state.hosts.flatMap((host) => host.tags)),
          h('button', { style: S.button, onClick: () => setFilters({}) }, t('reset'))),
        selected && h('div', { style: { ...S.row, ...S.label, marginTop: 10 } },
          h('label', { style: S.row },
            h('input', { type: 'checkbox', disabled: batchBusy || !eligible.length,
              checked: !!eligible.length && targets.length === eligible.length,
              onChange: (e) => setSelected(e.target.checked ? eligible : []) }), t('selectAll')),
          h('span', { className: 'sv-grow' }, t('selected', { count: targets.length })),
          h('button', { style: S.button, disabled: checking || batchBusy || !targets.length, onClick: testSelected },
            batchBusy ? t('testing') : t('testSelected'))))

      const saved = async (alias) => {
        const clearTest = form.site ? setSiteTests : setTests
        clearTest((current) => {
          const next = { ...current }
          delete next[alias]
          if (form.record) delete next[form.record.alias]
          return next
        })
        // 更新列表后由 aliasKey 触发体检，仍然跳过仅手动测试的主机。
        await load()
        setForm(null)
      }

      const sitesSection = h('section', { key: 'sites-section', style: S.section, 'aria-label': t('sitesTitle') },
        h('div', { style: S.sectionHead },
          h('h4', { style: S.sectionTitle, title: t('sitesIntro') }, t('sitesTitle')),
          h('button', { ref: addSiteButton, style: S.button, disabled: !ready || !!state.error,
            onClick: (event) => openEditor(null, event.currentTarget, true) },
            icon('plus'), t('addSite'))),
        ready && !state.error && !state.sites.length
          ? h('div', { style: S.label }, t('sitesEmpty')) : null,
        state.sites.length ? h('div', { className: 'sv-list' }, state.sites.map((site) =>
          h(ConnectionRow, {
            key: site.alias, site, test: siteTests[site.alias],
            reload: load,
            onTest: () => runSiteTest(site.alias),
            onEdit: (button) => openEditor(site, button, true),
            onRemove: () => removeSite(site.alias),
          }))) : null)

      const management = h('div', { className: 'sv-panels', hidden: !manage },
        h('div', { style: S.row },
          ...['systemInfo', 'vaultTools'].map((tab) => h('button', {
            className: 'sv-btn sv-tab', key: tab, 'aria-pressed': manage === tab, onClick: () => setManage(tab),
          }, t(tab)))),
        systemInfo,
        h('div', { className: 'sv-tools', hidden: manage !== 'vaultTools' },
          ready && !state.error ? h(VaultControls, { key: 'backup', state, reload: load }) : null,
          ready && !state.error ? h(AuditPanel, { key: 'audit-panel' }) : null,
          h(DiagnosticsCard, { key: 'diagnostics-card' })))

      const openTerminal = async (alias, interactiveAuth) => {
        if (!window.confirm(t('terminalPrompt') + '\n' + alias)) return
        const response = await call('terminal', { alias, confirm: true, interactiveAuth }, t)
        if (!response.ok) setState((current) => ({ ...current, error: response.error }))
      }

      const hostList = filtered.length ? h('div', { className: 'sv-list' }, filtered.map((host) =>
        h(ConnectionRow, {
          key: host.alias, host, health: health[host.alias], test: tests[host.alias],
          reload: load,
          choice: selected ? {
            checked: targets.includes(host.alias), disabled: batchBusy || !!host.manualProbe,
            onChange: () => setSelected(targets.includes(host.alias)
              ? targets.filter((alias) => alias !== host.alias) : [...targets, host.alias]),
          } : null,
          onTest: () => runTest(host),
          onEdit: (button) => openEditor(host, button),
          onRemove: () => removeHost(host.alias),
          actions: h(React.Fragment, null,
            state.embeddedTerminal && h('button', { type: 'button', className: 'sv-btn', onClick: () => setTerminalAlias(host.alias) },
              icon('ssh'), t('ptyTitle')),
            state.terminal && [false, true].map((interactiveAuth) =>
            h('button', { key: String(interactiveAuth), className: 'sv-btn', onClick: () => openTerminal(host.alias, interactiveAuth) },
              icon('ssh'), t(interactiveAuth ? 'interactiveAuth' : 'openTerminal')))),
        }))) : null

      // 编辑期间保留列表和筛选，但不显示它们，也不让 Tab 进入。
      const entries = form?.site ? state.sites : state.hosts
      return h('div', { className: SCOPE, style: S.page },
        h('style', { key: 'scope-style' }, CSS),
        terminalAlias && h(TerminalDialog, { alias: terminalAlias, close: () => setTerminalAlias(null) }),
        form && h(ConnectionEditor, {
          record: form.record && (entries.find((entry) => entry.alias === form.record.alias) ?? form.record),
          site: form.site, entries,
          reload: load, onDone: saved, onCancel: () => setForm(null),
        }),
        h('div', { className: 'sv-browse', hidden: !!form },
          header, management, toolbar,
          state.hosts.length && !filtered.length ? h('span', { style: S.label }, t('noMatches')) : null,
          state.error.length > 0 ? h('div', { role: 'alert', style: S.error }, state.error) : null,
          state.status === 'loading' ? h('div', { style: S.label }, t('loading'))
            : !state.hosts.length && !state.error ? h('div', { style: S.label }, t('empty')) : hostList,
          sitesSection, footer))
    }

    // —— SSH 工具的对话内终端视图 ——
    //
    // 注册点是 `tool.call.toolview`：按**工具名**分发，所以我们只影响自己注册的五个工具，
    // 不覆盖任何内置 UI（ssh_run / ssh_probe / ssh_transfer / ssh_tunnel / ftp 都不在已占用列表里）。
    // 内置 bash 工具在同一槽位用的是宿主的 TerminalBlock；纯 JS 客户端拿不到宿主包
    // （builtins 只有 ctx / React / host / styles / console），所以这里自绘一个可滚动终端。

    /**
     * 从工具节点里取出这次调用的形状。
     *
     * 运行中时节点本身就是 call；已结算时挂在 `block.call` 上，结果在 `block.content`。
     *
     * @param block - 工具节点。
     * @returns 归一化的调用视图，或 null（交给通用行）。
     */
    function sshCallOf(block) {
      if (block === null || typeof block !== 'object') return null
      const settled = Object.prototype.hasOwnProperty.call(block, 'kind')
      const call = settled ? block.call : block
      if (call === null || typeof call !== 'object') return null
      let args = {}
      try {
        const parsed = JSON.parse(call.argsRaw)
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed
      } catch {
        args = {}
      }
      return {
        settled,
        name: typeof call.name === 'string' ? call.name : '',
        args,
        text: settled ? resultTextOf(block, call.name) : '',
        isError: block.isError === true,
      }
    }

    /**
     * 只处理卡片的展示副本。工具原文（包括诊断）仍完整保留给智能体。
     * @param block - 已结算的工具节点。
     * @param name - 工具名称。
     * @returns 输出文本。
     */
    function resultTextOf(block, name) {
      const content = block.content
      if (!Array.isArray(content) || content.length !== 1) return ''
      const only = content[0]
      if (only === null || typeof only !== 'object' || only.type !== 'text' || typeof only.text !== 'string') return ''
      const fenced = /^```[a-z]*\n([\s\S]*?)\n```$/.exec(only.text)
      const text = fenced === null ? only.text : fenced[1]
      if (text.includes('\n[ssh-vault diagnostics]\n')) {
        return text.replace(/\n\[ssh-vault diagnostics\](?:\n  [^\n]*)+\n\[\/ssh-vault diagnostics\](?=\n|$)/g, '')
      }
      // 旧版失败结果总在状态行后附上同一段 POSIX shell 说明。按主机分开，
      // 只隐藏带该说明的尾部，避免把命令自己输出的错误或下台主机一起裁掉。
      if ((name !== 'ssh_run' && name !== 'ssh_probe') || !text.includes('POSIX shell')) return text
      return text.split(/(?=\n── [^\n]+ \[(?:ok|failed)\] ──\n|\n\[exit code: 1\]$)/).map((part) => {
        const lines = part.split('\n')
        const interrupted = part.includes('⚠')
        const status = lines.findLastIndex((line) => /^\[(?:exit code: -?\d+|killed by signal: [^\]]+)\]$/.test(line)
          || (interrupted && /^\[[^\]]+\]$/.test(line) && line !== '[stderr]'))
        if (status < 0 || !lines.slice(status + 1).some((line) =>
          line.includes('POSIX shell') && line.includes('argv') && line.includes('stdin'))) return part
        return lines.slice(0, status + 1).join('\n')
      }).join('')
    }

    /**
     * 终端标题行：优先显示实际命令，其余工具给出一行等价描述。
     * @param call - 归一化的调用视图。
     * @returns 标题文本。
     */
    function sshHeadlineOf(call) {
      if (call.name === 'ssh_run' && call.args.detach_status) return `detach_status ${call.args.detach_status}`
      if (call.name === 'ssh_run' && typeof call.args.script === 'string') return call.args.script
      if (typeof call.args.command === 'string' && call.args.command.trim().length > 0) return call.args.command
      if (call.name === 'ssh_probe') return `ssh_probe ${String(call.args.host ?? call.args.hosts?.join(', ') ?? call.args.tag ?? '')}`
      if (call.name === 'ssh_tunnel') {
        const action = String(call.args.action ?? 'list')
        const host = typeof call.args.host === 'string' ? ` ${call.args.host}` : ''
        const forwards = Array.isArray(call.args.forwards) ? ` ${call.args.forwards.join(' ')}` : ''
        return `ssh_tunnel ${action}${host}${forwards}`
      }
      if (call.name === 'ssh_transfer') {
        const arrow = call.args.direction === 'bidirectional' ? '↔' : call.args.direction === 'upload' ? '→' : '←'
        const method = call.args.method === 'rsync'
          ? 'rsync' + (call.args.dry_run ? ' --dry-run' : '') + (call.args.delete_extra ? ' --delete-after' : '')
          : call.args.resume ? 'sftp' : 'scp'
        return `${method} ${String(call.args.local ?? '')} ${arrow} ${String(call.args.remote ?? '')}`
      }
      if (call.name === 'ftp') {
        const action = String(call.args.action ?? 'list')
        // 上传下载把方向也带上：同一个终端卡片里「传了什么到哪」比只看动作名有用得多。
        if (action === 'upload' || action === 'download') {
          const arrow = action === 'upload' ? '→' : '←'
          const local = String(call.args.local ?? '')
          const remote = String(call.args.path ?? call.args.to ?? '')
          const batch = Array.isArray(call.args.files) ? ` (${call.args.files.length} files)` : ''
          return `ftp ${action} ${local} ${arrow} ${remote}${batch}`.trim()
        }
        return `ftp ${action} ${String(call.args.path ?? '')}`.trim()
      }
      return call.name
    }

    /**
     * 把输出拆成正文与退出状态。
     *
     * 标记约定与 Host 侧渲染一致：`[exit code: N]` / `[killed by signal: X]`。退出码要从
     * 正文里摘掉。取最后一条，保留各主机和命令本身输出的同形文本。
     *
     * @param text - 工具结果文本。
     * @returns 去掉标记的正文，以及退出码或终止信号。
     */
    function splitTerminalStatus(text) {
      const matches = text.matchAll(/\n\[(?:killed by signal: ([^\]\n]+)|exit code: (-?\d+))\](?=\n|$)/g)
      let last
      for (const match of matches) last = match
      if (!last) return { body: text.replace(/\n+$/, ''), exitCode: 0 }
      const body = (text.slice(0, last.index) + text.slice(last.index + last[0].length)).replace(/\n+$/, '')
      return last[1] ? { body, signal: last[1] } : { body, exitCode: Number(last[2]) }
    }

    const MONO = 'ui-monospace, SFMono-Regular, Consolas, "Courier New", monospace'
    const T = {
      card: {
        border: `0.5px solid ${C.border}`, borderRadius: C.radiusMd, overflow: 'hidden',
        // 中性半透明底：深色主题下变深、浅色主题下是淡灰，文字始终走 label-primary 保证对比。
        background: 'rgba(0,0,0,0.14)',
      },
      head: {
        display: 'flex', alignItems: 'center', gap: '8px', padding: '5px 10px',
        borderBottom: `0.5px solid ${C.borderSubtle}`, color: C.textDim,
        fontFamily: MONO, fontSize: '11.5px', lineHeight: 1.5,
      },
      dot: { width: '7px', height: '7px', borderRadius: '50%', flex: 'none', background: C.textDim },
      dotOk: { width: '7px', height: '7px', borderRadius: '50%', flex: 'none', background: C.ok },
      dotRunning: { width: '7px', height: '7px', borderRadius: '50%', flex: 'none', background: 'var(--dsw-alias-state-business-primary, #4f7cff)' },
      dotError: { width: '7px', height: '7px', borderRadius: '50%', flex: 'none', background: C.bad },
      headText: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: C.text },
      pre: {
        margin: 0, padding: '8px 10px', maxHeight: '320px', overflow: 'auto',
        fontFamily: MONO, fontSize: '12px', lineHeight: 1.55,
        color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
      },
      empty: { padding: '8px 10px', color: C.textDim, fontSize: '11.5px', fontFamily: MONO },
      statusBadge: {
        marginLeft: 'auto', flex: 'none', padding: '0 6px', borderRadius: '999px',
        border: `0.5px solid ${C.border}`, fontSize: '10.5px', color: C.textDim,
      },
      /** 居中的段名徽章：绝对定位到标题栏正中，不受左右两项的宽度影响。 */
      badgeCentered: {
        position: 'absolute', left: '50%', transform: 'translateX(-50%)',
        flex: 'none', padding: '0 6px', borderRadius: '999px',
        border: `0.5px solid ${C.border}`, fontSize: '10.5px', color: C.textDim,
      },
    }

    /**
     * 对话里的 SSH 终端行：标题显示命令与主机，下面是一个可滚动的输出区。
     * @param props - toolview 运行时注入的阶段数据。
     * @returns 终端视图。
     */
    const callProgress = (callId, version) => call('progress', { callId, version })

    function SshTerminalRow(props) {
      const t = useT()
      const call = sshCallOf(props?.block)
      const callId = props?.callId ?? props?.block?.callId
      const stream = call && !call.settled && ['ssh_run', 'ssh_probe', 'ssh_transfer', 'ftp'].includes(call.name || props.toolName) ? callId : null
      const [preview, setPreview] = useState(null)
      const output = useRef(null)
      useEffect(() => {
        if (!stream) return
        let stopped = false
        let timer
        let version = 0
        const poll = async () => {
          const response = await callProgress(stream, version)
          if (stopped || !response.ok) return
          if (response.value?.text !== undefined) {
            version = response.value.version
            setPreview({ id: stream, text: response.value.text })
          }
          timer = setTimeout(poll, response.value?.active ? 350 : 1000)
        }
        poll()
        return () => { stopped = true; clearTimeout(timer) }
      }, [stream])
      useEffect(() => {
        if (stream && output.current) output.current.scrollTop = output.current.scrollHeight
      }, [preview, stream])
      if (call === null) return null
      const running = !call.settled
      // `ftp` 工具的站点参数叫 `site`，SSH 工具叫 `host`：两者都是「这次调用针对哪台机器」。
      const host = typeof call.args.host === 'string'
        ? call.args.host
        : (call.args.hosts?.join(', ') ?? call.args.tag ?? call.args.site ?? '')
      const headline = sshHeadlineOf(call)
      const label = host === '' ? headline : `${host} · ${headline}`
      const status = splitTerminalStatus(call.text)
      // 非零退出码不算错误返回（工具按约定不抛错），但状态点必须反映它，否则失败看起来是成功的。
      const failed = call.isError || status.signal !== undefined
        || (status.exitCode !== undefined && status.exitCode !== 0)
      const badge = status.signal !== undefined
        ? status.signal
        : status.exitCode !== undefined && status.exitCode !== 0 ? `exit ${status.exitCode}` : null
      const body = running && preview?.id === stream && stream ? preview.text : status.body
      return h('div', { style: T.card },
        h('div', { style: T.head },
          h('span', { style: failed ? T.dotError : running ? T.dotRunning : T.dot, 'aria-hidden': true }),
          h('span', { style: T.headText, title: label }, label),
          badge !== null ? h('span', { style: T.statusBadge }, badge) : null),
        body.length > 0
          ? h('pre', { style: T.pre, ref: output }, body)
          : h('div', { style: T.empty }, running ? t('running') : t('noOutput')))
    }

    /** 与 Host 侧约定的分节标记：`─── 连接状态:ok ───` / `─── 命令执行:fail ───`。 */
    const SECTION_RE = /^─── (.+?):(ok|fail) ───$/

    /**
     * 把 `/hosts` 的输出按分节标记拆开。
     * @param text - 命令结果文本。
     * @returns 各段：标题、该段是否失败、正文。
     */
    function splitSections(text) {
      const sections = []
      let current = null
      for (const line of text.split('\n')) {
        const match = SECTION_RE.exec(line)
        if (match !== null) {
          current = { title: match[1], failed: match[2] === 'fail', lines: [] }
          sections.push(current)
          continue
        }
        if (current !== null) current.lines.push(line)
      }
      return sections.map((section) => ({ ...section, body: section.lines.join('\n').trim() }))
    }

    /**
     * 对话里 `/hosts` 命令行的终端视图。
     *
     * 通用命令行卡片会把结果塞进一个无样式的 `<pre>` 并默认折叠，和 `ssh_run` 的终端卡片
     * 完全不像两种东西。命令名的渲染槽位目前是空的，所以直接接管，复用同一套卡片样式。
     *
     * 每个分段渲染成一张独立卡片、**各自**亮灯：连接状态只看探测结果，命令执行只看命令的
     * 退出状态。早先两张卡共用整条命令的成败标志，命令一失败连通的卡片也跟着变红。
     *
     * @param props - 命令行注入的节点；`node` 就是这次命令的生命周期数据。
     * @returns 终端视图。
     */
    function HostsCommandRow(props) {
      const t = useT()
      const node = props?.node
      const outcome = node?.outcome
      const running = outcome === null || outcome === undefined
      const text = typeof outcome?.text === 'string' ? outcome.text : ''
      const name = typeof node?.name === 'string' && node.name.length > 0 ? node.name : 'hosts'
      const sections = splitSections(text)
      if (sections.length === 0) {
        // 运行中或整条命令报错时没有分节标记，退回单卡片。
        return h('div', { style: T.card },
          h('div', { style: T.head },
            h('span', { style: running ? T.dotRunning : T.dotError, 'aria-hidden': true }),
            h('span', { style: T.headText }, `/${name}`)),
          text.length > 0
            ? h('pre', { style: T.pre }, text)
            : h('div', { style: T.empty }, running ? t('running') : t('noOutput')))
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
        ...sections.map((section, index) => h('div', { key: index, style: T.card },
          // 段名居中：它是这张卡的身份，不该和右侧的「有失败」挤在同一条对齐线上。
          h('div', { style: { ...T.head, position: 'relative' } },
            h('span', {
              style: section.failed ? T.dotError : running ? T.dotRunning : T.dotOk,
              'aria-hidden': true,
            }),
            h('span', { style: T.headText }, index === 0 ? `/${name}` : section.title),
            index === 0 ? h('span', { style: T.badgeCentered }, section.title) : null,
            section.failed ? h('span', { style: T.statusBadge }, t('anyFailed')) : null),
          section.body.length > 0
            ? h('pre', { style: T.pre }, section.body)
            : h('div', { style: T.empty }, running ? t('running') : t('noOutput')))))
    }

    /**
     * 从宿主 Chat 目标快照里取出 `/hosts` 的命令节点。
     *
     * DSH 的 Chat 视图有一个约定：**整段记录只有命令节点时它不算「活跃视图」**
     * （`chatViewDefinition.isActive` 要求至少有一个非 command 节点）。于是新建会话里
     * 先跑 `/hosts` 的结果既不在对话区显示，也不会自动展开——用户看起来就是「回车没反应」，
     * 直到发出第一条消息，命令卡片才作为历史出现在顶部。
     *
     * 这个函数把那些命令节点找出来，交给下面的 dock 面板在「首条消息之前」代为显示。
     *
     * @param snapshot - Chat 目标快照 `{ order, nodes }`；尚未激活时为 undefined。
     * @returns `/hosts` 的命令数据数组（按时间顺序）；快照不可读时为 null。
     */
    function hostsCommandNodesOf(snapshot) {
      if (snapshot === undefined || snapshot === null || !Array.isArray(snapshot.order)) return null
      const nodes = snapshot.nodes
      if (nodes === undefined || typeof nodes.get !== 'function') return null
      const commands = []
      for (const key of snapshot.order) {
        const node = nodes.get(key)
        if (node?.kind === 'command' && node.data?.name === 'hosts') commands.push(node.data)
      }
      return commands
    }

    /**
     * Chat 视图是否已经有非命令内容。
     * @param snapshot - Chat 目标快照。
     * @returns 有普通消息（对话区会自己渲染）时为 true。
     */
    function chatHasTranscript(snapshot) {
      if (snapshot === undefined || snapshot === null || !Array.isArray(snapshot.order)) return false
      const nodes = snapshot.nodes
      if (nodes === undefined || typeof nodes.get !== 'function') return false
      return snapshot.order.some((key) => nodes.get(key)?.kind !== 'command')
    }

    /**
     * 首条消息之前的 `/hosts` 结果面板。
     *
     * 宿主只会在「有非命令节点」时才把 Chat 视图当作活跃视图，所以新会话里单独跑 `/hosts`
     * 的结果默认不可见。这里把这些命令节点渲染在输入框上方的 dock 里：运行中立刻能看到
     * 「执行中…」，结果出来就地显示；一旦发出第一条消息，对话区接管，本面板返回 null，
     * 不会重复显示。
     *
     * @param props - 注入的两个 hook 与 locale 的 t。
     * @returns dock 卡片，或 null（不该显示时）。
     */
    function HostsResultDock(props) {
      const t = useT()
      const session = props.useSshHostsSession((snapshot) => snapshot)
      const chat = props.useSshHostsChat((snapshot) => snapshot)
      const commands = hostsCommandNodesOf(chat)
      if (session?.blank !== true || chatHasTranscript(chat) || commands === null || commands.length === 0) return null
      return h('div', {
        style: { display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '38vh', overflowY: 'auto' },
        'data-ssh-vault-hosts-dock': '',
      },
      h('div', { style: { color: C.textDim, fontSize: '11px' } }, t('dockHint')),
      ...commands.map((command, index) => h(HostsCommandRow, {
        key: `hosts-${command.commandId ?? command.seq ?? index}`,
        node: command,
      })))
    }

    return {
      // locale 是可选的：这里只声明 slots，locale 用 ctx.get('locale') 做可选查找，
      // 没有它的老宿主照样能加载（文案退回 fallbackT）。
      inject: ['slots'],
      apply(ctx) {
        const locale = ctx.get('locale')
        if (locale !== undefined) {
          // 字典随插件卸载一并撤销；语言切换时宿主按 revision 重渲染带 locale 的 slot。
          ctx.effect(() => locale.register(NS, { zh: DICT.zh, en: DICT.en }), 'ssh-vault: dictionaries')
        }
        const loc = locale === undefined ? {} : { locale: NS }
        // The VM page receives this editor and a link summary, never its draft.
        try {
          ctx.provide?.('sshVaultVmEditor', {
            version: 1,
            Create({ vm, entries, onDone, onCancel }) {
              const t = locale?.bind(NS) ?? fallbackT
              return h(LocaleContext.Provider, { value: t }, h('div', { className: SCOPE, style: S.page },
                h('style', null, CSS), h('div', { className: 'sv-editor' },
                  h(ConnectionForm, { vm, entries, onDone, onCancel, title: t('vmCreate') }))))
            },
          })
        } catch { /* optional service on older hosts */ }
        registerFiles(ctx, loc, locale)
        // 设置导航项的文字在宿主列表快照里求值，locale revision 变化时会被重新调用。
        const label = () => (locale === undefined ? fallbackT('sectionTitle') : locale.bind(NS)('sectionTitle'))
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: NS,
          order: 20,
          label,
          ...loc,
        }, withLocale(SshVaultSettings)))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: NS,
        }, SshSettingsIcon))
        // SSH 工具的对话内终端：按工具名分发，只占我们自己的三个名字。
        ctx.slots.inject('tool.call.toolview', function* () {
          for (const key of ['ssh_run', 'ssh_probe', 'ssh_transfer', 'ssh_tunnel', 'ftp']) {
            yield ctx.slots.register({ name: 'tool.call.toolview', key, ...loc }, withLocale(SshTerminalRow))
          }
        })
        // `/hosts` 命令自己的行：让它的输出也呈终端样式，而不是通用的折叠 <pre>。
        ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
          name: 'conversation.chat.commandview',
          key: 'hosts',
          ...loc,
        }, withLocale(HostsCommandRow)))

        // 新会话里「只有命令、还没有任何消息」时，宿主不把 Chat 视图当活跃视图，
        // `/hosts` 结果因此不可见。把它渲染到输入框上方的 dock 里补上这个空档。
        // sessions / uiConversation 用 ctx.inject 等它们就绪（它们可能比本插件晚加载）；
        // 老宿主没有这两个服务时回调永不触发，插件其余部分照常工作。
        const EMPTY_SOURCE = { getSnapshot: () => undefined, subscribe: () => () => {} }
        ctx.inject(['sessions', 'uiConversation'], (dockCtx) => {
          const sessions = dockCtx.sessions
          const uiConversation = dockCtx.uiConversation
          dockCtx.slots.inject('conversation.input.dock', () => dockCtx.slots.register({
            name: 'conversation.input.dock',
            id: 'ssh-vault-hosts-result',
            order: 5,
            ...loc,
            inject: (sessionId) => {
              let sessionSource = EMPTY_SOURCE
              let chatSource = EMPTY_SOURCE
              try {
                const binding = sessions.binding(sessionId)
                if (binding !== undefined) {
                  sessionSource = binding.session
                  // Chat 目标快照在第一次订阅时才会激活；绑定失败就退回空源，面板不显示。
                  chatSource = uiConversation.binding(binding).target('chat') ?? EMPTY_SOURCE
                }
              } catch {
                // 会话正在销毁等边界情况：让面板安静地不显示，不把异常抛给渲染器。
              }
              return {
                hooks: {
                  sshHostsSession: sessionSource,
                  sshHostsChat: chatSource,
                },
              }
            },
          }, withLocale(HostsResultDock)))
        })
      },
    }
  },
})
