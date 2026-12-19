import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { intakeBinding, intakePath, parseIntake } from './topic-intake';
import type { DesktopConfig } from './config';
import type { InboundMessage } from './controller';
import { TopicRegistry, parseCreateTopic, topicChatEnabled, validateTopicScope, staticTopicBindings, topicControlChat, type TopicConfig, type TopicRecord } from './topics';
import { TopicProvisioner } from './topic-provisioner';

export interface TopicController {
  material?(chatId:string,operator:string,token:string,action:string):Promise<void>;
  start(): Promise<void>;
  receive(message: InboundMessage): Promise<void>;
  decideFromCard(chatId: string, operator: string, token: string, decision: string): Promise<void>;
  shutdown(): Promise<void>;
}
export interface TopicReply { send(chatId: string, text: string, replyTo: string, replyInThread: boolean): Promise<string> }
export type TopicControllerFactory = (config: DesktopConfig) => TopicController;

export function topicDesktopConfig(config: TopicConfig, row: TopicRecord): DesktopConfig {
  const project = config.projects.find(p => p.key === row.projectKey);
  if (!project || !row.chatId || !row.threadId || project.projectId !== row.projectId || project.projectRoot !== row.projectRoot) throw new Error('Topic binding does not match configured project');
  return {
    appId: config.appId, appSecretEnv: config.appSecretEnv, ownerOpenId: config.ownerOpenId,
    chatId: row.chatId, projectId: row.projectId, projectRoot: row.projectRoot, threadId: row.threadId,
    endpoint: config.endpoint, connectionFile: config.connectionFile,
    stateFile: join(config.stateDir, `${row.chatId}.json`), model: config.model,
    requireMention: config.requireMention, maxQueue: config.maxQueue,
  };
}

