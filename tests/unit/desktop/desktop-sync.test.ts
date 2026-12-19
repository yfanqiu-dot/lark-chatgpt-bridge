import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopSync, segments } from '../../../src/desktop/desktop-sync';
import { ReviewCards, requestReviewCard } from '../../../src/desktop/review-cards';
import { execFileSync } from 'node:child_process';
import { windowsPowerShellEnvironment } from '../../../src/desktop/windows-tools';
import { preview, verifyTarget } from '../../../src/desktop/sync-preview';
import { historyReader, type NativeTurn } from '../../../src/desktop/sync-history';
import { loadSync, parseSync, syncPath, syncBinding, type Mode } from '../../../src/desktop/sync-journal';
import { DesktopLedger } from '../../../src/desktop/ledger';
import { DesktopController } from '../../../src/desktop/controller';
import { DesktopBackend } from '../../../src/desktop/backend';
import { parseTopicConfig } from '../../../src/desktop/topics';
import { topicDesktopConfig } from '../../../src/desktop/topic-router';
import { FeishuTopicResources, TOPIC_BOOTSTRAP_PROMPT } from '../../../src/desktop/topic-resources';

let dir:string;
beforeEach(async()=>{dir=await realpath(await mkdtemp(join(tmpdir(),'sync-test-')));});
afterEach(async()=>{await rm(dir,{recursive:true,force:true});});
const user=(text='private-input')=>({type:'userMessage',content:[{type:'text',text},{type:'image',url:'private-image'}]});
const final=(text='revised')=>({type:'agentMessage',phase:'final_answer',text});
const turn=(id:string,startedAt=2000000001):NativeTurn=>({id,status:'completed',startedAt,completedAt:startedAt+1});
const chat='oc_demo',owner='ou_owner';

async function setup(mode:Mode='manual') {
  const binding={chatId:chat,ownerOpenId:owner,appId:'cli_test',threadId:'thread',projectId:'project',projectRoot:dir};
  const config=parseTopicConfig({...binding,entryChatId:'oc_entry',appSecretEnv:'APP_SECRET',endpoint:'ws://127.0.0.1:5500/',
    registryFile:join(dir,'registry'),connectionFile:join(dir,'connection'),stateDir:dir,
    projects:[{key:'news',projectId:'project',projectRoot:dir}],
    experience:{version:1,bindings:[{chatId:chat,threadId:'thread',desktopSync:mode}]}});
  const row={...binding,title:'News',stage:'active' as const,projectKey:'news',requestId:'topic',createdAt:'',updatedAt:''};
  const configPath=join(dir,'config.json');
  await writeFile(configPath,JSON.stringify(config),'utf8');
  await writeFile(config.registryFile,JSON.stringify({version:1,topics:[row]}),'utf8');
  const bound=topicDesktopConfig(config,row);
  const ledger=new DesktopLedger(bound.stateFile,binding);
  await ledger.load();
  const file=syncPath(config.registryFile,chat);
  const time={ms:2_000_000_000_000};
  const now=()=>time.ms;
  const turns:NativeTurn[]=[turn('old',1999999900)];
  const source=new Map<string,any[]>();
  const mock={badCursor:false,wrongTurn:false,wrongProject:false};
  const rpc={connect:vi.fn(async()=>{}),close:vi.fn(),call:vi.fn(async(method:string,p:any):Promise<any>=>{
    if(method==='thread/read') return {thread:{id:'thread',projectId:mock.wrongProject?'other':'project',cwd:dir}};
    const offset=Number(p.cursor??0);
    const items=method==='thread/turns/list'?turns:source.get(p.turnId)!.map(item=>({
      item,turnId:mock.wrongTurn?'foreign':p.turnId,outputDeferred:item.deferred,
    }));
    return {data:items.slice(offset,offset+2),nextCursor:mock.badCursor?'0':items.length>offset+2?String(offset+2):null};
  })};
  const history=historyReader(binding,config,()=>rpc,async()=>{});
  const send=vi.fn(async(_text:string)=>'om_receipt'),guard=vi.fn(async()=>{});
  const create=()=>new DesktopSync(file,mode,ledger,{history,send,guard},now);
  const sync=create();
  const state=async()=>(await loadSync(file,syncBinding(binding)))!;
  const add=(t:NativeTurn,items:any[]=[user(),final()])=>{turns.unshift(t);source.set(t.id,items);};
  const review=async(id?:string)=>preview(config,chat,id,history,now);
  const selection=async()=>{
    const c=(await state()).candidates[0]!;
    return (await review(c.id)).split('\n').at(-1)!;
  };
  return {file,sync,add,source,turns,rpc,state,time,selection,send,guard,review,mock,create,ledger,binding,config,configPath,bound};
}

