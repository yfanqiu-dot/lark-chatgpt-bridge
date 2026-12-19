import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalize, type LarkChannel } from '@larksuite/channel';
import { TopicIntake, intakeBinding, parseIntake, trace } from '../../../src/desktop/topic-intake';
import { readQuote, historyCandidates, intakeChannel, type IntakePort, type Progress } from '../../../src/desktop/intake-channel';
import { DesktopLedger } from '../../../src/desktop/ledger';
import { DesktopController } from '../../../src/desktop/controller';
import { DesktopBackend } from '../../../src/desktop/backend';
import { parseTopicConfig, validateTopicScope, type IntakeOptions } from '../../../src/desktop/topics';
import { desktopInbound } from '../../../src/desktop/inbound';

const msg = {
  messageId:'m1', chatId:'oc_example', senderId:'ou_owner', content:'<p>请参考这份草稿 @_user_1</p>',
  rawContentType:'text', resources:[], mentionedBot:true, mentions:[{key:'@_user_1',openId:'ou_bot',name:'QIU'}],
  replyToMessageId:'draft', rootId:'draft', chatMode:'group',
};

it('preserves the direct quote and cleans an end mention in a formatted request', () => {
  expect(desktopInbound(msg, 'ou_bot', true)).toMatchObject({ content:'请参考这份草稿', parentId:'draft' });
});
it('does not discard the owner request for unsupported materials', () => {
  expect(desktopInbound({...msg,resources:[{}]}, 'ou_bot', true)).toMatchObject({ unsupported:true });
});


let dir:string;
let now=2_000_000;
const profile:IntakeOptions={chatId:msg.chatId,threadId:'thread',receipt:'card',quotedText:true,gapCheck:'manual'};
const binding=()=>({chatId:msg.chatId,threadId:'thread',projectRoot:dir,ownerOpenId:msg.senderId,appId:'cli_test',projectId:'p'});
const request=()=>desktopInbound(msg,'ou_bot',true)!;
const active:DesktopController[]=[];

it('keeps source text, IDs and unexpected content types out of diagnostics',()=>{
  const log=vi.spyOn(console,'info').mockImplementation(()=>{});
  trace('private-id','callback','private-name');trace('private-id','absent');
  expect(JSON.stringify(log.mock.calls)).not.toContain('private');
  expect(JSON.parse(log.mock.calls[0]![0]).correlation).toBe(JSON.parse(log.mock.calls[1]![0]).correlation);
});
it('uses only the bound chat and its known parent through the channel adapter',async()=>{
  const send=vi.fn(async()=>({messageId:'receipt'})),updateCard=vi.fn(async()=>{});
  const fetchRawMessage=vi.fn(async()=>[{message_id:'parent',chat_id:msg.chatId,msg_type:'text',body:{content:'{"text":"范文"}'}}]);
  const list=vi.fn(async()=>({code:0,data:{items:[],has_more:true}}));
  const port=intakeChannel({send,updateCard,fetchRawMessage,botIdentity:{openId:'bot'},rawClient:{im:{v1:{message:{list}}}}} as unknown as LarkChannel,msg.chatId,msg.senderId);
  expect(await port.quote('parent')).toEqual({text:'范文'});
  expect(await port.history()).toMatchObject({ids:[],partial:true});
  expect(list).toHaveBeenCalledWith({params:expect.objectContaining({container_id:msg.chatId,page_size:50})});
  const id=await port.receipt(request(),{text:'已登记'},true);
  await port.update(id,{text:'待补充',token:'test',retry:true});
  expect(send).toHaveBeenCalledWith(msg.chatId,expect.objectContaining({card:expect.any(Object)}),{replyTo:'m1',replyInThread:false});
  expect(JSON.stringify(updateCard.mock.calls)).toContain('retry');
});
it('does not submit when intake storage fails',async()=>{
  const {c,path,execute,notes}=await setup();
  await rm(path);
  const {mkdir}=await import('node:fs/promises');
  await mkdir(path);
  await expect(c.receive(request())).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();expect(notes).toEqual([]);
  await expect(c.shutdown()).rejects.toThrow();
  active.pop();
},15000);
it('can retry a missing quote and rejects the consumed token after a new attempt',async()=>{
  let reads=0;
  const {c,notes,execute}=await setup({async quote(){return ++reads===1?{problem:'不可用'}:{text:'恢复原文'};}});
  await c.receive(request());await c.idle();
  const token=notes.at(-1)!.token!;
  await c.material(msg.chatId,msg.senderId,token,'retry');await c.idle();
  expect(execute.mock.calls[0]![0]).toContain('恢复原文');
  await expect(c.material(msg.chatId,msg.senderId,token,'retry')).rejects.toThrow();
});
it('material cancellation prevents unsupported content becoming a command, even after restart',async()=>{
  const a=await setup();
  await a.c.receive({...request(),unsupported:true,content:'/stop'});await a.c.idle();
  expect(a.ledger.get('m1')).toBeUndefined();
  await a.c.material(msg.chatId,msg.senderId,a.notes.at(-1)!.token!,'cancel');
  await a.c.shutdown();
  const b=await setup();await b.c.receive(request());await b.c.idle();
  expect(b.execute).not.toHaveBeenCalled();
});
it('recovers an interrupted handoff against the ledger without another read or submission',async()=>{
  const a=await setup();
  await a.c.receive(request());await a.c.idle();await a.c.shutdown();
  const data=JSON.parse(await readFile(a.path,'utf8'));
  data.tasks[0].state='ready';data.tasks[0].text=a.ledger.get('m1')!.prompt;
  await writeFile(a.path,JSON.stringify(data),'utf8');
  const quote=vi.fn(async()=>({text:'changed'}));
  const b=await setup({quote});await b.c.idle();
  expect(quote).not.toHaveBeenCalled();expect(b.execute).not.toHaveBeenCalled();
});
beforeEach(async()=>{dir=await mkdtemp(join(tmpdir(),'intake-')); now=2_000_000;});
afterEach(async()=>{
  vi.restoreAllMocks();
  for(const c of active.splice(0)) await c.shutdown();
  await rm(dir,{recursive:true,force:true});
});

