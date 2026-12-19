# QIU Bridge 开发与发布手册

从产品仓库根目录执行下列命令。仅改文档时先查链接和差异，涉及消息处理时补对应回归，准备发布时完成全套检查。实际部署参见[运维说明](docs/desktop-p4-deployment.md)。

## 一、准备开发环境

使用 Node.js 22 和 [package.json](package.json) 指定的 pnpm 版本。Windows x64 发布还需 Git、Windows PowerShell 5.1、系统 .NET Framework 4.x 的 C# 编译器与 `tar.exe`。在已配置 pnpm 的独立 PowerShell 会话中执行以下命令。

```powershell
git status --short --branch
git log -1 --oneline
node --version
$pkg = Get-Content -LiteralPath package.json -Encoding UTF8 -Raw | ConvertFrom-Json
if ("pnpm@$(pnpm.cmd --version)" -ne $pkg.packageManager) { throw 'Check pnpm version' }
$env:BRIDGE_RETIREMENT_LOCAL_CONFIG = $null
pnpm.cmd install --frozen-lockfile
```

当前锁定 pnpm 10.33.0。CI 使用 Corepack。安装会触发 `prepare` 构建；如使用已填充缓存的离线安装并加了 `--ignore-scripts`，随后须显式执行构建。遇到链接权限或原生程序集加载失败，记录出错阶段、路径类型及工具版本，在具备相应权限的本地临时目录复核。保留首次报告。

## 二、开发约定

- 从最新已核实的主分支建立独立功能分支。一次变更围绕一个问题，先写可复现的用例，再修改源码。审查 `git status --short` 中的新增文件，避免漏掉新模块。
- TypeScript 保持严格类型检查。文本按 UTF-8 保存。改动源码、原生启动器或构建脚本后重新生成产物，勿手改 `dist/`、前端生成文件或已封存的运行包。
- 测试使用合成身份、模拟传输和独立临时目录。默认不启用本机话题退役验收。真实群、连接证明、密钥、运行账本及测试原始日志不得进入公开提交。参见[安全说明](SECURITY.md)。
- 修改消息链路时保留项目与对话归属、所有者权限和去重。提交或回执不明先核对原请求，避免重放。实时回复、保存结果与话题导出应遵循一致的显示规则。
- 修改用户行为时同步更新[中文](docs/user-guide.zh.md)和[英文](docs/user-guide.en.md)指南。随包文档只能相对链接到包内实际文件。新增离线文档时同步检查 [打包清单](tools/package-release.mjs)。

| 修改范围 | 优先验证 | 重点 |
| --- | --- | --- |
| 回复、结果取回、归档 | `tests/unit/desktop/desktop.test.ts`、`topics.test.ts` | 分页、混合输入、重启后取回、受限文本 |
| 队列、审批、会话恢复 | `pnpm.cmd test:p3` | 提交归属、停止与追加、异常恢复、无重复发送 |
| 监督器、启动器、Windows 进程 | `pnpm.cmd test:desktop`，再在 Windows x64 完整构建 | 受管角色、锁、心跳、正常退出及失败清理 |
| 安装、命令、跨平台逻辑 | 全量测试及三平台 CI | 第三方依赖、路径差异、配置隔离 |
| 文档或分发文件 | `node tools/check-doc-links.mjs` 及 ZIP 验收 | 源码链接和解压后离线链接分别核对 |

### 快速验证

```powershell
git diff --check
git diff --cached --check
pnpm.cmd build:web
pnpm.cmd exec vitest run tests/unit/desktop/desktop.test.ts tests/unit/desktop/topics.test.ts --maxWorkers=2 --minWorkers=1
pnpm.cmd typecheck
node tools/check-doc-links.mjs
```

逐项检查退出码。直接运行 Vitest 或专项脚本前构建前端；`pnpm test` 会经 `pretest` 自动执行。PR 说明应包含问题、实现范围、修复前后的验证结果、跳过项和部署影响。公开提交建议使用 GitHub noreply 邮箱。

### 完整检查

先准备锁定依赖，然后在独立会话运行[本地检查脚本](tools/check-release.mjs)。报告目录每次新建，避免覆盖前一轮失败记录。

```powershell
$env:BRIDGE_RETIREMENT_LOCAL_CONFIG = $null
$report = Join-Path 'release-artifacts' ('checks-' + [guid]::NewGuid().ToString('N'))
node tools/check-release.mjs $report
if ($LASTEXITCODE -ne 0) { throw "Review $report" }
Get-Content -LiteralPath (Join-Path $report 'summary.json') -Encoding UTF8
```

依次检查 `web → tests → types → build → native → docs`，首个失败阶段结束本轮。查看同名日志和 `tests.json` 的失败、跳过数量。非 Windows 平台的原生启动器编译会跳过。另查 Git 差异和未跟踪文件。[CI](.github/workflows/ci.yml) 在 push 和 PR 上执行 Linux、macOS、Windows 三平台测试、类型检查、构建与链接检查。桌面运行验收仍在 Windows x64 完成。

## 三、制作 Windows 候选包

