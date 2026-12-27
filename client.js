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

    // 优先用已有体检结果，只在缺少系统信息时参考本地别名与标签。图标不触发网络请求。
    function ConnectionIcon({ host, health }) {
      if (!host) return h('span', { className: 'sv-logo', style: { display: 'flex', color: C.textDim } }, icon('folder', 30))
      const detected = health?.status === 'ok' && health.detail?.match(/^(?:os:|Caption=)[ \t]*(.+)$/im)?.[1]
      const hint = detected || [host.alias, ...host.tags, host.description].join(' ')
      const os = hint.match(/(?:^|[^a-z])(centos|ubuntu|debian|rocky|kali|windows|win(?=\d|\b|_))/i)?.[1].toLowerCase() ?? ''
      const path = (fill, d) => h('path', { fill, d })
      let shape
      if (/^win/.test(os)) {
        shape = path('#1684df', 'M3 3h12v12H3zm14 0h12v12H17zM3 17h12v12H3zm14 0h12v12H17z')
      } else if (os.startsWith('centos')) {
        shape = ['#a12d94', '#e9a814', '#2874a6', '#78a834'].map((fill, i) =>
          h('path', { key: i, fill, transform: `rotate(${i * 90} 16 16)`,
            d: 'M16 0l3.6 3.6h-7.2zm-5 4.8h4.4V14l-7-7Zm5.6 0H21l2.6 2.6-7 6.6ZM4.8 4.8h4.5L6.7 7.4l7.1 7.9h-9Z' }))
      } else if (os.startsWith('ubuntu')) {
        shape = h('g', { transform: 'rotate(-30 16 16)' },
          h('circle', { fill: '#e85420', cx: 16, cy: 16, r: 15 }),
          h('circle', { fill: 'none', stroke: '#fff', strokeWidth: 3, cx: 16, cy: 16, r: 7.9 }),
          ...[0, 120, 240].map(a => h('g', { key: a, transform: `rotate(${a} 16 16)`, stroke: '#e85420', strokeWidth: 1.2 },
            h('circle', { cx: 16, cy: 6.5, r: 2.9, fill: '#fff' }), h('path', { d: 'M16 20v7' }))))
      } else if (os.startsWith('debian')) {
        shape = path('#d61955', 'M21 31C8 29 2 19 5 10 7 3 14 0 21 3c8 3 9 11 4 16-4 4-11 3-13-2-2-5 2-9 6-8-3 0-6 4-4 7 2 4 7 4 9 0 3-5 0-11-6-11C11 5 7 10 8 17c0 6 6 12 13 14ZM17 14c1 2 3 1 4-1 0 3-3 5-4 1Z')
      } else if (os.startsWith('rocky')) {
        shape = h('g', null, h('circle', { cx: 16, cy: 16, r: 14.5, fill: '#19ad8c' }),
          path('#fff', 'M3.2 22.9 16 10l9.5 9.5-4.2 4.2-5.3-5.3-9.3 9.3Z'))
      } else if (os === 'kali') {
        shape = h('g', null, h('circle', { cx: 16, cy: 16, r: 15, fill: '#3876bc' }),
          path('#fff', 'M4 9c6 3 10 0 15 4l-3-4 8 4 4 5-6-2-1 2c-6-4-10 3-1 9-11-4-8-13-1-12C14 11 8 14 4 9Z'))
      }
      return h('span', { className: 'sv-logo', style: { flex: 'none', color: C.textDim } },
        shape ? h('svg', { width: 30, height: 30, viewBox: '0 0 32 32', 'aria-hidden': true, style: { display: 'block' } }, shape)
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
        .${SCOPE} .sv-logo { display: none; }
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
    async function call(action, payload, t = fallbackT) {
      let response
      try {
        // document-relative：页面用 <base href="./">，绝对路径会逃出部署前缀。
        response = await fetch(`ssh-vault/${action}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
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
        return { ok: false, error: message }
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
      if (status === null || status === undefined || typeof status !== 'object') return t('vmCompatUnavailable')
      if (status.state === 'ready') return t('vmCompatReady').replace('{version}', String(status.version ?? '—'))
      if (status.state === 'degraded') return t('vmCompatDegraded').replace('{version}', String(status.version ?? '—'))
      if (status.state === 'incompatible') return t('vmCompatIncompatible')
      if (status.state === 'error') return t('vmError')
      if (status.state === 'disabled') return t('vmCompatDisabled')
      return t('vmCompatUnavailable')
    }

    /** SSH 和 FTP 共用双行列表，敏感操作放在更多菜单。 */
    function ConnectionRow({ host, site, health, test, onTest, onEdit, onRemove, actions, choice }) {
      const t = useT()
      const [expanded, setExpanded] = useState(false)
      const [showTest, setShowTest] = useState(false)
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
      const subtitle = [endpoint, host?.shell || protocol].filter(Boolean).join(' · ')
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
          h(ConnectionIcon, { host, health }),
          h('span', { className: 'sv-grow' },
            h('span', { className: 'sv-bar' }, h('strong', null, record.alias),
              !choice && h('span', { className: 'sv-chevron', style: S.label }, icon(expanded ? 'up' : 'down', 13))),
            h('span', { className: 'sv-stat' }, subtitle))),
          h('span', { className: 'sv-bar sv-status', style: { color }, title: statusText },
            h('span', { style: { ...S.dot, background: color } }), t(status)),
          !choice && h('button', {
            className: 'sv-btn sv-test', disabled: status === 'checking', title: t('test'),
            'aria-label': `${t('test')} ${record.alias}`, onClick: () => { setShowTest(true); onTest() },
          }, t('testShort')),
          choice ? h('input', { type: 'checkbox', className: 'sv-end', 'aria-label': record.alias, ...choice })
            : h(ConnectionMenu, { alias: record.alias },
              h('button', { className: 'sv-btn', onClick: toggle }, icon('info'), t('details')),
              h('button', { className: 'sv-btn', onClick: () => onEdit(nameRef.current) }, icon('edit'), t('edit')),
              actions,
              h('hr'),
              h('button', { className: 'sv-btn', style: { color: C.bad }, onClick: onRemove }, icon('remove'), t('remove')))),
        h('div', { className: 'sv-extra' },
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
    function ConnectionEditor({ record, site, entries, health, onDone, onCancel, reload }) {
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
          : h(ConnectionForm, { record: record ? { ...record, ...address } : null, site, entries, title, health, onCancel, onDone, reload }))
    }

    const sitePorts = { ftp: 21, ftps: 21, 'ftps-implicit': 990, sftp: 22 }

    /** 连接草稿不进入列表。认证方式决定可见字段和提交内容。 */
    function ConnectionForm({ record, site, entries, title, health, onCancel, onDone, reload }) {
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
          strict: record?.hostKeyPolicy === 'strict', compression: !!record?.compression,
        }),
        bindAddress: record?.bindAddress ?? '',
        description: record?.description ?? '', tags: record?.tags.join(', ') ?? '',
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
      const identityBlocked = changes.some((key) => key !== 'description' && key !== 'tags')
      const cancel = () => {
        if (!busy && !identityBusy && (!changes.length || window.confirm(t('discard')))) onCancel()
      }
      const update = (name, value) => {
        setDraft((current) => ({ ...current, [name]: value }))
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
        if (saving || syncFailed) return
        const alias = draft.alias.trim()
        const host = draft.host.trim()
        const username = draft.username.trim()
        const port = site && !draft.port.trim() ? sitePorts[protocol] : Number(draft.port)
        const invalid = {}
        if (!alias) invalid.alias = t('required')
        else if (!/^[A-Za-z0-9._-]+$/.test(alias)) invalid.alias = t('invalidAlias')
        else if (alias !== record?.alias && entries.some((item) => item.alias === alias)) invalid.alias = t('duplicateAlias')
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
        const payload = {
          alias, host, port, username, authType,
          ...(record ? { renameFrom: record.alias } : {}),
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
        const result = await call(site ? 'saveSite' : 'save', payload, t)
        if (!result.ok) {
          setBusy(false)
          setErrors({ save: result.error })
          form.current?.scrollIntoView({ block: 'start' })
          return
        }
        await onDone(alias)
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
        h('div', { className: 'sv-key-source', role: 'group', 'aria-label': t('keySource') },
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
        site ? icon('folder', 23) : record ? h(ConnectionIcon, { host: record, health }) : h(SshSettingsIcon, { size: 22 }),
        h('h3', null, title),
        h('button', { type: 'button', className: 'sv-btn', disabled: busy || identityBusy, onClick: cancel }, t('cancel')),
        h('button', { type: 'submit', className: 'sv-btn', 'data-variant': 'primary', style: S.primary,
          disabled: saving || syncFailed }, t(busy ? 'saving' : 'save'))),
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
            field('jump', 'jump', { disabled: authType === 'keyboard-interactive' && !draft.jump },
              [['', t('connectDirect')], ...jumpOptions]),
            field('bindAddress', 'bindAddress')),
          field('shell', 'shell', { placeholder: 'bash', title: t('shellHint') }),
          h('span', { style: S.hint }, t('defaultShell')),
          h('div', { style: S.row }, check('strict', external), check('compression'))),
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
      const refresh = async (enabled) => {
        setBusy(true)
        const result = await call('audit', { alias: alias.trim(), enabled }, t)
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
          h('button', { style: S.button, disabled: busy, onClick: () => refresh() }, t('auditRead')),
          h('button', { style: S.button, disabled: busy || !view.entries.length, onClick: () =>
            downloadText('ssh-audit.jsonl', view.entries.map((e) => JSON.stringify(e)).join('\n') + '\n') }, t('auditDownload'))) : null,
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

    function SshVaultSettings() {
      const t = useT()
      // t 会随语言切换换引用；两个 useCallback 用 ref 取最新 t，保持依赖稳定——
      // 否则切一次语言就会重新拉列表、重测所有主机（串行 SSH，代价很高）。
      const tRef = useRef(t)
      tRef.current = t
      const [state, setState] = useState({
        status: 'loading', hosts: [], sites: [], error: '', keyMode: '', vaultDir: '', version: '', vmControl: null,
      })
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
          setState({
            status: 'ready',
            loadedAt: new Date().toTimeString().slice(0, 8),
            locked: result.value.locked === true,
            terminal: result.value.terminal === true,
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
       * @param alias - 主机别名。
       * @returns 归一化结果，供下方的详细结果区复用。
       */
      const measureHost = useCallback(async (alias) => {
        setHealth((map) => ({ ...map, [alias]: { status: 'checking' } }))
        const result = await call('test', { alias }, tRef.current)
        const ok = result.ok === true && result.value.ok === true
        const detail = result.ok === true ? result.value.detail : result.error
        const notes = result.ok === true ? (result.value.notes ?? []) : []
        setHealth((map) => ({ ...map, [alias]: { status: ok ? 'ok' : 'fail', detail } }))
        return { ok, status: ok ? 'ok' : 'fail', detail, notes }
      }, [])

      // 卡片一出现就各自体检一次。串行执行：同时开一批 SSH 连接对远端不友好，而且
      // 一台不通的主机（Host 侧给了 15 秒超时）会让并发的其余连接一起挤在超时上。
      //
      // 依赖里带 updatedAt：编辑连接改的是地址/端口/凭据，别名并不变。只看别名的话
      // 保存后不会重测，旧的红点就一直留在那里。
      const aliasKey = state.hosts.map((host) => `${host.alias}|${host.updatedAt}`).join(',')
      const batchId = useRef(0)
      useEffect(() => {
        batchId.current++
        setBatchBusy(false)
        if (state.status !== 'ready' || state.hosts.length === 0) return undefined
        let cancelled = false
        const run = async () => {
          for (const host of state.hosts) {
            if (cancelled) return
            if (!host.manualProbe) await measureHost(host.alias)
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
        for (const alias of targets) {
          if (batchId.current !== id) return
          await measureHost(alias)
        }
        if (batchId.current === id) setBatchBusy(false)
      }

      const runTest = async (alias) => {
        setTests((map) => ({ ...map, [alias]: { status: 'running' } }))
        // 手动测试也必须走 measureHost：否则测试成功了，卡片上的点还停在红色。
        const entry = await measureHost(alias)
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
          choice: selected ? {
            checked: targets.includes(host.alias), disabled: batchBusy || !!host.manualProbe,
            onChange: () => setSelected(targets.includes(host.alias)
              ? targets.filter((alias) => alias !== host.alias) : [...targets, host.alias]),
          } : null,
          onTest: () => runTest(host.alias),
          onEdit: (button) => openEditor(host, button),
          onRemove: () => removeHost(host.alias),
          actions: state.terminal && [false, true].map((interactiveAuth) =>
            h('button', { key: String(interactiveAuth), className: 'sv-btn', onClick: () => openTerminal(host.alias, interactiveAuth) },
              icon('ssh'), t(interactiveAuth ? 'interactiveAuth' : 'openTerminal'))),
        }))) : null

      // 编辑期间保留列表和筛选，但不显示它们，也不让 Tab 进入。
      const entries = form?.site ? state.sites : state.hosts
      return h('div', { className: SCOPE, style: S.page },
        h('style', { key: 'scope-style' }, CSS),
        form && h(ConnectionEditor, {
          record: form.record && (entries.find((entry) => entry.alias === form.record.alias) ?? form.record),
          site: form.site, entries, health: form.record && health[form.record.alias],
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
        text: settled ? resultTextOf(block) : '',
        isError: block.isError === true,
      }
    }

    /**
     * 取结果里的唯一文本块，并剥掉 Host 侧包上的 console 围栏（围栏只是给通用行兜底用的）。
     * @param block - 已结算的工具节点。
     * @returns 输出文本。
     */
    function resultTextOf(block) {
      const content = block.content
      if (!Array.isArray(content) || content.length !== 1) return ''
      const only = content[0]
      if (only === null || typeof only !== 'object' || only.type !== 'text' || typeof only.text !== 'string') return ''
      const fenced = /^```[a-z]*\n([\s\S]*?)\n```$/.exec(only.text)
      return fenced === null ? only.text : fenced[1]
    }

    /**
     * 终端标题行：优先显示实际命令，其余工具给出一行等价描述。
     * @param call - 归一化的调用视图。
     * @returns 标题文本。
     */
    function sshHeadlineOf(call) {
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
     * 正文里摘掉，否则同一次失败会既出现在文本里又出现在状态标签上。标记后面还可能跟着
     * 诊断建议，所以匹配不要求它位于整段文本的最末尾。
     *
     * @param text - 工具结果文本。
     * @returns 去掉标记的正文，以及退出码或终止信号。
     */
    function splitTerminalStatus(text) {
      const signal = /\n\[killed by signal: ([^\]\n]+)\](?:\n|$)/.exec(text)
      if (signal !== null) {
        return { body: text.replace(signal[0], '\n').replace(/\n+$/, ''), signal: signal[1], exitCode: undefined }
      }
      const exit = /\n\[exit code: (-?\d+)\](?:\n|$)/.exec(text)
      if (exit !== null) {
        return { body: text.replace(exit[0], '\n').replace(/\n+$/, ''), signal: undefined, exitCode: Number(exit[1]) }
      }
      return { body: text.replace(/\n+$/, ''), signal: undefined, exitCode: 0 }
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
