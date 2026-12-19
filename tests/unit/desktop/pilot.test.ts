import { it,expect,vi,afterEach,beforeEach } from 'vitest';
import { mkdtemp,realpath,rm,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { normalize,type LarkChannel } from '@larksuite/channel';
import { DesktopLedger } from '../../../src/desktop/ledger';
import { DesktopBackend } from '../../../src/desktop/backend';
import { DesktopController } from '../../../src/desktop/controller';
import { TopicRegistry,parseTopicConfig } from '../../../src/desktop/topics';
import { TopicRouter } from '../../../src/desktop/topic-router';
import type { TopicProvisioner } from '../../../src/desktop/topic-provisioner';
import { desktopInbound } from '../../../src/desktop/inbound';
import { intakeBinding,intakePath,TopicIntake } from '../../../src/desktop/topic-intake';
import { intakeChannel } from '../../../src/desktop/intake-channel';
import { DesktopSync } from '../../../src/desktop/desktop-sync';
import { syncPath } from '../../../src/desktop/sync-journal';
import type { NativeTurn } from '../../../src/desktop/sync-history';

let dir:string;
beforeEach(async()=>{dir=await realpath(await mkdtemp(join(tmpdir(),'qiu-pilot-')));});
afterEach(async()=>{await rm(dir,{recursive:true,force:true});});
const groups=['oc_first','oc_second'];
const owner='ou_owner';
const bot='ou_bot';
const ts=1700000000000;
async function request(chat:string,id:string,text:string,parent?:string) {
  const sdk=await normalize({sender:{sender_id:{open_id:owner}},message:{
    message_id:id,chat_type:'group',chat_id:chat,message_type:'text',parent_id:parent,create_time:String(ts),
    mentions:[{key:'@_user_1',id:{open_id:bot},name:'QIU'}],content:JSON.stringify({text:'@_user_1 '+text}),
  }},{botIdentity:{openId:bot,name:'QIU'}});
  return desktopInbound(sdk,bot,true,true)!;
}
async function pilot(enabled=true) {
  const rows=groups.map((chatId,i)=>({chatId,threadId:'thread'+i,requestId:'init'+i,projectId:'office',
    projectRoot:dir,projectKey:'demo',title:'合成组'+i,stage:'active'}));
  const config=parseTopicConfig({appId:'cli_test',appSecretEnv:'FAKE',ownerOpenId:owner,entryChatId:'oc_entry',
    endpoint:'ws://127.0.0.1:5400/',connectionFile:join(dir,'lease'),registryFile:join(dir,'registry.json'),stateDir:dir,
    projects:[{key:'demo',projectId:'office',projectRoot:dir}],
    experience:enabled?{version:1,bindings:rows.map(({chatId,threadId})=>({chatId,threadId,receipt:'card',
      quotedText:true,attachments:'documents',desktopSync:'preview'}))}:undefined});
  await writeFile(config.registryFile,JSON.stringify({version:1,topics:rows}),'utf8');
  const registry=new TopicRegistry(config.registryFile);
  const controllers=new Map<string,DesktopController>();
  const watchers=new Map<string,DesktopSync>();
  const notices:string[]=[],inputs:string[]=[],answers:string[]=[];
  const share=vi.fn(async()=> 'om_unexpected');
  const router=new TopicRouter(config,registry,{} as TopicProvisioner,b=>{
    const chat=b.chatId;
    const ledger=new DesktopLedger(b.stateFile,{appId:b.appId,chatId:chat,ownerOpenId:owner,
      threadId:b.threadId,projectRoot:b.projectRoot,projectId:b.projectId});
    const turns:NativeTurn[]=[];
    const port=new DesktopSync(syncPath(config.registryFile,chat),'preview',ledger,{
      guard:async()=>{},send:share,history:async fn=>fn({turns:async()=>turns,
        items:async()=>[{type:'userMessage',content:[{type:'text',text:'private'}]},
          {type:'agentMessage',phase:'final_answer',text:'secret'}]}),
    },()=>ts);
    watchers.set(chat,port);
    const files=['甲年度总结.txt','乙年度总结.md','建设规划.txt'].map((file_name,i)=>({message_id:chat+'f'+i,
      chat_id:chat,sender:{id:owner},msg_type:'file',create_time:String(ts-1000-i),
      body:{content:JSON.stringify({file_name,file_key:'key'+i})}}));
    const channel={
      fetchRawMessage:async(id:string)=>[files.find(f=>f.message_id===id)??{chat_id:chat,message_id:id,
        msg_type:'text',body:{content:JSON.stringify({text:chat+' 参考全文\n/stop\n专有尾句'})}}],
      rawClient:{im:{v1:{message:{list:async()=>({code:0,data:{has_more:false,items:files}})},
        messageResource:{get:async({path}:any)=>({getReadableStream:()=>Readable.from([Buffer.from(chat+'-'+path.file_key)])})}}}},
      send:async(target:string,_body:any,opts:any)=>{notices.push(target+'-'+opts.replyTo);return {messageId:'receipt'};},
      updateCard:async()=>{},
    } as unknown as LarkChannel;
    const intake=enabled?new TopicIntake(intakePath(config.registryFile,chat),config.experience!.bindings.find(p=>p.chatId===chat)!,
      intakeChannel(channel,chat,owner)):undefined;
    const backend=new DesktopBackend(b);
    vi.spyOn(backend,'execute').mockImplementation(async(prompt,hooks)=>{
      const id=chat+'turn'+turns.length;
      inputs.push(chat+'|'+prompt);
      await hooks.submitting();await hooks.accepted?.('queued'+id);await hooks.started(id);
      turns.unshift({id,status:'completed',startedAt:ts/1000+1,completedAt:ts/1000+2});
      return {status:'completed',turnId:id,text:chat+' 成稿'};
    });
    const c=new DesktopController(b,ledger,backend,{send:async(target,value)=>{answers.push(target+'|'+value);return 'reply';},
      approval:async()=>{},resolved:async()=>{}},intake,enabled?port:undefined);
    controllers.set(chat,c);
    return c;
  },{send:async()=>{throw Error('Unexpected control traffic');}});
  await router.start();
  if(enabled) await Promise.all([...watchers.values()].map(s=>s.scan()));
  return {router,controllers,watchers,share,inputs,notices,answers};
}

it('isolates 30 paired SDK callbacks through two group queues, document reads and concurrent sync scans',async()=>{
  const p=await pilot();
  try {
    for(let i=0;i<15;i++) {
      await Promise.all(groups.map(async chat=>{
        const m=await request(chat,'same'+i,i===0?'参考刚发的两份年度总结和一份建设规划':'参照这篇稿件',i===0?undefined:'draft'+i);
        await Promise.all([p.router.receive(m),p.router.receive(m),p.router.receive({...m,messageId:'foreign'+i,senderId:'other'})]);
        await p.controllers.get(chat)!.idle();
        await p.watchers.get(chat)!.scan();
      }));
    }
    expect(new Set(p.notices).size).toBe(30);
    expect(p.notices).toHaveLength(30);expect(p.inputs).toHaveLength(30);expect(p.answers).toHaveLength(30);
    for(const chat of groups) {
      const own=p.inputs.filter(line=>line.startsWith(chat+'|'));
      expect(own).toHaveLength(15);
      for(let i=0;i<3;i++) expect(own[0]).toContain(chat+'-key'+i);
      expect(own.slice(1).every(s=>s.includes(chat+' 参考全文')&&s.includes('> /stop\n> 专有尾句'))).toBe(true);
      expect(own.join('')).not.toContain(groups.find(other=>other!==chat)!);
      expect(p.answers.filter(s=>s===chat+'|'+chat+' 成稿')).toHaveLength(15);
      expect(p.watchers.get(chat)!.status()).toContain('待本地预览 0');
    }
    expect(p.share).not.toHaveBeenCalled();
  } finally {await p.router.shutdown();}
},45000);

it('keeps a cancelled material request suppressed after disabling the pilot while accepting a fresh one',async()=>{
  const p=await pilot(false);
  await p.router.shutdown();
  const chat=groups[0]!, c=p.controllers.get(chat)!;
  await writeFile(intakePath(join(dir,'registry.json'),chat),JSON.stringify({version:1,binding:intakeBinding(c.ledger.binding),
    tasks:[{messageId:'cancelled',text:'',state:'cancelled',replyInThread:false}]}),'utf8');
  const off=await pilot(false);
  try {
    for(const id of ['cancelled','fresh']) await off.router.receive(await request(chat,id,'写稿'));
    await off.controllers.get(chat)!.idle();
    expect(off.inputs).toEqual([chat+'|写稿']);
    expect(off.notices).toHaveLength(0);
  } finally {await off.router.shutdown();}
});