async function setup(overrides:Partial<IntakePort>={}, options=profile,capacity=10) {
  const path=join(dir,'intake.json');
  const ledger=new DesktopLedger(join(dir,'ledger.json'),binding());
  const notes:Progress[]=[],sent:string[]=[];
  const port:IntakePort={
    async quote(){return {text:'原稿'};},
    async receipt(t,p){notes.push(p);return t.messageId;},
    async update(_,p){notes.push(p);},
    async history(){return {ids:['m1','unseen'],partial:true};},...overrides,
  };
  const intake=new TopicIntake(path,options,port,()=>now);
  const config={...binding(),stateFile:ledger.path,maxQueue:capacity,requireMention:true,endpoint:'ws://127.0.0.1:5000/',
    appSecretEnv:'TEST',connectionFile:join(dir,'lease')};
  const backend=new DesktopBackend(config);
  const execute=vi.spyOn(backend,'execute').mockImplementation(async(_text,hooks)=>{
    await hooks.submitting(); await hooks.accepted?.('queue'); await hooks.started('turn');
    return {text:'成稿',turnId:'turn',status:'completed'};
  });
  const c=new DesktopController(config,ledger,backend,{
    async send(_,text){sent.push(text);return 'receipt';},async approval(){},async resolved(){},
  },intake);
  await c.start();active.push(c);
  return {c,ledger,notes,sent,execute,path,intake};
}

