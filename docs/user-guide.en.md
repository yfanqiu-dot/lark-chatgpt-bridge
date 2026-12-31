# QIU Bridge user guide

For **v1.1.0, Windows desktop**. Continue real Codex project conversations from Feishu: plan in an owner DM, work in separate groups, then review and deliver from your computer.

[Overview](../README.md) · [中文完整手册](user-guide.zh.md) · [Installation, Chinese](../README.desktop.md) · [Office prompts](office-workflows.en.md) · [Operations, Chinese](desktop-p4-deployment.md)

## Install and start

Use your own Windows x64 computer, Node.js 22 LTS, a signed-in compatible Codex desktop app and a Feishu bot with published permissions. Initial setup requires command-line experience. Follow the installation guide, verify one existing project conversation and group first, then enable registered topics and optional DM control. DM control is disabled by default.

The computer must remain awake, connected and logged into Windows. Business tools such as document access, calendars, tasks, GitHub and data analysis need separate configuration and authorization in Codex.

**Manual startup is the default; login startup requires separate configuration.** If you choose to install its shortcut, Windows user login attempts startup automatically. Avoid repeated starts. If startup requests a normal Codex exit, save work and quit the entire app within its ten-minute waiting budget; leave it idle after automatic reopening. Normally quitting the managed desktop closes the channel. v1.1.0 adds no resident broker terminal window; necessary background processes remain.

After Codex reopens, Bridge repeats the idle check if only normal thread status changes interrupt it. These retries share a ten-minute limit with the wait for active desktop tasks. Leave the app open and check the result for this run before starting another task.

After installation, a reboot or an upgrade, check `/status` and send a fresh simple request to verify receipt. An open window alone does not prove readiness. See the installation guide for service status. Production does not rely on a short test window; finite health observations do not establish weeks of unattended reliability.

## Choose the right conversation

| Entry | How to send | Purpose |
|---|---|---|
| Explicitly configured owner DM | Text without a mention | Independent work, topic creation and discovery |
| Configured entry group | Mention the bot for every message, including commands | Original work and topic creation/discovery |
| Registered topic group | Mention the bot for every message, including commands | Work and controls for that topic |

Only the configured owner controls execution. Group membership does not grant access to the computer. Unknown groups and unbound DMs are ignored.

Each entry has its own real Codex conversation and ledger. The DM is **not a global task controller**: its `/stop` does not stop another group, and its `/result` does not fetch that group's answer. Visit the relevant group. Mentioning another group's name in plain text does not change routing or create resources.

A topic is a Codex conversation, a private ordinary Feishu group and a local binding; it is not a Feishu reply thread or native topic-group feature. Separate conversations in the same project can still modify the same files. Avoid concurrent edits to one file.

During a requested restart, wait for the original desktop and bridge processes to finish before the new desktop opens. If the transition stops, check service status before trying again. The host shutdown diagnostic records cleanup stages only and cannot authorize a new launch.

## Your first workflow

In the group you connected during setup, mention the bot and ask it to turn “draft on Friday, review on Monday” into a two-item list. Mention it again and ask for a table. Check the same conversation in Codex on your PC.

### Optional weekly report from an enabled DM

1. Send `/help` in the enabled DM to find project keys. Replace the example `main` below with a configured key.
2. Send `/topic new main Weekly report` once.
3. Follow the returned group link and mention the bot: “Draft completed work, unfinished work, risks and next steps from this week's project notes. Cite sources, mark missing information, preserve source files and keep it as a draft.”
4. Refine the answer in the same group. While an eligible turn is active, use `/steer Keep the final answer under 500 words`. After completion, send a normal follow-up instead.
5. Use `/status` for progress and `/result` to retrieve a saved answer. Return to the DM and use `/topic list` to find the group later. Review sources and files in the original desktop conversation.

Do not repeat topic creation because it is slow. Identical titles in different incoming messages can create different topics. Continue an existing group for ongoing work.

## Complete command reference

Use lowercase commands. Mention the bot in groups; the enabled DM needs no mention. Replace angle-bracket values; square brackets mean optional arguments. Do not send the brackets themselves.