it('previews only projected final answers after the baseline and keeps them out of the journal',async()=>{
  const f=await setup('preview');
  await f.sync.scan();
  f.add(turn('new'),[user(),{...final('private-progress'),phase:'commentary'},final('first'),
    {...final('private-deferred'),deferred:true},{...final('private-delivery'),delivery:'async'},
    {...final('private-restricted'),moderation:{moderated:true}},{type:'tool',text:'private-tool'},final('last')]);
  await f.sync.scan();await f.sync.scan();
  const s=await f.state();
  expect(s.candidates).toHaveLength(1);
  expect(s.original).toBe('old');
  const list=await f.review();
  expect(list).not.toContain('first');
  const text=await f.review(s.candidates[0]!.id);
  expect(text).toContain('first');expect(text).toContain('last');
  expect(text).toContain('需要在 Codex 桌面查看');
  expect(text).not.toMatch(/private|sync share/);
  expect(await readFile(f.file,'utf8')).not.toMatch(/private|first|last/);
  expect(await f.sync.command('/sync result '+s.candidates[0]!.id)).toContain('未发送');
  expect(f.send).not.toHaveBeenCalled();
});
it('separates known Bridge identities, mixed appends, missing input, bootstrap, failed and chained turns',async()=>{
  const f=await setup();
  await f.sync.scan();
  await f.ledger.add({messageId:'client',prompt:'x',state:'completed',replyInThread:false,turnId:'bridge',queueClientId:'client',queueSubmissionId:'submission'});
  f.add(turn('bridge'));f.add(turn('queued'),[{...user(),clientId:'client'},final()]);
  f.add({...turn('identified'),clientUserMessageId:'client'});
  f.add({...turn('submitted'),queueSubmissionId:'submission'});
  f.add(turn('mixed'),[user(),user(),final()]);
  f.add(turn('no-user'),[final()]);f.add(turn('bootstrap'),[user(TOPIC_BOOTSTRAP_PROMPT),final()]);
  f.add({...turn('child'),rootTurnId:'parent'}); f.add({...turn('triggered'),turnTrigger:'automation'});
  f.add({...turn('failed'),status:'failed'});f.add(turn('empty'),[user()]);
  f.add(turn('late',1999999901));
  await f.sync.scan();
  const s=await f.state();
  expect(s.counts).toMatchObject({bridge:4,mixed:1,system:4,incomplete:1,empty:1,early:1});
  expect(s.candidates).toEqual([]);
  expect(f.send).not.toHaveBeenCalled();
});
it('revisits late completions across pages, never shares offline work and invalidates pre-restart codes',async()=>{
  const f=await setup();
  f.add({...turn('before'),status:'inProgress',completedAt:undefined});
  await f.sync.scan();
  f.add({...turn('later'),status:'inProgress',completedAt:undefined});
  await f.sync.scan();
  for(const name of ['A','B','C']) f.add(turn(name));
  await f.sync.scan();
  expect((await f.state()).pending).toEqual(['later']);
  for(const t of f.turns) if(t.status==='inProgress') Object.assign(t,turn(t.id));
  await f.sync.scan();
  expect((await f.state()).candidates.map(c=>c.turn).sort()).toEqual(['A','B','C','later']);
  const cmd=await f.selection();
  await f.sync.close();f.add(turn('offline'));
  const next=f.create();await next.scan();
  expect((await f.state()).counts.offline).toBe(1);
  expect((await f.state()).candidates).toHaveLength(0);
  expect(await next.command(cmd)).toContain('未发送');
  expect(f.send).not.toHaveBeenCalled();
});
it.each(['badCursor','wrongTurn','wrongProject'] as const)('fails closed on %s without advancing',async flag=>{
  const f=await setup();await f.sync.scan();f.add(turn('new'));
  f.mock[flag]=true;await f.sync.scan();
  expect(f.sync.status()).toContain('暂停');
  expect((await f.state()).head).toBe('old');
  f.mock[flag]=false;await f.sync.scan();
  expect((await f.state()).candidates).toHaveLength(1);
  expect(f.rpc.close).toHaveBeenCalledTimes(3);
});
it('requires a fresh proof, rejects unapproved retrieval, and checks native display and scope again',async()=>{
  const f=await setup();await f.sync.scan();f.add(turn('new'));await f.sync.scan();
  const cmd=await f.selection(), id=cmd.split(' ')[2]!;
  await f.sync.command('/sync result '+id);await f.sync.command(cmd+'0');
  f.time.ms+=300001;await f.sync.command(cmd);
  const fresh=await f.selection();
  f.source.set('new',[user(),{...final(),delivery:'new-policy'}]);await f.sync.command(fresh);
  f.source.set('new',[user(),final()]);f.guard.mockRejectedValueOnce(Error('changed'));await f.sync.command(fresh);
  expect(f.send).not.toHaveBeenCalled();
  await Promise.all([f.sync.command(fresh),f.sync.command(fresh)]);
  expect(f.send).toHaveBeenCalledOnce();
  const next=f.create();await next.scan();await next.command('/sync result '+id);
  expect(f.send).toHaveBeenCalledTimes(2);
  expect((await f.state()).candidates[0]?.attempts.map(a=>a.kind)).toEqual(['share','result']);
});
it('sends an entire long article in preview order once, with a distinct receipt per part',async()=>{
  const f=await setup();await f.sync.scan();
  const article='【开始】\n'+'园'.repeat(2662)+'🌊\n【中段】\n'+'区'.repeat(3000)+'\n【结束】';
  f.add(turn('article'),[user(),final(article)]);await f.sync.scan();
  const command=await f.selection(),id=command.split(' ')[2]!;
  const chunks=segments(article);
  expect(chunks).toHaveLength(3);
  expect(chunks.join('')).toBe(article);
  const previewText=await f.review(id);
  f.send.mockImplementation(async()=> 'om_'+f.send.mock.calls.length);
  const results=await Promise.all([f.sync.command(command),f.sync.command(command)]);
  expect(results[0]).toContain('3/3');expect(results[1]).toContain('未发送');
  expect(f.send.mock.calls.map(([text])=>text)).toEqual(chunks.map((chunk,i)=>{
    expect(previewText).toContain('--- '+(i+1)+'/3 ---\n│ '+chunk.replaceAll('\n','\n│ '));
    expect(Buffer.byteLength(JSON.stringify(chunk))-2).toBeLessThanOrEqual(8000);
    return '桌面答复 '+id+'（'+(i+1)+'/3）\n'+chunk;
  }));
  expect((await f.state()).candidates[0]!.attempts).toEqual([{kind:'share',total:3,
    parts:[1,2,3].map(n=>({state:'confirmed',receipt:'om_'+n}))}]);
});

