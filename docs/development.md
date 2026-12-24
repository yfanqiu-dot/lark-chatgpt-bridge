# 桌面版设计与验收摘要

本文保留维护者需要的设计约束和验收边界。当前安装见[安装指南](../README.desktop.md)，日常使用见[办公指南](office-workflows.zh.md)和[运维说明](desktop-p4-deployment.md)。

## 核心设计

- 一个已登记飞书群对应指定项目中的一条真实 Codex 对话。登记所有者控制执行和审批；群成员身份不自动获得权限。
- 桌面与 Bridge 共用受管 App Server。新群请求进入原生持久队列，以原消息标识核对归属；未知提交结果不会通过再次添加输入来恢复。
- 桌面已有活动轮次时，群输入等待。群任务活动期间，桌面追加可能被原生后端并入该轮次；遇到未确认混合输入时保留待核对状态，不回传为群成功结果。
- 本地账本保留请求、原生轮次、结果和回执。回执不明时停止自动发送，通过显式结果取回和核对处理。
- 支持的审批必须匹配群、所有者和活动原生请求。特殊权限、补充信息及不完整变更详情交回桌面处理。
- 新话题先保存创建进度和绑定，再激活；创建结果不明时核实原资源后接续，保留原群和历史。

## 专项群试点配置与回退

仅用于已核验的同一版本、多话题、入口群与单聊部署。先独立确认服务停止、无消费者及未决工作，并从可信部署记录核对当前阶段的绝对目录和 `manifest.json` 的 SHA-256。工具只生成独立目录，不会升级旧程序、切换入口、启动服务或发消息。不可用此命令修改运行中的配置。启用文档时部署文件清单必须同时固定同一包的 `dist/desktop-topics.js` 和 `tools/document-worker.mjs`。

在私有目录准备请求文件。以下示例中的路径、摘要、群和原生对话均需替换。`bindings` 是完整替换清单，只能选择已登记、仍可见且匹配的专项群。先用 preview 核对来源，自动外发不可用。

```json
{
  "source": {
    "stage": "D:/example/active/stage",
    "manifestSha256": "<64 lowercase hexadecimal characters>"
  },
  "bindings": [
    { "chatId": "oc_example", "threadId": "example-thread", "receipt": "card", "quotedText": true, "attachments": "documents", "gapCheck": "manual", "desktopSync": "preview" }
  ]
}
```

```powershell
node .\bin\lark-chatgpt-deploy.mjs experience-prepare .\change.json D:\example\pilot
node .\bin\lark-chatgpt-deploy.mjs verify D:\example\pilot\stage
```

记录输出的目标清单摘要和状态摘要。准备后只要源端有新增工作或配置变动，就要重新取证并在另一个新目录准备。遇到材料等待、未确认分段、在途审批或来源不明的任务，先在原环境核对，禁止删锁或重放。离线核验不证明原生空闲、真实权限、进程唯一性或已获启动授权。

回退时将 `source` 指向**最新有业务变动的一侧**并核对其清单，`bindings` 设为空数组，再指定全新目录运行上述命令。逐项核对消息账本、注册表、退役证据、审批、收件和同步记录。不得用试点前备份覆盖新工作。保留私有状态，另行核验切换前提。

## 发布与运行约束

Windows 桌面版通过 GitHub Release 分发，原独立 CLI 后端及其[说明](cli-backend.zh.md)继续保留。两个入口的运行方式和能力边界不同。

受管部署校验 Codex 二进制、工具目录、项目与对话归属、原生进程身份、锁和连接。正常退出桌面时关闭渠道；故障保存证据并尝试恢复普通桌面。安全与完整性检查不因排障放宽。

原始群记录、运行账本、审批回执、进程证明和个人故障时间线属于本机资料，不随源码和安装包分发。早期阶段开发流水已从当前文档树移出，维护者私下保留归档；本摘要不宣称移除了已有 Git 历史。

### Codex 更新与连接恢复