| Command | Scope | Meaning |
|---|---|---|
| `/help` | DM control / entry group | Show usage and configured project keys |
| `/topic list` | DM control / entry group | List registered topics and group links, not all running tasks |
| `/topic new <projectKey> <title>` | Enabled DM control / entry group | Create a real conversation and private group; title: 1–60 visible characters |
| `/topic resume <messageId>` | DM control / entry group | Continue the saved original incomplete creation request; does not restore deleted resources |
| `/status` | Current conversation | Inspect activity, queued/uncertain records, delivery and approvals |
| `/steer <text>` | Current conversation | Append to an eligible active turn, not the next queued request |
| `/stop` | Current conversation | Request a stop of its active Feishu-originated task. Other groups and independent desktop work are unaffected. **Queued requests remain and may start next.** Launched external commands may continue |
| `/result` | Current conversation | Retrieve the most recent non-command request with a saved result; this can be older than the latest unfinished request |
| `/result <messageId>` | Current conversation | Retrieve a saved result by original incoming message ID, not group/thread/turn ID; no model rerun |
| `/reconcile` | Current conversation | No arguments. Check the oldest uncertain record; refuses while busy. Missing native identifiers require desktop review, not automatic resubmission |
| `/approve <token> accept` | Conversation receiving approval | Submit an approval using its valid token |
| `/approve <token> decline` | Same | Decline the approval |
| `/approve <token> cancel` | Same | Submit a cancel decision; submission is not proof of successful execution |

Prefer the approval card after reviewing the actual command, paths or changes. Tokens are owner- and conversation-scoped. Some special permissions and information requests require the desktop app. Do not publish tokens or ledgers.

## Useful habits

- Check status before repeating a delayed task. The desktop may be busy, a task may be queued, approval may be pending, or delivery may be uncertain.
- Deduplication uses the incoming message ID. Sending the same text again creates a new request and can repeat side effects.
- Keep one ongoing matter in one group. Specify separate output filenames when several topics use the same project.
- Use `/steer` during eligible active work; use an ordinary follow-up to revise a completed answer.
- `/stop` does not clear the queue. There is no queue-clear command. If all subsequent work must be stopped, review it on the desktop with the maintainer rather than adding more requests.
- Preserve the original request and status when something is uncertain. Use `/result` or `/reconcile` in that conversation; never replace a ledger with an empty one to bypass checks.

State **the source, desired output, acceptance criteria and permitted actions**. For example: “Read this project's sales.csv. Explain missing/duplicate records, total sales by region, show the top three and draft a report paragraph. Preserve the original file. Ask if a field is ambiguous.”

For Feishu office work: prepare customer questions from accessible files; paste meeting notes to draft actions; review proposed owners/dates before authorizing task creation; or summarize an accessible cloud document with source references. These require the relevant separately authorized tools. A document link does not grant access. More templates are in [office workflows](office-workflows.en.md).

Text input and final text answers are supported. Phone images/files are not automatically model inputs. Local paths must exist on the bridge computer. Generated spreadsheets, charts and reports remain on the computer; ask for an absolute path or separately authorize an available upload tool. Full desktop activity is not mirrored to Feishu.

## Rename, archive and delete

After a maintainer verifies and registers a dissolved group, `/topic list` and local reading indexes hide its link; resuming its old creation request reports retirement. Original bindings, ledgers and native conversations remain. This does not disable or delete the native binding. See [retirement maintenance](topic-retirement.md).

This release supports creation, listing and incomplete-creation recovery. It has **no unified rename, archive, disable, unbind or delete commands**. `/topic rename`, `/topic archive` and `/topic delete` are not implemented.

| External change | Current behavior |
|---|---|
| Rename a Feishu group | Its ID stays the same, so routing normally continues. Codex and saved list titles do not synchronize |
| Rename a Codex conversation | Its ID stays the same; group and saved titles do not synchronize |
| Archive a Codex conversation | Does not disable the Bridge binding |
| Disband a Feishu group | Removes the messaging entry. The binding and Codex conversation remain; disbanding alone does not cancel active work |
| Delete a bound Codex conversation | Later work can fail. A subsequent original-binding/startup check may block the entire Bridge, including other groups and the DM. Broken topics are not automatically isolated |
| Recreate the same name | A new ID does not replace the original binding; `/topic resume` is not deletion recovery |