export class TopicRouter {
  private controllers = new Map<string, TopicController>();
  private priorIntake = new Map<string,Set<string>>();
  private intake: Promise<void> = Promise.resolve();
  private pending = new Set<Promise<void>>();
  private stopping = false;
  constructor(readonly config: TopicConfig, readonly registry: TopicRegistry, readonly provisioner: TopicProvisioner,
    private readonly factory: TopicControllerFactory, private readonly replies: TopicReply,
    private readonly onActive?: (row: TopicRecord) => Promise<void>) {}
  async start(): Promise<void> {
    await this.registry.load(true);
    validateTopicScope(this.config, this.registry.all());
    for (const e of staticTopicBindings(this.config).filter(b=>topicChatEnabled(this.config,b.chatId))) {
      const project = this.config.projects.find(p => p.key === e.projectKey)!;
      const c = this.factory({ appId: this.config.appId, appSecretEnv: this.config.appSecretEnv, ownerOpenId: this.config.ownerOpenId,
        chatId: e.chatId, projectId: project.projectId, projectRoot: project.projectRoot, threadId: e.threadId,
        endpoint: this.config.endpoint, connectionFile: this.config.connectionFile, stateFile: e.stateFile,
        model: this.config.model, requireMention: e.chatId===this.config.directControl?.chatId?false:this.config.requireMention, maxQueue: this.config.maxQueue });
      await c.start(); this.controllers.set(e.chatId, c);
    }
    for (const row of this.registry.all().filter(r => r.stage === 'active' && topicChatEnabled(this.config, r.chatId!))) await this.attach(row);
  }
  receive(message: InboundMessage): Promise<void> {
    if (this.stopping || !topicChatEnabled(this.config, message.chatId)) return Promise.resolve();
    // Only entry-group provisioning shares a queue. Existing groups have their
    // own controller queues, so slow creation cannot block /stop elsewhere.
    const task = topicControlChat(this.config,message.chatId)
      ? this.intake.then(() => this.handle(message)) : this.handle(message);
    if (topicControlChat(this.config,message.chatId)) this.intake = task.catch(() => {});
    this.pending.add(task);
    void task.then(() => this.pending.delete(task), () => this.pending.delete(task));
    return task;
  }
  private async attach(row: TopicRecord): Promise<void> {
    if (this.controllers.has(row.chatId!)) throw new Error('Two topic bindings claim the same chat');
    const bound=topicDesktopConfig(this.config,row);
    if(!this.config.experience?.bindings.some(b=>b.chatId===bound.chatId)) {
      // The v1 task ledger never saw requests that expired or were cancelled
      // while waiting for materials. Keep their IDs even after opting out.
      const raw=await readFile(intakePath(this.config.registryFile,bound.chatId),'utf8').catch(e=>{
        if(e.code!=='ENOENT') throw e;
      });
      if(raw!==undefined) {
        const tasks=parseIntake(raw,intakeBinding(bound));
        if(tasks.some(t=>!['handedOff','expired','cancelled'].includes(t.state)))
          throw Error('Pending intake requires original binding and capabilities');
        this.priorIntake.set(bound.chatId,new Set(tasks.map(t=>t.messageId)));
      }
    }
    const c = this.factory(bound);
    await c.start(); this.controllers.set(row.chatId!, c);
    if (this.onActive) void this.onActive(row).catch(e => console.error(`Topic archive ${row.chatId}:`, String(e)));
  }
  private async handle(message: InboundMessage): Promise<void> {
    if(this.priorIntake.get(message.chatId)?.has(message.messageId)) return;
    const direct = message.chatId === this.config.directControl?.chatId;
    if (message.isBot || message.senderId !== this.config.ownerOpenId || (direct ? message.chatType!=='p2p' : message.chatType==='p2p' || this.config.requireMention && !message.mentionedBot)) return;
    if (direct) message={...message,replyInThread:false};
    if (topicControlChat(this.config,message.chatId)) {
      if (/^\/help\s*$/i.test(message.content.trim())) {
        await this.replies.send(message.chatId, `直接发送文字可继续本对话。\n新建专项话题：/topic new <项目> <名称>\n查看话题：/topic list\n项目：${this.config.projects.map(p=>p.key).join('、')}\n/status 查看本对话状态；/result 取回本对话结果。`,message.messageId,message.replyInThread);return;
      }
      if (/^\/topic\s+list\s*$/i.test(message.content.trim())) {
        const rows=(await this.registry.visible()).filter(r=>topicChatEnabled(this.config,r.chatId!));
        await this.replies.send(message.chatId,rows.length?rows.map(r=>`- ${r.title}（${r.projectKey}）：[进入话题群](https://applink.feishu.cn/client/chat/open?openChatId=${encodeURIComponent(r.chatId!)})`).join('\n'):'暂无已建立的话题。用 /topic new <项目> <名称> 新建。',message.messageId,message.replyInThread);return;
      }
      let create: ReturnType<typeof parseCreateTopic>;
      try { create = parseCreateTopic(message.content); }
      catch (error) { await this.replies.send(message.chatId, String(error), message.messageId, message.replyInThread); return; }
      const resume = /^\/topic\s+resume\s+(\S+)$/i.exec(message.content.trim());
      if (create || resume) {
        if (this.config.allowTopicCreation === false) {
          await this.replies.send(message.chatId, '当前部署已关闭话题创建与接续，请保留原绑定。', message.messageId, message.replyInThread);
          return;
        }
        try {
          const previous = resume ? this.registry.byRequest(resume[1]!) : undefined;
          if (resume && !previous) throw new Error('找不到该创建请求');
          const row = await this.provisioner.create(resume ? resume[1]! : message.messageId, create?.projectKey ?? previous!.projectKey, create?.title ?? previous!.title);
          if (!this.controllers.has(row.chatId!)) await this.attach(row);
          const summary = `话题「${row.title}」已建立。项目：${row.projectKey}\n[进入话题群](https://applink.feishu.cn/client/chat/open?openChatId=${encodeURIComponent(row.chatId!)})，在群里 @机器人继续专项任务。\n群 ID：${row.chatId}\n桌面对话：${row.threadId}`;
          if (!row.noticeAttempted) {
            await this.registry.notice(row.requestId); // Ambiguous send will not be replayed.
            try {
              const receipt = await this.replies.send(message.chatId, summary, message.messageId, message.replyInThread);
              if (receipt) await this.registry.notice(row.requestId, receipt);
            } catch (error) { console.error('Topic creation succeeded, but notification needs reconciliation:', String(error)); }
          } else if (resume) {
            await this.replies.send(message.chatId, summary, message.messageId, message.replyInThread);
          }
        } catch (e) {
          await this.replies.send(message.chatId, `话题创建未完成：${String(e)}\n可用 /topic resume ${resume?.[1] ?? message.messageId} 核对并接续；创建结果不明时不会重复创建。`, message.messageId, message.replyInThread);
        }
        return;
      }
    }
    if (!topicControlChat(this.config,message.chatId) && /^\/topic\b/i.test(message.content.trim()) && this.controllers.has(message.chatId)) {
      await this.replies.send(message.chatId, this.config.allowTopicCreation === false ? '当前部署已关闭话题创建与接续，请保留原绑定。' : `请在入口群 ${this.config.entryChatId} 使用 /topic new <projectKey> <名称>。`, message.messageId, message.replyInThread);
      return;
    }
    await this.controllers.get(message.chatId)?.receive(message);
  }
  async material(chatId:string,operator:string,token:string,action:string) {
    const c=this.controllers.get(chatId);
    if (this.stopping || !topicChatEnabled(this.config,chatId) || !c?.material || operator!==this.config.ownerOpenId)
      throw Error('材料操作不可用');
    await c.material(chatId,operator,token,action);
  }
  async decideFromCard(chatId: string, operator: string, token: string, decision: string): Promise<void> {
    if (this.stopping) throw new Error('桥接正在停止，请在桌面处理审批');
    if (!topicChatEnabled(this.config, chatId)) throw new Error('该群未纳入当前灰度范围，请在桌面处理审批');
    const controller = this.controllers.get(chatId); if (!controller) throw new Error('群尚未绑定桌面对话');
    await controller.decideFromCard(chatId, operator, token, decision);
  }
  async shutdown(): Promise<void> {
    this.stopping = true;
    await Promise.allSettled([...this.pending]);
    const results = await Promise.allSettled([...this.controllers.values()].map(c => c.shutdown()));
    const errors = results.filter(r => r.status === 'rejected').map(r => r.reason);
    if (errors.length) throw new AggregateError(errors, 'Topic controllers failed to stop');
  }
}