it.each(['@_user_1 请写新闻','请写 @_user_1 新闻','请写新闻 @_user_1','@_user_1 请写新闻 @_user_1'])('checks real SDK mention handling for %s',async text=>{
  const sdk=await normalize({sender:{sender_id:{open_id:msg.senderId}},message:{
    message_id:'m',chat_type:'group',chat_id:msg.chatId,message_type:'text',parent_id:'draft',root_id:'draft',
    mentions:[{key:'@_user_1',id:{open_id:'ou_bot'},name:'QIU'}],content:JSON.stringify({text}),
  }},{botIdentity:{openId:'ou_bot',name:'QIU'}});
  const inbound=desktopInbound(sdk,'ou_bot',true)!;
  expect(inbound.content.replace(/\s/g,'')).toBe('请写新闻');
  expect(inbound).toMatchObject({mentionedBot:true,parentId:'draft'});
});
it('preserves names, other mentions and literal markup',()=>{
  const content='@QIU @同事 在代码中保留 <p> @_user_1';
  expect(desktopInbound({...msg,content},'ou_bot',true)?.content).toBe('@QIU @同事 在代码中保留 <p>');
});
it('rejects cross-chat, deleted, incomplete and oversized references',()=>{
  const item={message_id:'draft',chat_id:msg.chatId,msg_type:'post',body:{content:JSON.stringify({
    title:'样稿',content:[[{tag:'text',text:'正文'}],[{tag:'a',text:'链接'}]],
  })}};
  const get=(m:typeof item & {deleted?:boolean})=>readQuote(msg.chatId,'draft',m);
  expect(get(item)).toEqual({text:'样稿\n正文\n链接'});
  for (const patch of [{deleted:true},{message_id:'x'},{chat_id:'oc_other'},{msg_type:'merge_forward'},
    {body:{content:'bad'}},{body:{content:JSON.stringify({content:[[{tag:'img'}]]})}},
    {msg_type:'text',body:{content:JSON.stringify({text:'x'.repeat(30001)})}}])
    expect(get({...item,...patch})).toHaveProperty('problem');
});
it('only counts recent owner mentions in this chat',()=>{
  const m={message_id:'x',chat_id:msg.chatId,create_time:String(now),mentions:[{id:'ou_bot'}],sender:{id:msg.senderId}};
  expect(historyCandidates([m,m,{...m,message_id:'y',sender:{id:'other'}},{...m,message_id:'a',mentions:[]},
    {...m,message_id:'b',create_time:'1'},{...m,message_id:'c',deleted:true}],msg.chatId,msg.senderId,'ou_bot',now))
    .toEqual({ids:['x'],partial:false});
});
it('checks scope before reading, distinguishes same text with different ids and never replays gaps',async()=>{
  const quote=vi.fn(async()=>({text:'来源'}));
  const {c,execute,sent}=await setup({quote});
  for(const change of [{isBot:true},{senderId:'other'},{chatId:'other'},{mentionedBot:false}]) await c.receive({...request(),...change});
  expect(quote).not.toHaveBeenCalled();
  for(const id of ['m1','m2']) await c.receive({...request(),messageId:id});
  await c.receive({...request(),messageId:'cmd',content:'/check'});await c.idle();
  expect(sent.join()).toMatch(/部分覆盖.*未登记 1/);
  expect(execute).toHaveBeenCalledTimes(2);expect(quote).toHaveBeenCalledTimes(2);
});
it('keeps commands responsive while preparing, bounds capacity, does not leak parent commands',async()=>{
  let release!:(v:{text:string})=>void;
  const pending=new Promise<{text:string}>(r=>{release=r;});
  const {c,sent,execute,notes}=await setup({quote:()=>pending},profile,1);
  await c.receive(request());
  await c.receive({...request(),messageId:'next'});
  await c.receive({...request(),messageId:'status',content:'/status'});
  release({text:'/approve abc accept'});await c.idle();
  expect(notes.some(n=>n.text.includes('已满'))).toBe(true);expect(sent.join()).toContain('准备中：1');
  expect(execute).toHaveBeenCalledTimes(1);
});
it('persists a waiting quote, accepts one owner supplement after restart and never fetches it again',async()=>{
  const a=await setup({async quote(){throw Error('secret');}});
  await a.c.receive(request()); await a.c.idle();
  const token=a.notes.at(-1)!.token!;
  expect(token).toBeTruthy();expect(a.execute).not.toHaveBeenCalled();
  await a.c.shutdown();
  const b=await setup();
  await expect(b.c.material(msg.chatId,'other',token,'cancel')).rejects.toThrow();
  await b.c.receive({...request(),messageId:'supplement',content:'/material '+token+' text 范文尾句'});
  await b.c.idle();
  expect(b.ledger.get('m1')?.prompt).toContain('范文尾句');
  await expect(b.c.material(msg.chatId,msg.senderId,token,'retry')).rejects.toThrow();
  await b.c.shutdown();
  const third=await setup();await third.c.receive(request());await third.c.idle();
  expect(third.execute).not.toHaveBeenCalled();
});
it('distinguishes an ambiguous topic anchor and consumes the action once',async()=>{
  const quote=vi.fn(async()=>({text:'root'}));
  const {c,notes,execute}=await setup({quote});
  await c.receive({...request(),ambiguousRoot:true});await c.idle();
  expect(quote).not.toHaveBeenCalled();
  const token=notes.at(-1)!.token!;
  await expect(c.material('other',msg.senderId,token,'plain')).rejects.toThrow();
  const results=await Promise.allSettled([1,2].map(()=>c.material(msg.chatId,msg.senderId,token,'plain')));
  await c.idle();
  expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  expect(execute.mock.calls[0]?.[0]).toBe(request().content);
});
it('rejects expired buttons and manual history failures without running work',async()=>{
  const {c,notes,intake,execute}=await setup({async quote(){return {problem:'已撤回'};},async history(){throw Error();}});
  await c.receive(request());await c.idle();
  now+=1_800_001;
  await expect(c.material(msg.chatId,msg.senderId,notes.at(-1)!.token!,'retry')).rejects.toThrow();
  expect(await intake.check()).toContain('无法判断');expect(execute).not.toHaveBeenCalled();
});
it('does not retry a lost receipt, still delivers the task',async()=>{
  const receipt=vi.fn(async()=>{throw Error();});
  const {c,intake,execute}=await setup({receipt});
  await c.receive(request());await c.idle();
  expect(receipt).toHaveBeenCalledTimes(1);expect(execute).toHaveBeenCalledOnce();expect(intake.status()).toContain('回执异常：1');
});
it('refuses a corrupted journal or inconsistent handoff before new work',async()=>{
  const a=await setup();await a.c.receive(request());await a.c.idle();await a.c.shutdown();
  const raw=await readFile(a.path,'utf8');
  expect(()=>parseIntake(raw,'wrong')).toThrow();
  expect(parseIntake(raw,intakeBinding(binding()))[0]?.state).toBe('handedOff');
  const data=JSON.parse(raw);data.tasks[0].digest='wrong';
  await writeFile(a.path,JSON.stringify(data),'utf8');
  await expect(setup()).rejects.toThrow('mismatch');
});
const documentsProfile={...profile,attachments:'documents' as const};
it.each(Array.from({length:10},(_,i)=>i))('prepares three sources with no user actions in synthetic sample %i',async sample=>{
  const files=['年度总结甲.txt','年度总结乙.md','建设规划.txt'].map((name,i)=>({name,id:'m'+(100+i),key:'file_'+sample+'_'+i}));
  const {c,execute,intake,sent}=await setup({
    documents:{recent:async()=>({files,partial:false}),direct:async()=>[],download:async f=>Buffer.from('独有事实'+f.key)},
  },{...profile,attachments:'documents'});
  const requests=['参考刚发的两份年度总结以及26年数据应用的建设规划','用刚发的三份文件','结合之前上传的3个附件',
    '两份总结和一份规划','请参考三份材料'];
  await c.receive({...request(),parentId:undefined,createdAt:now,content:requests[sample%requests.length]+'，请编写新闻'});
  await c.idle();
  expect(execute).toHaveBeenCalledOnce();
  for (const f of files) expect(execute.mock.calls[0]![0]).toContain('独有事实'+f.key);
  expect(sent).toHaveLength(1);
  expect(intake.status()).toContain('可观测交互 0 次');
},15000);