Removing a conversation from your own Feishu list is different from disbanding its group. For now, retain existing resources and stop adding work to old matters. Before permanent removal, have the maintainer reconcile active/queued tasks, results, bindings and deployment together. Do not delete registry rows or erase ledgers to bypass checks. Any enabled local conversation-text projection is a partial reading copy, not a complete backup or a disable feature.

## Troubleshooting

| Symptom | First check |
|---|---|
| No group response | Mention, registered group, configured owner, awake/networked computer and service state |
| No DM response | Explicit DM binding; installation does not enable arbitrary private chats |
| Queued task | Allow current work to finish; independent desktop work can also delay admission |
| Pending approval | Review its card; special requests may need desktop attention |
| `/result` shows an older answer | The newest request may not have a saved result; check status or its original message ID |
| The reply says “这条答复需要在 Codex 桌面查看。” | Open the linked Codex desktop conversation. For deferred answers or those with special display requirements, the bridge replaces the affected part with this notice in Feishu, saved results and topic archives. `/result` retrieves the saved version. |
| Uncertain execution/delivery | Preserve records and use reconciliation/result retrieval; do not replay business actions |
| Submissions are paused | Keep the original message. After a brief managed desktop disconnect, the bridge allows up to 60 seconds to verify the original session. Check `/status` before retrying. If the desktop exited, check service status using the deployment guide. |
| Topic creation stalls | Do not repeat creation; retain the original message ID and follow recovery guidance |
| Login startup fails | Check the unique Startup entry, ordinary Codex interference and service failure/status information |
| Codex upgrade blocks startup | Revalidate version, binary SHA and tool catalog and prepare a deployment; never bypass integrity checks |
| Windows sandbox initialization fails | Preserve the actual error and inspect on desktop; a verified approved-execution path does not fix every sandbox environment |

Report versions, timestamps, entry type, command, expected/actual behavior and redacted status. Remove secrets, personal paths, chat/user IDs, approval tokens, private conversations and ledgers. See [compatibility](compatibility.md) and [operations](desktop-p4-deployment.md).

## Optional features for registered topic groups

Applies to [v1.1.0](releases/v1.1.0.md). See [offline staging and rollback](development.md) before changing an existing configuration. Keep the intake journal after opting out. Requests previously cancelled or expired remain suppressed even if redelivered. Send a new message to start fresh.

These features are opt-in for each registered topic group. While staging a new deployment, add an optional `experience` object to the topic configuration. Use `version: 1` and a `bindings` array. Each entry pairs an active registered `chatId` with its exact Codex `threadId`. See the [configuration example](user-guide.zh.md). Keep `requireMention` enabled. Static bindings, control groups and DMs are excluded.

- Set `receipt` to `card` for progress updates, `text` for a single acknowledgement or `off`. Check `/status` before resending a request.
- With `quotedText: true`, reply to a text or rich text draft in the group and mention the bot. For a forwarded draft, reply to the local copy. The bot reads one verified parent under its existing permissions. Missing, ambiguous, oversized or unsupported material pauses submission. Follow the prompt to resolve the reference, supply text or cancel within 30 minutes. Only the owner in the original chat can act. The limit is 30,000 UTF-16 code units. Feishu images, merged forwards and automatic desktop reply sync are unsupported.
- With `gapCheck: "manual"`, mention the bot and send `/check`. This compares at most 50 visible messages from the last ten minutes against registered requests. It needs chat history access. It reports possible gaps without replaying messages. Limited visibility or pagination can affect coverage.

### Sending files before a writing request

Enable `attachments: "documents"` alongside `quotedText: true` for one binding. The bot needs existing access to the messages and resources. Mention the bot with a file or in a reply to your file. For recent uploads, try “请参考刚发的三份文件写一篇新闻”. Current attachments take precedence over a direct reference. Explicit recent-file requests use up to 50 messages in the preceding ten minutes, with at most ten candidates from the same group, owner and Feishu thread.