1. 使用安装包身份核对桌面程序、配套 CLI 的路径和 SHA-256。用空的临时 `CODEX_HOME` 验证 App Server 初始化与 `project/list`。比对新旧请求、通知、参数与响应，特别检查队列、审批和历史消息的显示规则。对已核验的桌面执行 `probe`，按名称核对完整工具目录。分页重复、无效游标或缺少 `list_projects` 均不能采纳。
2. 对已登记多话题、入口群与单聊的部署，研发模块 `src/desktop/desktop-upgrade.ts` 提供离线准备函数。将原服务固定的 `{stage, manifestSha256}` 和新观测 `{desktopExe, desktopVersion, desktopSha256, codexSha256, expectedToolNames}` 传给 `reviewDesktopUpgrade`。仅允许旧版桌面和 CLI 文件因升级消失。复核协议和工具增减后，将保存的 `reviewSha256` 及独立新目录传给 `prepareDesktopUpgrade`，核对返回的 `target` 与业务摘要。失败时丢弃候选。该步骤不更新服务，启动前仍需验证新清单、原生对话、待办与唯一消费者。
3. `new-only` 配合 `stop-with-desktop` 时，只有已确认就绪的桌面连接关闭才可进入断连等待。监听器暂停新提交。原进程、端点、锁和退役证明必须持续有效。桌面重新初始化并静默至少 15 秒后，还需在首次断连起 60 秒内验证新租约与完整工具目录。退出、停止请求、身份变化和超时均中止恢复。连接恢复不会重放请求。
4. 运行目录的 `runtime-health.reconnect.json` 记录恢复阶段及校验结果。`runtime-health.failure.json` 保留首次失败，退役核验失败时可按 `retirement.cause` 区分旧消费者、证明不可用或过期、时间异常及任务定义变化。保留现场证据，不要手动清除暂停标记。

## 已有验收与边界

- v1.0.0：2026-11-05 将原生 TCP、旧话题发现退役及 GUI 无窗口启动纳入正式版本；本机 Codex `26.1029.7803.0` 的独立接通 14 项、实际窗口 9 项核验通过，完整工具目录及原绑定保留。公开说明不包含原始个人证据，见[验证范围](releases/v1.0.0-validation.md)。

- 基础闭环：群文字收发、原项目及对话接续、状态、追加、停止、支持的审批和保存结果取回。
- 多话题：显式创建与接续、同项目及跨项目路由、绑定恢复、所有者与群范围检查。
- 恢复：原生队列与已知轮次核对、回执不明不重发、限定故障注入和普通桌面恢复。具体通过项不推广为所有并发、崩溃或网络情形均通过。
- v0.9.4：中断后的自动队列接续、群内控制及审批后命令执行；本机启动、正常关闭后重新接入及十五分钟有限健康观察通过。版本修复见[发布说明](releases/v0.9.4.md)。
- v0.10.0：所有者单聊直连、结果取回、从单聊创建话题及结果隔离现场通过；新开机证据和启动锁阶段修复完成真实重启后自动接入及约十五分钟有限健康观察，18 项通过。该次只读观察未提交新模型输入。完整用户指南随 Windows 包分发，见[发布说明](releases/v0.10.0.md)。

上述为维护机器上的限定验证。其他机器、Codex 更新及新增项目都需要重新核对；不构成长期无人值守可靠性承诺。历史测试曾遇到 Windows 沙盒初始化错误，详见[使用边界](compatibility.md)。

## 开发检查

在源码仓库阅读根目录的 `CONTRIBUTING.md`，按任务选择开发检查或发布验收。安装包不含开发依赖。自动测试和构建覆盖 Windows、Linux、macOS，桌面运行支持 Windows x64。

使用 Node.js 22 和 `package.json` 锁定的 pnpm 版本。运行 `pnpm install --frozen-lockfile` 后，在仓库根目录执行 `node tools/check-release.mjs` 可依次完成前端、测试、类型检查、打包编译、Windows 启动器编译和文档链接检查。默认输出在 `release-artifacts/checks/`，重复运行时可传入新的报告目录保留上次结果。检查通过后仍需单独生成并核验 Windows ZIP。

发布时核对标签、提交、包内版本、ZIP 校验和及本次验证记录。GitHub Actions 的 Release 工作流只上传构建产物。发布页面、安装验收和现有部署切换分别记录。运行维护见[日常使用与运维](desktop-p4-deployment.md)。

公开贡献应采用账户的 GitHub noreply 提交邮箱。示例和测试使用合成标识；不要提交个人运行数据或把原始日志贴入公开 PR，参见[安全说明](../SECURITY.md)。