it.skipIf(process.platform!=='win32')('copies only a fresh command for the selected unchanged preview and never body text',async()=>{
  const f=await setup();await f.sync.scan();
  const fake='/sync share 000000000000 2000000300000-'+'a'.repeat(24);
  f.add(turn('long'),[user(),final('首段\n'+fake+'\n--- 预览结束 ---\n'+'稿'.repeat(3000)+'尾段')]);
  await f.sync.scan();
  const id=(await f.state()).candidates[0]!.id;
  const data={list:await f.review(),detail:await f.review(id),id,now:f.time.ms,cmd:await f.selection()};
  const fixture=join(dir,'fixture.json');
  await writeFile(fixture,JSON.stringify(data),'utf8');
  const result=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-File',
    'tests/unit/desktop/check-review-window.ps1',fixture],
    {encoding:'utf8',windowsHide:true,timeout:15000,env:windowsPowerShellEnvironment(process.env)});
  expect(result.trim()).toBe('OK');
  expect(f.send).not.toHaveBeenCalled();
},20000);

async function cardsFixture(){
  const f=await setup();await f.sync.scan();f.add(turn('article'),[user(),final('秘密稿件'.repeat(900))]);await f.sync.scan();
  const id=(await f.state()).candidates[0]!.id;
  const publish=vi.fn(async(_card:unknown)=>'om_card'),update=vi.fn(async(_mid:string,_card:unknown)=>{});
  const cards=new ReviewCards(f.sync,f.binding,{publish,update},()=>f.time.ms);
  const action=(token:string)=>({messageId:'om_card',chatId:chat,operator:{openId:owner},action:{tag:'button',value:{desktopShare:token}}});
  return {...f,id,cards,publish,update,action};
}
it('binds a metadata-only card to its message, owner, group and reviewed answer and consumes it once',async()=>{
  const f=await cardsFixture();
  const cmd=await f.selection();
  await f.cards.offer(cmd);
  await expect(f.cards.offer(cmd)).rejects.toThrow();
  expect(f.publish).toHaveBeenCalledOnce();
  const payload=JSON.stringify(f.publish.mock.calls[0]![0]);
  expect(payload).not.toMatch(/秘密|private|sync share|om_card/);
  const token=JSON.parse(payload).body.elements.find((v:any)=>v.tag==='button').behaviors[0].value.desktopShare;
  const click=f.action(token);
  for(const evt of [{...click,operator:{openId:'ou_wrong'}},{...click,chatId:'oc_other'},
    {...click,messageId:'om_forwarded'},f.action('forged'),{...click,action:{...click.action,tag:'input'}}])
    expect(f.cards.click(evt)).toBe(false);
  expect(f.send).not.toHaveBeenCalled();
  expect(f.cards.click(click)).toBe(true);expect(f.cards.click(click)).toBe(false);
  await f.cards.idle();
  expect(f.send).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(f.update.mock.calls)).toContain('已送达 2/2');
  expect(await f.sync.command(cmd)).toContain('未发送');
  expect(f.send).toHaveBeenCalledTimes(2);
});
it.each(['expired','changed','audience','cancel','unknown','restart'])('does not retry or misdeliver on %s',async reason=>{
  const f=await cardsFixture();await f.cards.offer(await f.selection());
  const buttons=(f.publish.mock.calls[0]![0] as any).body.elements.filter((v:any)=>v.tag==='button');
  const click=f.action(buttons[reason==='cancel'?1:0].behaviors[0].value.desktopShare);
  if(reason==='expired')f.time.ms+=300001;
  if(reason==='changed')f.source.set('article',[user(),final('other')]);
  if(reason==='audience')f.guard.mockRejectedValueOnce(Error('other'));
  if(reason==='restart')await f.cards.close();
  if(reason==='unknown')f.send.mockRejectedValueOnce(Error('lost'));
  expect(f.cards.click(click)).toBe(!['expired','restart'].includes(reason));
  await f.cards.idle();
  expect(f.cards.click(click)).toBe(false);
  expect(f.send).toHaveBeenCalledTimes(reason==='unknown'?1:0);
  if(reason==='unknown')expect(f.sync.status()).toContain('回执不明');
  await f.cards.close();
});
it('publishes only after explicit local review and guard, and closes the local request channel',async()=>{
  const f=await cardsFixture(),state=await f.state();
  await f.cards.listen(state);
  try{
    const cmd=await f.selection();expect(f.publish).not.toHaveBeenCalled();
    await expect(requestReviewCard(state,cmd+'0')).rejects.toThrow();
    await expect(requestReviewCard(state,cmd.slice(0,-1)+(cmd.endsWith('a')?'b':'a'))).rejects.toThrow();
    f.guard.mockRejectedValueOnce(Error('blocked'));
    await expect(requestReviewCard(state,cmd)).rejects.toThrow();
    expect(f.publish).not.toHaveBeenCalled();
    await requestReviewCard(state,cmd);
    expect(f.publish).toHaveBeenCalledOnce();expect(f.send).not.toHaveBeenCalled();
  }finally{await f.cards.close();}
  await expect(requestReviewCard(state,await f.selection())).rejects.toThrow();
});
it('requires per-group opt-in and manual sync for a review card',async()=>{
  const f=await setup(),profile=f.config.experience!.bindings[0]!;
  const config=(desktopSync:string)=>({...f.config,experience:{version:1,bindings:[{...profile,desktopSync,shareCard:true}]}});
  expect(parseTopicConfig(config('manual')).experience?.bindings[0]?.shareCard).toBe(true);
  for(const mode of ['off','preview','final'])expect(()=>parseTopicConfig(config(mode))).toThrow();
  expect(profile.shareCard).toBeUndefined();
});
it('never resends if a receipt card fails to update or the original button is replayed',async()=>{
  const f=await cardsFixture();const cmd=await f.selection();await f.cards.offer(cmd);
  const token=(f.publish.mock.calls[0]![0] as any).body.elements[2].behaviors[0].value.desktopShare;
  f.update.mockRejectedValueOnce(Error('update failed'));
  expect(f.cards.click(f.action(token))).toBe(true);
  await f.cards.idle();
  expect(f.cards.click(f.action(token))).toBe(false);
  await expect(f.cards.offer(cmd)).rejects.toThrow();
  expect(f.send).toHaveBeenCalledTimes(2);
  await f.cards.close();
});