- Mention the bot and send `/material <token> pick 1,3` when selection is ambiguous. Use the same prefix with `retry`, `partial` (only the files successfully read) or `cancel` as prompted. If access is missing, supply plain text.
- Supported inputs include UTF-8 TXT/Markdown, DOCX body text and tables, PDF text layers up to 200 pages and XLSX with cached formula values. Hidden ranges are marked as omitted. Unsupported number formats are labeled as raw values. No OCR, macro execution, external refresh or recalculation. Split tasks exceeding five files, 20 MiB per file, 50 MiB total, 60,000 extracted UTF-16 code units or 30 seconds of parsing per file.
- `/status` separates the latest task’s native requests by category, approval notifications, submitted Feishu decisions, selections, follow-ups and elapsed and waiting time. Closing a card never implies consent. Desktop actions, sign-ins and external confirmations may be outside these counts. Approval rules still apply.

Attachment bytes stay in memory. The local ledger and Codex history retain submitted source text. Keep the private `.intake.<chatId>.json` journal beside the registry. It can contain pending file references and text until handoff, cancellation or expiry processing. Resolve pending intake before moving state or disabling document processing by omitting `attachments` or setting it to `"off"` in a new configuration. Never edit a sealed package.

### Sharing a final answer after editing on the desktop

Use the active run’s `topics.json` below. For a managed service, follow `active-run.json` to the plan directory and check `spec.topicConfigFile` in that run’s `stage/manifest.json`. A template may list drafts while failing to retrieve their contents. Recheck the path after each restart.

Set `desktopSync` for one registered group in a new deployment. Omit it or use `"off"` to disable it. Use `"preview"` for local review or `"manual"` for individual owner-approved shares. The protocol cannot authenticate the initiating desktop user for each turn. Automatic `"final"` mode is unavailable.

1. Mention the bot with `/sync status` and wait until the baseline is ready. Start a new turn in the bound Codex conversation. Scans run about every 5–30 seconds. Known Feishu tasks, mixed inputs, turns already running at startup and offline history are excluded from new shares. Check the origin yourself.
2. From the installation directory, list candidates and inspect one by ID. Replace the sample configuration, chat ID and short ID. These commands read local state and native history without starting a Feishu consumer.

   ```powershell
   node .\bin\lark-chatgpt-preview.mjs .\topics.json oc_example
   node .\bin\lark-chatgpt-preview.mjs .\topics.json oc_example 123456abcdef
   ```

   On Windows in manual mode, you can also open the local review window.

   ```powershell
   powershell.exe -NoProfile -STA -File .\bin\desktop-review.ps1 -ConfigFile .\topics.json -ChatId oc_example
   ```

   A single pending answer opens directly. Choose one when several are available. Check the target, full text and part count. Refresh after sharing. Answers with any delivery attempt are excluded.

   **Card confirmation** requires `"shareCard": true` on an individual manual binding and the Feishu `card.action.trigger` callback. Click “发送确认卡” or, after local review, run `node .\bin\lark-chatgpt-share-card.mjs .\topics.json oc_example 123456abcdef`. Only the ID, times and part count appear on the card. Within five minutes the owner can click “确认分享” once in the original chat to send every part, or “取消” to cancel. No paste or mention is required. Only one card per chat is active. Restarting invalidates pending cards. A toast acknowledges the click. Check the updated card and actual messages for delivery. If the card does not update, inspect the chat and `/sync status` before retrying.

   Without cards, click “复制整篇分享指令” to recheck the answer and copy a fresh command valid for five minutes. Copying replaces the clipboard and may enter clipboard history.

3. Check the project, thread, group and full answer. Screenshots, user messages, tool output and progress are excluded, but final answers may quote sensitive input. In manual mode, mention the bot in that group with the exact `/sync share` command printed after the preview. It expires after five minutes. The bot sends standalone plain text with mentions neutralized. Only a verified ordinary private group with the owner and one bot is supported.
4. Check `/sync status` for uncertain deliveries. A missing receipt stops further segments without automatic retries. An explicit `/sync result <shortId>` requests the entire previously approved answer again and can duplicate delivered segments. The original `/result` command retains its Feishu task scope. A changed answer or display policy invalidates the prior preview.

Restarting establishes a new baseline and invalidates outstanding preview codes and unshared candidates. Keep the private `.sync.<chatId>.json` file alongside the registry. It contains turn IDs, digests, session verification data and receipts. Reconcile uncertain deliveries before migration or rollback. Disable sharing in the replacement configuration.