const pair=['甲.txt','乙.txt'].map((name,i)=>({name,id:'source'+i,key:'f'+i}));
const recentRequest={...request(),parentId:undefined,createdAt:now,content:'请参考刚发的文件'};
it('waits for an explicit choice and does not download the unselected file',async()=>{
  const download=vi.fn(async()=>Buffer.from('选定原文'));
  const {c,execute,intake,notes}=await setup({documents:{
    recent:async()=>({files:pair,partial:false}),direct:async()=>[],download,
  }},documentsProfile);
  await c.receive(recentRequest);await c.idle();
  const token=notes.at(-1)!.token!;
  expect(download).not.toHaveBeenCalled();
  await c.receive({...recentRequest,messageId:'choose',content:'/material '+token+' pick 2'});await c.idle();
  expect(download.mock.calls).toHaveLength(1);
  expect(execute.mock.calls[0]![0]).toContain('乙.txt');
  expect(execute.mock.calls[0]![0]).not.toContain('甲.txt');
  expect(intake.status()).toContain('选材 1');
});
it('keeps a partial task pending across restart and removes the excerpt after explicit consent',async()=>{
  const documents={recent:async()=>({files:pair,partial:false}),direct:async()=>pair,
    download:vi.fn(async(f:{key:string})=>{if(f.key==='f1') throw Error('private');return Buffer.from('选定原文');})};
  const a=await setup({documents},documentsProfile);
  await a.c.receive(request());await a.c.idle();
  expect(a.execute).not.toHaveBeenCalled();
  const last=a.notes.at(-1)!;
  expect(last.text).toContain('乙.txt');
  expect(last.text).not.toContain('private');
  await a.c.shutdown();
  const b=await setup({documents},documentsProfile);
  await expect(b.c.material(msg.chatId,'other',last.token!,'partial')).rejects.toThrow();
  await b.c.material(msg.chatId,msg.senderId,last.token!,'partial');await b.c.idle();
  expect(b.execute.mock.calls[0]![0]).toContain('选定原文');
  expect(b.execute.mock.calls[0]![0]).toContain('排除以下未读文件');
  expect(await readFile(b.path,'utf8')).not.toContain('选定原文');
  expect(documents.download).toHaveBeenCalledTimes(2);
});
it.each([true,false])('prefers a direct file over history with attached=%s',async attached=>{
  const recent=vi.fn(async()=>({files:pair,partial:false})),direct=vi.fn(async()=>pair.slice(0,1));
  const {c,execute}=await setup({documents:{recent,direct,download:async()=>Buffer.from('第一份')}},documentsProfile);
  await c.receive({...request(),content:'请参考刚发的文件',attached});await c.idle();
  expect(direct).toHaveBeenCalledWith(attached?'m1':'draft',undefined);
  expect(recent).not.toHaveBeenCalled();
  expect(execute.mock.calls[0]![0]).toContain('第一份');
});