1. 核对 `package.json` 版本、发布说明、README 下载链接和兼容范围。记录待发布的完整提交 SHA，确认包含全部改动及通过的检查。不要沿用已发布版本号交付新代码。
2. 从已审查的提交准备干净副本。检查 `git status --porcelain --untracked-files=all` 为空。打包脚本检查已跟踪与未跟踪改动，按 Git 清单复制源码和文档。忽略目录中的构建产物和生产依赖需从锁定版本重新生成。验包时在 ZIP 路径、全新解压目录之后传入预期提交 SHA，核对解析器、许可证及版本。
3. 在该副本按上节安装依赖、完成检查和构建。检查 `release-artifacts/` 中没有本次同名 ZIP 或同提交的构建目录。已存在时保留旧包并换用新副本，避免覆盖历史。

```powershell
$revision = git rev-parse HEAD
if ($LASTEXITCODE -ne 0) { throw 'Missing release commit' }
$changes = git status --porcelain --untracked-files=all
if ($LASTEXITCODE -ne 0 -or $changes) { throw 'Check release source' }
pnpm.cmd release:bundle
if ($LASTEXITCODE -ne 0) { throw 'Packaging failed' }
```

输出位于 `release-artifacts/`，包括 `qiu-bridge-v<版本>-windows-x64.zip` 和 `SHA256SUMS.txt`。包内 `release.json` 指明提交，`FILES.sha256` 列出文件摘要。安装包仅含运行依赖和选定文件。公开前另行审阅文件名和内容，排除私有状态与真实标识。

### 核对本地包或已下载的附件

在版本相同的源码目录中使用下面的 PowerShell 函数。只检查来自可信构建的文件，[验包脚本](tools/verify-release.mjs)会运行解压后的版本及帮助命令。先核实来源和预期提交；同目录校验文件只能检查一致性。

```powershell
function Test-BridgeReleaseAssets {
    param(
        [Parameter(Mandatory)][string]$Assets,
        [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Revision,
        [Parameter(Mandatory)][string]$Output
    )
    $ErrorActionPreference = 'Stop'
    $version = (Get-Content -LiteralPath package.json -Raw -Encoding UTF8 | ConvertFrom-Json).version
    $name = "qiu-bridge-v$version-windows-x64.zip"
    $zip = Join-Path $Assets $name
    $sum = (Get-Content -LiteralPath (Join-Path $Assets 'SHA256SUMS.txt') -Raw -Encoding UTF8).Trim()
    $hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($sum -cne "$hash  $name") { throw 'ZIP checksum or filename mismatch' }
    if (Test-Path -LiteralPath $Output) { throw 'Use a new verification directory' }
    node tools/verify-release.mjs $zip $Output
    if ($LASTEXITCODE -ne 0) { throw 'Archive verification failed' }
    $result = Get-Content -LiteralPath (Join-Path $Output 'verification.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if (!$result.verified -or $result.revision -cne $Revision -or $result.sha256 -cne $hash) {
        throw 'Release commit or digest mismatch'
    }
}

$output = Join-Path 'release-artifacts' ('verify-' + [guid]::NewGuid().ToString('N'))
Test-BridgeReleaseAssets -Assets 'release-artifacts' -Revision $revision -Output $output
```

验收结果在输出目录的 `verification.json`。核对版本、提交、ZIP 摘要、文件清单、私有状态文件名、命令行版本、安装帮助、GUI 子系统、示意图和离线链接。两次独立构建可能产生不同字节，重新下载的正式附件则应与当次选定的构建产物逐字节一致。

## 四、发布、复核与撤回

| 时点 | 维护者操作与依据 |
| --- | --- |
| 合并前 | 审查差异、测试、隐私和兼容性。记录范围与未验证项，检查 PR 和目标提交的 CI。 |
| 准备标签 | 以最终选定的提交为准核对 `v<版本>`，避免错误使用合并前分支。已有标签用 `git rev-parse "v$($pkg.version)^{commit}"` 解引用，与目标 SHA 对照。 |
| 生成产物 | [Release 工作流](.github/workflows/release.yml) 由匹配 `v[0-9]*` 的标签推送或手动触发。它在 Windows 测试、编译、打包及验包，上传 `qiu-bridge-windows-x64`。该工作流只有仓库内容读取权限，不会创建公开 Release。 |
| 发布前 | 取出该次 Actions 产物中的产品 ZIP 和摘要文件，按上节用目标 SHA 核验。标明测试系统、行为变更、已知限制和回退条件。确认范围后单独创建 Release 草稿，附上这两个文件并核对标签。 |
| 发布后 | 从发布页重新下载两个附件到空目录，重跑核验，将 ZIP 哈希与发布前留存值对照。记录标签、SHA、工作流链接、附件摘要、验收结果及时间。生产是否切换单独确认。 |
| 失败或撤回 | 任一核对不符即停止后续步骤，保留原始产物和失败记录。已公开的问题版本应标注影响并用新版本修复，避免移动旧标签。运行端回退遵循[运维说明](docs/desktop-p4-deployment.md)，保留原绑定、审批与消息历史。 |
