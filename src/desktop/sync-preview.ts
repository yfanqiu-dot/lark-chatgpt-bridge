import { readFile } from 'node:fs/promises';
import { DesktopLedger, type Binding } from './ledger';
import { parseTopicConfig, TopicRegistry, validateTopicScope, type TopicConfig } from './topics';
import { topicDesktopConfig } from './topic-router';
import { historyReader, recheck, type ReadHistory } from './sync-history';
import { loadSync, previewProof, syncBinding, syncPath, type Mode } from './sync-journal';
import { segments } from './desktop-sync';

export async function currentTarget(config:TopicConfig,chat:string) {
  const registry=new TopicRegistry(config.registryFile);
  await registry.load(true);
  validateTopicScope(config,registry.all());
  const row=(await registry.visible()).find(t=>t.chatId===chat);
  const profile=config.experience?.bindings.find(p=>p.chatId===chat);
  if(!row || !profile?.desktopSync) throw Error('No visible desktop preview binding');
  const bound=topicDesktopConfig(config,row);
  const binding:Binding={appId:bound.appId,chatId:chat,ownerOpenId:bound.ownerOpenId,
    projectId:bound.projectId,projectRoot:bound.projectRoot,threadId:bound.threadId};
  return {bound,binding,mode:profile.desktopSync,requestId:row.requestId,title:row.title};
}

export async function verifyTarget(path:string,expected:TopicConfig,b:Binding,requestId:string,mode:Mode) {
  const current=parseTopicConfig(JSON.parse(await readFile(path,'utf8')));
  if(JSON.stringify(current)!==JSON.stringify(expected)) throw Error('Changed topic configuration');
  const target=await currentTarget(current,b.chatId);
  if(target.mode!==mode || target.requestId!==requestId || syncBinding(target.binding)!==syncBinding(b))
    throw Error('Changed topic binding');
}

// Do not let native text inject terminal escapes or masquerade as the command.
function printable(value:string) {
  return value.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'�');
}

export async function preview(config:TopicConfig,chat:string,id?:string,reader?:ReadHistory,now=Date.now) {
  const {bound,binding,mode,title}=await currentTarget(config,chat);
  const state=await loadSync(syncPath(config.registryFile,chat),syncBinding(binding));
  if(!state || state.mode!==mode) throw Error('No matching sync baseline');
  const lines=['本地预览，来源未证实，自动外发关闭。','项目 '+binding.projectId+'  对话 '+binding.threadId,
    '目标群 '+title+' ('+chat+')','起点 '+new Date(state.enabledAt).toISOString(),
    '排除和待核对 '+JSON.stringify(state.counts)+'，观察中 '+state.pending.length];
  if(!id) {
    for(const c of [...state.candidates].sort((a,b)=>b.started-a.started))
      lines.push(c.id+'  '+new Date(c.started*1000).toISOString()+'  '+(c.attempts.length?'已有投递记录':'待预览'));
    return printable(lines.join('\n'));
  }
  const c=state.candidates.find(row=>row.id===id);
  if(!c) throw Error('No matching candidate');
  const ledger=new DesktopLedger(bound.stateFile,binding);
  await ledger.load(true);
  const text=await recheck(reader??historyReader(binding,config),c,()=>ledger.all());
  const chunks=segments(text);
  lines.push('原生轮次 '+c.turn,'请核对以下全文。最终答复可能包含输入中的敏感资料。');
  for (const [i,chunk] of chunks.entries()) lines.push('--- '+(i+1)+'/'+chunks.length+' ---',...chunk.split('\n').map(line=>'│ '+line));
  lines.push('--- 预览结束 ---');
  if(mode==='manual' && !c.attempts.length)
    lines.push('仅在确认分享时，在目标群 @机器人并发送以下命令（5 分钟有效）',
      '/sync share '+c.id+' '+previewProof(state,c,now()+300_000));
  return printable(lines.join('\n'));
}