it('journals each segment before sending, stops on unknown and never retries after a crash',async()=>{
  const f=await setup();await f.sync.scan();
  const text='🌊'.repeat(6000)+'<at user_id="all">@everyone</at>';
  expect(segments(text).join('')).not.toMatch(/<at|@|\uFFFD/);
  f.add(turn('large'),[user(),final(text)]);await f.sync.scan();
  const cmd=await f.selection();
  const seen:string[]=[];
  f.send.mockImplementation(async()=>{
    seen.push((await f.state()).candidates[0]!.attempts[0]!.parts.at(-1)!.state);
    if(seen.length===2) throw Error('timeout');
    return 'om_ok';
  });
  expect(await f.sync.command(cmd)).toContain('1/4');
  expect(seen).toEqual(['attempted','attempted']);
  expect(f.sync.status()).toContain('第 2 段回执不明');
  const old=await f.state();old.candidates[0]!.attempts[0]!.parts[1]!.state='attempted';
  await writeFile(f.file,JSON.stringify(old),'utf8');
  const next=f.create();await next.scan();await next.command(cmd);
  expect(next.status()).toContain('第 2 段回执不明');
  expect(f.send).toHaveBeenCalledTimes(2);
});
it('rejects a corrupt or foreign journal and a changed or disabled target',async()=>{
  const f=await setup();await f.sync.scan();
  const raw=await readFile(f.file,'utf8');
  expect(()=>parseSync(raw,'wrong')).toThrow();
  await verifyTarget(f.configPath,f.config,f.binding,'topic','manual');
  await expect(verifyTarget(f.configPath,f.config,f.binding,'new','manual')).rejects.toThrow();
  await writeFile(f.configPath,JSON.stringify({...f.config,experience:undefined}),'utf8');
  await expect(verifyTarget(f.configPath,f.config,f.binding,'topic','manual')).rejects.toThrow();
  await writeFile(f.file,'{}','utf8');
  const next=f.create();await next.scan();
  expect(next.status()).toContain('暂停');expect(await readFile(f.file,'utf8')).toBe('{}');
});
it('shares only upon an owner command, redacts the proof and preserves /result semantics',async()=>{
  const f=await setup();
  const out:string[]=[];
  const controller=new DesktopController(f.bound,f.ledger,new DesktopBackend(f.bound),{
    send:async(_,value)=>{out.push(value);return 'om_ack';},approval:async()=>{},resolved:async()=>{},
  },undefined,f.sync);
  await controller.start();
  try {
    await f.sync.scan();f.add(turn('new'));await f.sync.scan();
    const content=await f.selection();
    const msg={messageId:'share',chatId:chat,senderId:owner,mentionedBot:true,content,replyInThread:false};
    for(const change of [{senderId:'other'},{chatId:'oc_else'},{mentionedBot:false},{isBot:true}])
      await controller.receive({...msg,...change});
    expect(f.send).not.toHaveBeenCalled();
    await controller.receive(msg);await controller.receive(msg);await controller.idle();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.ledger.get('share')?.prompt).toBe('/sync');
    expect(JSON.stringify(f.ledger.all())).not.toContain(content.split(' ')[3]!);
    await controller.receive({...msg,messageId:'read',content:'/result'});
    expect(out.at(-1)).toContain('没有已保存');
    await controller.receive({...msg,messageId:'status',content:'/sync status'});
    expect(out.at(-1)).toContain('自动发送关闭');
  } finally {await controller.shutdown();}
});
it('requires an owner-only ordinary private group and sends plain bot text without a reply target',async()=>{
  const f=await setup();
  const group={chat_mode:'group',chat_type:'private',chat_status:'normal',owner_id:owner,user_count:'1',bot_count:'1'};
  const fetcher=vi.fn(async(url:any,init?:RequestInit)=>{
    const data=String(url).includes('/messages?')?{chat_id:chat,message_id:'om_message'}:group;
    return Response.json({code:0,tenant_access_token:'fake',data});
  });
  const port=new FeishuTopicResources(f.config,'fake',fetcher);
  await port.verifyShareAudience(chat);
  expect(await port.sendDesktopText(chat,'plain')).toBe('om_message');
  expect(JSON.parse(fetcher.mock.calls.at(-1)![1]!.body as string)).toMatchObject({msg_type:'text',receive_id:chat,content:'{"text":"plain"}'});
  for(const patch of [{user_count:'2'},{user_count:'1',bot_count:'2'},{bot_count:'1',chat_mode:'topic'}]) {
    Object.assign(group,patch);await expect(port.verifyShareAudience(chat)).rejects.toThrow();
  }
});
it('keeps /stop responsive while sharing and cancels before a pending audience check completes',async()=>{
  const f=await setup();
  const results:string[]=[];
  const c=new DesktopController(f.bound,f.ledger,new DesktopBackend(f.bound),{
    send:async(_,value)=>{results.push(value);return 'om_ack';},approval:async()=>{},resolved:async()=>{},
  },undefined,f.sync);
  let entered!:()=>void,release!:()=>void;
  const start=new Promise<void>(r=>entered=r), gate=new Promise<void>(r=>release=r);
  f.guard.mockImplementation(async()=>{entered();await gate;});
  await c.start();
  try {
    await f.sync.scan();f.add(turn('new'));await f.sync.scan();
    const msg={messageId:'share',chatId:chat,senderId:owner,mentionedBot:true,content:await f.selection(),replyInThread:false};
    await c.receive(msg);await start;
    await c.receive({...msg,messageId:'stop',content:'/stop'});
    expect(results.at(-1)).toContain('桌面其他工作不受影响');
    const closing=c.shutdown();
    release();await closing;
    expect(f.send).not.toHaveBeenCalled();
  } finally {release();await c.shutdown();}
});
it('stops a stale in-memory selection after the on-disk journal is replaced',async()=>{
  const f=await setup();await f.sync.scan();f.add(turn('new'));await f.sync.scan();
  const cmd=await f.selection();
  await writeFile(f.file,'{}','utf8');
  expect(await f.sync.command(cmd)).toContain('未发送');
  expect(f.send).not.toHaveBeenCalled();
  expect(await readFile(f.file,'utf8')).toBe('{}');
});
it('defers during uncertain ownership, then attributes a newly reconciled turn to the bridge',async()=>{
  const f=await setup();await f.sync.scan();
  await f.ledger.add({messageId:'x',prompt:'test',state:'uncertain',replyInThread:false});
  f.add(turn('new'));await f.sync.scan();
  expect((await f.state()).pending).toEqual(['new']);
  await f.ledger.update('x',{state:'completed',turnId:'new'});await f.sync.scan();
  expect((await f.state()).counts.bridge).toBe(1);
  expect((await f.state()).candidates).toEqual([]);
});
