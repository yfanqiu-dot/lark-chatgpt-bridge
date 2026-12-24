# Windows 桌面版安装配置

[项目首页](README.md) · [安装后怎么用](README.zh.md) · [升级已有安装](docs/desktop-p4-deployment.md#更新或迁移)

这份指南适用于 **v1.1.0 首次安装**。目标是让一个飞书测试群接通一条已有的 Codex 项目对话。做完第 6 步就可以日常使用。第 7、8 步都是可选项。

> **已有安装请停在这里。** 新装会创建空的消息记录。升级或迁移时请保留原绑定、账本和审批记录，按上方升级指南操作。同一个飞书应用只能运行一套接收消息的程序。

## 1. 准备环境

### 先检查电脑

- Windows x64、Windows PowerShell 5.1、系统 .NET Framework 4.x、[Node.js 22](https://nodejs.org/dist/latest-v22.x/)。使用安装包时选 Windows x64 的 `.msi`。运行包已包含 Bridge、启动器和所需程序库。
- 已安装并登录的兼容 Codex 桌面应用，带有 `codex-app-tools` 插件和 `Invoke-CommandInDesktopPackage` 能力。准备一个有明确文件夹的项目，在里面完成一次普通对话，保留它。不要选临时对话。详见[兼容说明](docs/compatibility.md)。
- 在开始菜单打开 **Windows PowerShell**，输入 `node --version`，应显示 `v22.` 开头的版本。以下命令按顺序分段执行。**任何一步报错都先停下**，保留原始文件，勿删除目录重试。

### 下载、核对、解压

打开 [v1.1.0 发布页](https://github.com/yfanqiu-dot/lark-chatgpt-bridge/releases/tag/v1.1.0)，在 **Assets** 下把 `qiu-bridge-v1.1.0-windows-x64.zip` 和 `SHA256SUMS.txt` 放在同一个文件夹。请跳过 GitHub 自动生成的源码包。用文件资源管理器打开下载目录，在地址栏输入 `powershell` 并回车。

下文示例把程序放在 `D:\QIUBridge`。请选一个全新、路径不含空格的目录，便于直接套用下面的命令。没有 D 盘时，把下文所有 `D:\QIUBridge` 一致换成自己有写入权限的本地私有目录。请避开共享盘、同步盘和 Git 仓库。

```powershell
$zip = 'qiu-bridge-v1.1.0-windows-x64.zip'
$sum = (Get-Content -LiteralPath .\SHA256SUMS.txt -Encoding UTF8 -Raw -ErrorAction Stop).Trim()
$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
if ($sum -cne "$hash  $zip") { throw 'Checksum mismatch' }
$target = 'D:\QIUBridge\qiu-bridge-v1.1.0-windows-x64'
if (Test-Path -LiteralPath $target) { throw 'Choose a new installation directory' }
Expand-Archive -LiteralPath $zip -DestinationPath 'D:\QIUBridge' -ErrorAction Stop
Set-Location -LiteralPath $target
node .\bin\lark-chatgpt-setup.mjs --help
```

看到 `QIU Bridge setup`、`probe` 和 `init`，说明找到了正确的程序目录。校验失败请重新核对下载来源和版本，不要自行改校验文件。每次打开新 PowerShell 后，都先进入包含 `bin` 和 `release.json` 的程序目录：

```powershell
Set-Location -LiteralPath 'D:\QIUBridge\qiu-bridge-v1.1.0-windows-x64'
```

### 准备飞书机器人

1. 到[飞书开发者后台](https://open.feishu.cn/app)创建或选择企业自建应用，添加机器人能力。在“凭证与基础信息”找到 App ID 和 App Secret。密钥只在第 2 步的本机提示中输入。
2. 申请接收群内 @机器人消息、以机器人身份发送消息和卡片所需的权限。事件与回调选择长连接，订阅接收消息 `im.message.receive_v1` 和卡片回调 `card.action.trigger`。按组织要求发布版本并完成审批，确保自己在可用范围内。若后台要求先建立长连接，按平台提示在第 6 步连接后完成订阅与发布，再测试收发，切勿并行启动其他监听器。
3. 建一个私有测试群，加入该应用的机器人。建议只保留自己和机器人。其他群成员即使不能发指令，也可能看到回复。
4. 用**同一应用**查两个编号。按[飞书群 ID 说明](https://open.feishu.cn/document/server-docs/group/chat/intro)从机器人所在群列表找测试群的 `chat_id`（`oc_` 开头）。按[获取 Open ID](https://open.feishu.cn/document/faq/trouble-shooting/how-to-obtain-openid)在 API 调试台获取你本人的 `open_id`（`ou_` 开头）。切换应用后同一个人的编号也会变化。

## 2. 保存机器人凭据

把下面的 `cli_YOURAPPID` 整体替换成你的 App ID。

```powershell
node bin/lark-channel-bridge.mjs secrets set --app-id cli_YOURAPPID --profile codex-desktop
```

按提示输入 App Secret。凭据使用项目的加密凭据库，受当前 Windows 用户边界保护。不要将密钥放进配置、命令参数、截图或仓库。这里仅使用 CLI 的凭据功能，不启动旧消息监听器。`deployment.json` 的 `legacy` 是历史字段名，新安装工具将凭据入口指向本运行包，无需另一份旧包。

## 3. 记录电脑上 Codex 的版本和工具

保持普通 Codex 打开，在 PowerShell 中读取主进程：

```powershell
$desktop = @(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe'" |
  Where-Object { $_.ExecutablePath -like '*OpenAI.Codex_*' -and $_.CommandLine -notmatch '--type=' })
if ($desktop.Count -ne 1) { throw 'Expected one Codex desktop main process' }
node bin/lark-chatgpt-setup.mjs probe $desktop[0].ProcessId $desktop[0].ExecutablePath D:\QIUBridge\catalog.json
```

看到 `"catalogSaved":true` 后，打开 `D:\QIUBridge\catalog.json`，稍后会用到 `desktopExe` 和 `desktopVersion`。这一步只读取工具名称和版本信息。输出文件须不存在。失败时核对插件、版本和权限，不复制别人的工具清单，也不固定工具数量。

Codex 自带程序通常位于 `$env:LOCALAPPDATA\OpenAI\Codex\bin\<build>\codex.exe`。选用与当前桌面对应的实际程序，不使用 PATH 上另一份 Codex CLI。准备工具将计算并锁定其 SHA-256。

## 4. 确认项目与对话标识

下面只查询电脑里的项目与对话。输出可能包含私人内容，请在本机查看。先保存工作，确认没有任务或审批在等待，**正常退出整个 Codex 应用**。

**窗口 A**　把示例路径替换成上一步确认的 Codex 自带程序路径，运行以下命令。窗口会持续运行，只允许本机连接。请勿把地址改成公网或局域网地址。

```powershell
& 'C:\Users\YOUR_USER\AppData\Local\OpenAI\Codex\bin\VERIFIED_BUILD\codex.exe' app-server --listen ws://127.0.0.1:19440
```

**窗口 B**　打开另一个 Windows PowerShell，进入程序目录，查询项目和对话列表。

```powershell
Set-Location -LiteralPath 'D:\QIUBridge\qiu-bridge-v1.1.0-windows-x64'
node tools/query-native.mjs ws://127.0.0.1:19440 project/list '{}'
node tools/query-native.mjs ws://127.0.0.1:19440 thread/list '{}'
```

在项目列表按 `roots` 里的 `path` 找到自己的文件夹，记下该项目的 `id`。在对话列表中找到想继续的对话，记下它的 `id`。用下面的命令复核，替换 `YOUR_THREAD_ID`，保留引号和反斜杠。以下命令用于 **Windows PowerShell 5.1**。

```powershell
node tools/query-native.mjs ws://127.0.0.1:19440 thread/read '{\"threadId\":\"YOUR_THREAD_ID\",\"includeTurns\":false}'
```

如果用的是 **PowerShell 7.3 或更高版本的默认设置**，改用下方命令。两条选一条即可。

```powershell
node tools/query-native.mjs ws://127.0.0.1:19440 thread/read '{"threadId":"YOUR_THREAD_ID","includeTurns":false}'
```

确认结果的 `thread.id` 是选中的对话，`thread.projectId` 是刚才的项目 ID，`thread.cwd` 指向同一项目根目录。若找不到、编号不匹配或协议报错，停止配置并核对[兼容性](docs/compatibility.md)。不要用标题或文件夹名代替 ID。

查完回到**窗口 A** 按 `Ctrl+C` 停止临时后台，再打开普通 Codex。后续继续用**窗口 B**。临时后台只能用于本次查询，不能当作正式服务。

## 5. 生成全新配置

先复制一份示例到程序目录外。请用 UTF-8（无 BOM）保存，文件名是 `setup.json`，确保末尾没有多余的 `.txt`。

```powershell
[IO.File]::Copy((Resolve-Path .\examples\desktop\setup.example.json).Path, 'D:\QIUBridge\setup.json', $false)
```

用文本编辑器打开 `D:\QIUBridge\setup.json`。只修改右侧引号里的值，保留原来的九个字段。路径建议用 `/`，例如 `D:/projects/my-project`。**不要在此填写 App Secret。**

| 字段 | 填什么 |
| --- | --- |
| `appId` | 第 2 步使用的应用 App ID |
| `chatId` | 测试群的 `chat_id` |
| `ownerOpenId` | 你在该应用下的 `open_id` |
| `projectId` | 第 4 步确认的项目 ID |
| `projectRoot` | 该项目的根目录，须与对话工作目录一致 |
| `threadId` | 希望接续的已有对话 ID |
| `codexBinary` | 窗口 A 用的 `codex.exe` 完整路径 |
| `desktopExe` | 第 3 步 `catalog.json` 中同名字段，指向桌面应用 `ChatGPT.exe` |
| `desktopVersion` | 第 3 步 `catalog.json` 中同名字段，逐位照填 |

确认 `state`、`stage`、`service` 三个目录都还不存在。下面四条命令依次创建配置、准备程序、检查完整性、生成手动启动入口。**逐条执行，前一条成功再继续。**

```powershell
node bin/lark-chatgpt-setup.mjs init D:\QIUBridge\setup.json D:\QIUBridge\catalog.json D:\QIUBridge\state
node bin/lark-chatgpt-deploy.mjs prepare D:\QIUBridge\state\deployment.json D:\QIUBridge\stage
node bin/lark-chatgpt-deploy.mjs verify D:\QIUBridge\stage
node bin/lark-chatgpt-runtime-supervisor.mjs --service-prepare D:\QIUBridge\stage D:\QIUBridge\service
```

保存最后一步输出的 `manifestFile` 和 `manifestSha256`；下文所有 `MANIFEST_SHA256` 都要替换成这里输出的 64 位 `manifestSha256`，请勿填下载包的校验值。之后不要移动或修改安装程序，否则校验会拒绝启动。

## 6. 首次启动与验收

```powershell
node bin/lark-chatgpt-runtime-supervisor.mjs --service-launch D:\QIUBridge\service\service.json MANIFEST_SHA256
```

若普通 Codex 仍在，程序等待你保存工作后**正常退出**，不会强关窗口；等待上限十分钟。确认任务空闲、队列和审批为空后，才自动打开受管桌面。不要同时手动打开 Codex 或重复点击入口。

通过 `service\active-run.json` 的运行信息检查状态：

```powershell
$run = Get-Content -Raw -Encoding UTF8 D:\QIUBridge\service\active-run.json | ConvertFrom-Json
node bin/lark-chatgpt-runtime-supervisor.mjs --status $run.planFile $run.planSha256
```

等到 `phase` 为 `running` 后，继续在**同一窗口**查看两次连接记录。窗口打开、出现弹窗或启动命令执行完都不能说明已连上。

```powershell
$runDir = Split-Path -Parent $run.planFile
$state = Get-Content -Raw -Encoding UTF8 (Join-Path $runDir 'supervisor.json') | ConvertFrom-Json
$state | Select-Object phase, runId, @{Name='listenerPid';Expression={$_.owned.listener.pid}}
1..2 | ForEach-Object {
  Get-Content -Raw -Encoding UTF8 (Join-Path $runDir 'listener.ready.json') |
    ConvertFrom-Json | Select-Object runId, pid, phase, connectionState, updatedAt
  if ($_ -eq 1) { Start-Sleep -Seconds 5 }
}
```

- 两次的 `runId`、`pid` 要与上方的 `runId`、`listenerPid` 一致。两次都应显示 `ready` 和 `connected`，第二次的 `updatedAt` 应更大，表示连接记录仍在更新。
- 如果缺文件、状态异常、本次运行已有 `runtime-health.failure.json` 或 `runtime.result.json`，先按[故障处理](docs/desktop-p4-deployment.md#故障处理)排查。不要重复启动。
- 连接通过后，按[首次使用示例](README.zh.md)发一条新请求。确认群内只收到一份最终答复，电脑上对应的对话也能看到这一轮。正常退出 Codex 后连接应关闭。下次从程序目录运行本节开头的 `--service-launch` 命令，再核验状态。无需重新安装。

## 7. 登录入口（可选）

不需要自动启动时，继续使用第六步的手动命令即可。只有明确需要登录自启，并完成首次验收后，才运行以下可选命令。它会同时创建 Startup 和桌面快捷方式：

```powershell
node bin/lark-chatgpt-runtime-supervisor.mjs --service-shortcuts-check D:\QIUBridge\service\service.json MANIFEST_SHA256
node bin/lark-chatgpt-runtime-supervisor.mjs --service-install-startup D:\QIUBridge\service\service.json MANIFEST_SHA256
```

只需 Startup 时可删除新生成的桌面快捷方式。`Win+R` → `shell:startup`，确认只有一个 `QIU New Bridge`，没有恢复软件制造的 `(1)` 副本。关闭 Codex 自己的登录启动，让 Bridge 负责启动顺序。不要为此关闭安全软件或绕过单位策略。

日常操作、升级与异常恢复见[运维指南](docs/desktop-p4-deployment.md)。更多群和自动建话题单独验收。

## 8. 启用单聊及日常使用

首次配置默认只有一个群；要使用单聊主控和自动建话题，继续按[完整模式](docs/desktop-p4-deployment.md#完整功能部署-v090)及[单聊配置](docs/desktop-p4-deployment.md#单聊主控配置-v0100)准备绑定、账本和封存部署，并核对所需私聊消息、建群等权限。不要直接修改已经封存的程序或配置。

安装后请读[完整使用手册](docs/user-guide.zh.md)：包含单聊建话题的完整示例、全部命令、审批与延迟处理、办公小技巧和删除资源的影响。登录自动启动发生在用户登录后；正常退出桌面会关闭渠道，不会强制重新拉起。
