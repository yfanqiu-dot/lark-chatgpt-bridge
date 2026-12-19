import { realpath } from 'node:fs/promises';
import type { Binding, MessageRecord } from './ledger';
import { DesktopRpc } from './rpc';
import { readDesktopToolConfig } from './backend';
import { readTurnItems, readTurns, itemText, withHistorySlot, type Reader } from './native-history';
import { assertProjectThread } from './topic-provisioner';
import { TOPIC_BOOTSTRAP_PROMPT } from './topic-resources';
import { digest, validTime, type Candidate, type Reason } from './sync-journal';

export interface NativeTurn {
  id:string; status:string; startedAt?:number; completedAt?:number; rootTurnId?:string;
  clientTurnId?:string; clientUserMessageId?:string; queueSubmissionId?:string;
  error?:unknown; turnTrigger?:unknown;
}
export interface History {
  turns(until:string[]):Promise<NativeTurn[]>;
  items(turn:string):Promise<any[]>;
}
export type ReadHistory=<T>(fn:(h:History)=>Promise<T>)=>Promise<T>;
export function historyReader(b:Binding,config:{endpoint:string;connectionFile:string},
  factory:()=>Reader=()=>new DesktopRpc(config.endpoint,8000),
  verify:()=>Promise<unknown>=()=>readDesktopToolConfig(config)):ReadHistory {
  return fn=>withHistorySlot(async()=>{
    await verify();
    const rpc=factory();
    try {
      await rpc.connect();
      const {thread}=await rpc.call('thread/read',{threadId:b.threadId,includeTurns:false});
      assertProjectThread(thread,{...b,key:b.projectId},await realpath(b.projectRoot));
      if(thread.id!==b.threadId) throw Error('Desktop sync thread mismatch');
      return await fn({
        turns:until=>readTurns(rpc,b.threadId,until),
        items:id=>readTurnItems(rpc,b.threadId,id),
      });
    } finally {rpc.close();}
  });
}

// The protocol has no authenticated desktop-human origin. A single user item
// can be reviewed locally but never suffices to authorize automatic delivery.
export function classify(turn:NativeTurn,items:any[],ledger:MessageRecord[]):{reason:Reason}|{text:string} {
  if(turn.status!=='completed' || turn.error || !validTime(turn.completedAt!) ||
    !validTime(turn.startedAt!) || turn.completedAt!<turn.startedAt!) return {reason:'incomplete'};
  const users=items.filter(i=>i.type==='userMessage');
  const ids=new Set([turn.clientTurnId,turn.clientUserMessageId,turn.queueSubmissionId,
    ...users.flatMap(u=>[u.id,u.clientId,u.clientUserMessageId,u.queueSubmissionId])].filter(Boolean));
  const matched=ledger.some(r=>r.turnId===turn.id || [r.messageId,r.queueClientId,r.queueSubmissionId].some(id=>id && ids.has(id)));
  if(users.length>1) return {reason:'mixed'};
  if(matched) return {reason:'bridge'};
  if(ledger.some(r=>r.state==='uncertain'||r.state==='submitting'||(r.state==='running'&&!r.turnId))) return {reason:'uncertain'};
  const user=users[0];
  if(!user || turn.turnTrigger!=null || (turn.rootTurnId && turn.rootTurnId!==turn.id) ||
     itemText(user).trim()===TOPIC_BOOTSTRAP_PROMPT || !Array.isArray(user.content) ||
     !user.content.some((p:any)=>p?.type==='text'&&p.text?.trim() || ['image','localImage'].includes(p?.type))) return {reason:'system'};
  const text=items.filter(i=>i.type==='agentMessage' && i.phase==='final_answer')
    .map(itemText).filter(t=>t.trim()).join('\n\n');
  return text?{text}:{reason:'empty'};
}

export async function recheck(history:ReadHistory,c:Candidate,messages:()=>MessageRecord[]) {
  return history(async h=>{
    const turn=(await h.turns([c.turn])).find(t=>t.id===c.turn);
    if(!turn || turn.startedAt!==c.started || turn.completedAt!==c.completed) throw Error('Turn changed');
    const result=classify(turn,await h.items(c.turn),messages());
    if(!('text' in result) || digest(result.text)!==c.digest) throw Error('Source or answer changed');
    return result.text;
  });
}
