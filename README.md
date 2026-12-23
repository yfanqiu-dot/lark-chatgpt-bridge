# QIU Bridge · 在飞书里用电脑上的 Codex

[下载 Windows 版](https://github.com/yfanqiu-dot/lark-chatgpt-bridge/releases/tag/v1.1.0) · [一步步安装](README.desktop.md) · [第一次使用](README.zh.md) · [English](#english)

**在手机飞书里发一句话，让 Windows 电脑上的 Codex 帮你做事。** 机器人把文字答复发回原群。回到电脑后，打开同一条 Codex 对话就能接着改。

比如，你在回家路上想起明早要交周报。工作记录都在电脑的项目文件夹里，手机上没有副本。装好 QIU Bridge 后，你可以这样做：

> **你在飞书群里 @机器人**　请根据项目里的本周记录写一份周报草稿。列出进展和风险，注明来源，缺的内容写“待确认”。只在本群回复，保留原文件。
>
> **收到草稿后再 @机器人**　压缩到 300 字，先写需要我决定的事。

## 我能用吗？

- 你有一台 **Windows x64** 电脑，能登录兼容的 **Codex 桌面应用**，并在项目中正常对话。
- 你能创建或管理一个飞书应用机器人。每套安装只接受一位指定用户的指令。建议先建只有自己和机器人的测试群，群内其他人可能看到回复。
- 你能让电脑保持开机、联网、登录且不休眠。正常退出由 Bridge 打开的 Codex 后，飞书连接也会关闭。

首次配置需要安装 **Node.js 22**、运行 PowerShell 命令并填写几个编号。下载包已包含编译好的程序，使用桌面版无需自己编译。

## 怎么安装？

1. 在 [v1.1.0 发布页](https://github.com/yfanqiu-dot/lark-chatgpt-bridge/releases/tag/v1.1.0)的 **Assets** 下下载 [Windows x64 压缩包](https://github.com/yfanqiu-dot/lark-chatgpt-bridge/releases/download/v1.1.0/qiu-bridge-v1.1.0-windows-x64.zip) 和 [校验文件](https://github.com/yfanqiu-dot/lark-chatgpt-bridge/releases/download/v1.1.0/SHA256SUMS.txt)。跳过 `Source code`。
2. 按[安装指南第 1–5 步](README.desktop.md)校验并解压，配置机器人，选定一个飞书群和一条已有的 Codex 项目对话。以后这个群里的请求就会发到这条对话。
3. [手动启动并检查连接](README.desktop.md#6-首次启动与验收)。等检查通过，再发下面的测试消息。以后也从同一个入口启动。

已有安装请走[升级流程](docs/desktop-p4-deployment.md#更新或迁移)，保留原来的对话绑定和消息记录。已下载 v1.1.0 的用户可查阅 [GitHub 在线安装指南](https://github.com/yfanqiu-dot/lark-chatgpt-bridge/blob/main/README.desktop.md)。

## 第一次发什么？

在刚配置的群里输入 `@`，**从名单里选中机器人**，再粘贴下面这句话。无需准备文件。

```text
请把“周五交初稿，周一开评审会”整理成两条待办。只回复文字，不创建任务。
```

群里收到两条待办，再打开电脑上选定的 Codex 对话，确认能看到同一轮问答。之后可以继续在群里 @机器人追问。**每条群消息都要 @，包括命令。**

| 想做什么 | @机器人后发送 |
| --- | --- |
| 看进度或排队情况 | `/status` |
| 给正在执行的任务补充要求 | `/steer 每条不超过20字` |
| 取回最近保存的答复 | `/result` |
| 请求停止当前任务，保留排队的请求 | `/stop` |

迟迟没收到回复，先查状态，避免重复执行。[常见问题](docs/user-guide.zh.md#8-常见问题) · [更多办公示例](docs/office-workflows.zh.md)

## 哪些功能要另外开通？

默认先用一个群发文字。[单聊、自动建群](README.topics.md)需要另行配置。[引用消息、读取文档和手动分享桌面答复](docs/user-guide.zh.md#可选功能--专项群收件引用与文档)只对已启用的专项群生效。电脑生成的文件不会自动上传，飞书云文档、日历等还需要相应工具和权限。

请求和回复会经过飞书和你配置的 Codex 服务。请先使用非敏感材料，妥善保存密钥和本机记录。[安全说明](SECURITY.md) · [兼容性](docs/compatibility.md) · [更新内容](docs/releases/v1.1.0.md)

## English

**Send a task from Feishu and continue it in the same Codex conversation on your Windows PC.** For example, ask for a weekly report based on project notes, review the draft on your phone, then finish editing on your computer.

1. Keep a Windows x64 PC awake, online and signed in. You need Node.js 22, a compatible Codex desktop app with an existing project conversation, and your own Feishu app bot.
2. Download the [Windows ZIP and SHA256SUMS.txt](https://github.com/yfanqiu-dot/lark-chatgpt-bridge/releases/tag/v1.1.0). Follow the [PowerShell setup guide in Chinese](README.desktop.md) to verify the ZIP, connect one private group to one conversation, and start the bridge manually.
3. Once connected, mention the bot in that group and ask it to “Turn ‘draft on Friday, review on Monday’ into two bullets. Reply with text only.” Check both the group and the desktop. Mention the bot for every command, including `/status`.

Only the configured owner can send instructions. Group members can see replies. DMs, topic creation and document intake require additional setup. Quitting the managed desktop closes the channel.

[User guide](docs/user-guide.en.md) · [Office examples](docs/office-workflows.en.md) · [Troubleshooting](docs/user-guide.en.md#troubleshooting)

## 开发与来源 / Development

[开发与构建](https://github.com/yfanqiu-dot/lark-chatgpt-bridge/blob/main/CONTRIBUTING.md) · [设计说明](docs/development.md) · [独立 CLI 后端](docs/cli-backend.zh.md) · [CLI backend](docs/cli-backend.en.md) · [Issues](https://github.com/yfanqiu-dot/lark-chatgpt-bridge/issues)

基于 [zarazhangrui/lark-coding-agent-bridge](https://github.com/zarazhangrui/lark-coding-agent-bridge)，采用 [MIT 许可证](LICENSE)。独立社区项目，与 OpenAI、飞书无官方隶属关系。
