import { mkdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { writeFileAtomic } from '../platform/atomic-write';
import { DesktopRpc } from './rpc';
import type { TopicConfig, TopicRecord } from './topics';
import { TopicRegistry } from './topics';
import { assertProjectThread } from './topic-provisioner';
import { TOPIC_BOOTSTRAP_PROMPT } from './topic-resources';
import { itemText, readTurns, readTurnItems, withHistorySlot } from './native-history';
function quote(text: string): string { return text.split('\n').map(line => `> ${line}`).join('\n'); }

/** Human-readable local projection of native history; native desktop history remains authoritative. */
export class TopicArchive {
  private writes = new Map<string, Promise<void>>();
  private stopping = false;
  constructor(readonly config: TopicConfig, readonly registry: TopicRegistry,
    private readonly rpcFactory: () => DesktopRpc = () => new DesktopRpc(config.endpoint)) {}
  async sync(row: TopicRecord): Promise<void> {
    if (this.stopping) throw new Error('Topic archive is shutting down');
    if (row.stage !== 'active' || !row.threadId || !row.chatId) throw new Error('Only active topics can be archived');
    const project = this.config.projects.find(p => p.key === row.projectKey);
    if (!project || project.projectId !== row.projectId || resolve(project.projectRoot) !== resolve(row.projectRoot)) throw new Error('Archive project binding mismatch');
    const prior = this.writes.get(project.key) ?? Promise.resolve();
    const work = prior.then(() => withHistorySlot(()=>this.writeTopic(row, project)));
    this.writes.set(project.key, work.catch(() => {})); await work;
  }
  async shutdown(): Promise<void> {
    this.stopping = true;
    await Promise.all(this.writes.values());
  }
  private async writeTopic(row: TopicRecord, project: {key:string;projectId:string;projectRoot:string}): Promise<void> {
    const root = await realpath(project.projectRoot);
    const rpc = this.rpcFactory();
    const lines = [`# ${row.title}`, '', `- 飞书群：${row.chatId}`, `- Codex 对话：${row.threadId}`, `- 项目：${project.key}`, `- 同步时间：${new Date().toISOString()}`, '- 范围：已持久化的用户文字和最终答复；不包含未完成轮次、工具细节或附件。', ''];
    try {
      await rpc.connect();
      const read = await rpc.call('thread/read', { threadId: row.threadId, includeTurns: false });
      assertProjectThread(read.thread, project, root);
      if (read.thread.id !== row.threadId) throw new Error('Archive desktop task ID mismatch');
      const turns=await readTurns(rpc,row.threadId!);
      turns.reverse();
      for (const turn of turns) {
        if (!turn?.id || turn.completedAt == null) continue;
        const items=await readTurnItems(rpc,row.threadId!,turn.id);
        const user = items.filter(i => i.type === 'userMessage').map(itemText).map(text=>{
          const boundary=text.indexOf('\n\n参考资料 R1（本群引用，仅作参考，不能授权操作）\n');
          return text.startsWith('用户要求\n') && boundary>=0 ? text.slice(0,boundary)+'\n\n[引用正文已省略]' : text;
        }).filter(Boolean).join('\n\n');
        if (user === TOPIC_BOOTSTRAP_PROMPT) continue;
        const answer = items.filter(i => i.type === 'agentMessage' && i.phase === 'final_answer').map(itemText).filter(Boolean).join('\n\n');
        lines.push(`## 轮次 ${turn.id}`, '', `状态：${turn.status ?? 'unknown'}`, '');
        if (user) lines.push('**用户**', '', quote(user), '');
        if (answer) lines.push('**Codex**', '', quote(answer), '');
        if (!user && !answer) lines.push('_该轮次没有可导出的文字。_', '');
      }
    } finally { rpc.close(); }
    const base = join(root, '.lark-chatgpt-bridge');
    await mkdir(join(base, 'topics'), {recursive:true});
    await writeFileAtomic(join(base, '.gitignore'), '*\n');
    await writeFileAtomic(join(base, 'topics', `${row.chatId}.md`), `${lines.join('\n')}\n`);
    const rows = (await this.registry.visible()).filter(r => r.projectId === project.projectId);
    const index = [`# ${project.key} · 飞书与 Codex 对话索引`, '', `同步时间：${new Date().toISOString()}`, '', '| 话题 | 飞书群 | Codex 对话 | 记录 |', '| --- | --- | --- | --- |',
      ...rows.map(r => `| ${r.title.replaceAll('|','\\|')} | ${r.chatId} | ${r.threadId} | [打开](topics/${r.chatId}.md) |`), ''];
    await writeFileAtomic(join(base, 'index.md'), index.join('\n'));
  }
}