it('pauses on a single quoted attachment when the request needs three files',async()=>{
  const documents={recent:vi.fn(async()=>({files:pair,partial:false})),direct:async()=>pair.slice(0,1),
    download:vi.fn(async()=>Buffer.from('secret'))};
  const {c,notes,execute}=await setup({documents},documentsProfile);
  await c.receive({...request(),content:'请参考刚发的三份文件'});await c.idle();
  expect(notes.at(-1)?.text).toContain('不匹配');
  expect(documents.recent).not.toHaveBeenCalled();
  expect(documents.download).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
});
it('blocks disabling documents during selection and allows it after cancellation',async()=>{
  const documents={recent:async()=>({files:pair,partial:false}),direct:async()=>[],download:vi.fn(async()=>Buffer.from('secret'))};
  const a=await setup({documents},documentsProfile);
  await a.c.receive(recentRequest);await a.c.idle();await a.c.shutdown();
  await expect(setup({documents})).rejects.toThrow('Pending documents');
  const b=await setup({documents},documentsProfile);
  await b.c.material(msg.chatId,msg.senderId,a.notes.at(-1)!.token!,'cancel');
  await b.c.shutdown();
  const d=await setup({documents});
  await d.c.receive({...recentRequest,messageId:'disabled'});await d.c.idle();
  expect(documents.download).not.toHaveBeenCalled();
  expect(d.execute.mock.calls[0]![0]).toBe(recentRequest.content);
});
it('validates enabled bindings and leaves legacy configs unchanged',()=>{
  const base={appId:'cli_test',ownerOpenId:msg.senderId,appSecretEnv:'APP',entryChatId:'oc_entry',endpoint:'ws://127.0.0.1:1234',
    registryFile:join(dir,'registry'),stateDir:dir,connectionFile:join(dir,'lease'),projects:[{key:'demo',projectId:'p',projectRoot:dir}]};
  const parse=(b:unknown)=>parseTopicConfig({...base,experience:{version:1,bindings:[b]}});
  expect(parseTopicConfig(base).experience).toBeUndefined();
  expect(parse({...profile,attachments:'documents'}).experience?.bindings[0]?.attachments).toBe('documents');
  expect(()=>parse({...profile,attachments:'documents',quotedText:false})).toThrow();
  expect(()=>parse({...profile,desktopSync:'final'})).toThrow();
  for(const desktopSync of ['preview','manual']) {
    expect(parse({...profile,desktopSync}).experience?.bindings[0]).toMatchObject({desktopSync});
  }
  expect(()=>parse({...profile,desktopSync:'auto'})).toThrow();
  expect(()=>validateTopicScope(parse(profile),[])).toThrow();
  expect(()=>validateTopicScope(parse(profile),[{...binding(),stage:'active',projectKey:'demo',requestId:'r',title:'demo',createdAt:'',updatedAt:''}])).not.toThrow();
});
