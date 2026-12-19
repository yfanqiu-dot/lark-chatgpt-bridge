import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { prepareDeployment, verifyDeployment, type DeploymentSpec } from '../../../src/desktop/deployment';
import { prepareManagedService, readManagedService } from '../../../src/desktop/managed-service';
import { prepareColdRuntime, verifyColdRuntimePlan } from '../../../src/desktop/runtime-supervisor';
import { prepareExperienceStage, prepareStateRelocation, verifyStateParity } from '../../../src/desktop/state-relocation';
import { TopicRegistry } from '../../../src/desktop/topics';
import { intakeBinding, intakePath } from '../../../src/desktop/topic-intake';
import { initialState, syncBinding, syncPath } from '../../../src/desktop/sync-journal';
import { prepareDesktopUpgrade, reviewDesktopUpgrade } from '../../../src/desktop/desktop-upgrade';
import { collectDesktopTools } from '../../../src/desktop/windows-tools';

let dir: string;
beforeEach(async () => { dir = await realpath(await mkdtemp(join(tmpdir(), 'bridge-move-'))); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const save = (file: string, data: unknown) => writeFile(file, JSON.stringify(data), 'utf8');
const load = async (file: string) => JSON.parse(await readFile(file,'utf8'));

async function fixture() {
  const projectRoot = join(dir, 'office'), sourceTree = join(projectRoot, 'old-checkout');
  const state = join(sourceTree, '.p3-local'), registryFile = join(state, 'topics-registry.json');
  const stateDir = join(state, 'ledgers'), connectionFile = join(sourceTree, '.p4-local', 'connection.json');
  const root = join(dir, 'program'), config = join(dir, 'config'), stage = join(dir, 'original-stage');
  const desktopVersion = '26.1007.2314.0';
  const desktopExe = join(dir, 'OpenAI.Codex_' + desktopVersion + '_x64__2p2nqsd0c76g0', 'app', 'ChatGPT.exe');
  const codexBinary = join(dir, 'codex.exe');
  const programs = ['bin/lark-chatgpt-runtime-supervisor.mjs','bin/desktop-cold-launch.ps1','dist/desktop-runtime-supervisor.js',
    'bin/desktop-runtime-control.ps1','bin/lark-chatgpt-host.mjs','bin/lark-chatgpt-topics.mjs','bin/desktop-package-broker.ps1',
    'bin/desktop-package-broker-task.ps1','bin/desktop-service-start.ps1'].map(p => join(root,p));
  const projects = [{key:'primary',projectId:'one',projectRoot},{key:'other',projectId:'two',projectRoot:join(projectRoot,'second')}];
  for (const path of [stateDir,dirname(connectionFile),config,dirname(desktopExe),join(root,'bin'),join(root,'dist'),projects[1]!.projectRoot]) {
    await mkdir(path,{recursive:true});
  }
  const spec: DeploymentSpec = {scope:'registered-topics',codeRevision:'a'.repeat(40),artifactFiles:programs,
    hostConfigFile:join(config,'host.json'),topicConfigFile:join(config,'topics.json'),expectedToolNames:['list_projects','old_tool'],
    legacy:{profile:'test',scheduledTaskName:'LarkChannelBridge.Bot.test',executable:join(dir,'node.exe'),entryPoint:join(dir,'old.mjs'),configFiles:[]}};
  for (const path of [...programs,desktopExe,codexBinary,spec.legacy.executable,spec.legacy.entryPoint]) await writeFile(path,'mock','utf8');
  await mkdir(join(root,'tools'));
  for(const path of ['dist/desktop-topics.js','tools/document-worker.mjs']) {
    await writeFile(join(root,path),'mock','utf8');programs.push(join(root,path));
  }
  const identity = {appId:'cli_test',ownerOpenId:'ou_test',entryChatId:'oc_entry'};
  const endpoint = 'ws://127.0.0.1:9000/';
  const fixed = ['entry','dm'].map(id => ({chatId:'oc_'+id,threadId:'thread-'+id,projectKey:'primary',stateFile:join(state,id+'.json')}));
  const topics = {...identity,appSecretEnv:'SYNTHETIC',projects,endpoint,connectionFile,registryFile,stateDir,
    existing:fixed[0]!,directControl:fixed[1]!,allowTopicCreation:true,appSecret:'IGNORED_VALUE'};
  await save(spec.topicConfigFile,topics);
  await save(spec.hostConfigFile,{desktopExe,desktopVersion,codexBinary,codexSha256:sha('mock'),projectRoot,endpoint,
    backendEndpoint:'ws://127.0.0.1:9001/',connectionFile,topicRegistryFile:registryFile,topicProjects:projects});
  const rows = Array.from({length:11},(_,i) => {
    const p = projects[i%2]!;
    return {requestId:'r'+i,title:'Synthetic '+i,chatId:'oc_topic'+i,threadId:'thread-'+i,stage:'active',
      projectKey:p.key,projectRoot:p.projectRoot,projectId:p.projectId};
  });
  const writeLedger = async (r: {chatId:string;threadId:string;projectKey:string}, file: string) => {
    const p = projects.find(p => p.key===r.projectKey)!;
    const binding = {appId:identity.appId,chatId:r.chatId,ownerOpenId:identity.ownerOpenId,projectId:p.projectId,projectRoot:p.projectRoot,threadId:r.threadId};
    await save(file,{version:1,binding,messages:[{messageId:'m1',prompt:'synthetic',replyInThread:false,state:'completed',
      result:'saved',deliveryAttempted:true,turnId:'native',reconciliation:{version:1,priorState:'uncertain',nativeStatus:'completed',
      nativeTurnId:'native',nativeResult:'verified',verifiedAt:1,evidenceSha256:'b'.repeat(64)}}]});
  };
  for (const r of fixed) await writeLedger(r,r.stateFile);
  for (const r of rows.slice(0,10)) await writeLedger(r,join(stateDir,r.chatId+'.json'));
  const approvals = registryFile+'.approvals.json', retired = registryFile+'.retired.json';
  await save(registryFile,{version:1,topics:rows.slice(0,10)});
  await save(approvals,{version:1,binding:identity,cards:[{chatId:'oc_entry',token:'t1',messageId:'a1',state:'closed'}]});
  const evidenceFile=join(dir,'proof.json');
  await save(evidenceFile,{version:1});
  await save(retired,{version:1,topics:rows.slice(0,7).map(({requestId,chatId,threadId}) =>
    ({requestId,chatId,threadId,reason:'test',retiredAt:'2026-01-01T00:00:00Z',evidenceFile}))});
  await prepareDeployment(spec,stage);
  // One topic was appended after the historical manifest was sealed.
  await writeLedger(rows[10]!,join(stateDir,rows[10]!.chatId+'.json'));
  await save(registryFile,{version:1,topics:rows});
  await save(join(state,'ignored.secret.json'),{data:'DO_NOT_COPY'});
  await save(join(dirname(connectionFile),'old-proof.json'),{lease:'stale'});
  return {source:{stage,manifestSha256:sha(await readFile(join(stage,'manifest.json')))}, root,
    destination:join(dir,'independent'), sourceTree, topics, retired, approvals, desktopExe};
}

const pilot={chatId:'oc_topic7',threadId:'thread-7',receipt:'card',quotedText:true,attachments:'documents',desktopSync:'preview',gapCheck:'manual'};
it('stages one visible group and rolls back from the latest state, including both private journals',async()=>{
  const f=await fixture();
  const enabled=await prepareExperienceStage({source:f.source,bindings:[pilot]},f.destination);
  const live=await verifyDeployment(enabled.target.stage);
  expect(live.topics.experience?.bindings).toEqual([pilot]);
  expect((await verifyDeployment(f.source.stage)).topics.experience).toBeUndefined();
  const {binding,file}=live.ledgers.find(l=>l.binding.chatId===pilot.chatId)!;
  const ledger=await load(file);
  ledger.messages.push({messageId:'fresh',prompt:'new work',replyInThread:false,state:'completed',result:'finished',receipt:'om_new',deliveryAttempted:true});
  await save(file,ledger);
  const intake={version:1,binding:intakeBinding(binding),tasks:[{messageId:'cancel',state:'cancelled',text:'',replyInThread:false}]};
  await save(intakePath(live.topics.registryFile,pilot.chatId),intake);
  const sync=initialState(syncBinding(binding),'preview',1);
  await save(syncPath(live.topics.registryFile,pilot.chatId),sync);
  await expect(verifyStateParity(f.source,enabled.target,enabled.stateDigest)).rejects.toThrow('diverged');
  const rollback=await prepareExperienceStage({source:enabled.target,bindings:[]},join(dir,'rollback'));
  const next=await verifyDeployment(rollback.target.stage);
  expect(next.topics.experience).toBeUndefined();
  expect(await load(next.ledgers.find(l=>l.binding.chatId===pilot.chatId)!.file)).toEqual(ledger);
  expect(await load(intakePath(next.topics.registryFile,pilot.chatId))).toEqual(intake);
  expect(await load(syncPath(next.topics.registryFile,pilot.chatId))).toEqual(sync);
  expect(rollback.servicesChanged).toBe(false);
  await rename(syncPath(next.topics.registryFile,pilot.chatId),join(dir,'preserved-journal'));
  await expect(verifyDeployment(rollback.target.stage)).rejects.toThrow('missing a previously registered');
},20000);
it('rejects retired groups, changes to other settings, unknown modes and pending intake before staging',async()=>{
  const f=await fixture();
  for(const change of [{bindings:[{...pilot,chatId:'oc_topic1',threadId:'thread-1'}]},{bindings:[pilot],endpoint:'any'},
    {bindings:[{...pilot,desktopSync:'final'}]},{bindings:[{...pilot,threadId:'thread-8'}]}])
    await expect(prepareExperienceStage({source:f.source,...change},f.destination)).rejects.toThrow();
  const enabled=await prepareExperienceStage({source:f.source,bindings:[pilot]},f.destination);
  const {topics,ledgers}=await verifyDeployment(enabled.target.stage);
  const {binding}=ledgers.find(l=>l.binding.chatId===pilot.chatId)!;
  await save(intakePath(topics.registryFile,pilot.chatId),{version:1,binding:intakeBinding(binding),
    tasks:[{messageId:'pending',text:'pending',replyInThread:false,state:'received'}]});
  await expect(prepareExperienceStage({source:enabled.target,bindings:[]},join(dir,'bad'))).rejects.toThrow('Outstanding intake');
},20000);

it('preserves desktop sync receipts on relocation and blocks uncertain segments',async()=>{
  const f=await fixture();
  const {topics,ledgers}=await verifyDeployment(f.source.stage);
  const {binding}=ledgers.find(l=>l.binding.chatId==='oc_topic1')!;
  const path=syncPath(topics.registryFile,binding.chatId);
  const data=initialState(syncBinding(binding),'manual',1);
  data.candidates.push({id:'123456abcdef',turn:'turn',started:3,completed:4,digest:'e'.repeat(64),
    attempts:[{kind:'share',total:1,parts:[{state:'confirmed',receipt:'om_receipt'}]}]});
  await save(path,data);
  const copy=await prepareStateRelocation(f.source,f.destination);
  const next=await verifyDeployment(copy.target.stage);
  expect(await load(syncPath(next.topics.registryFile,binding.chatId))).toEqual(data);
  data.candidates[0]!.attempts[0]!.parts=[{state:'attempted'}];
  await save(path,data);
  await expect(prepareStateRelocation(f.source,join(dir,'unconfirmed'))).rejects.toThrow('Outstanding desktop share');
});
it('moves intake journals with the registry and rejects work without the original profile',async()=>{
  const f=await fixture();
  const {topics,ledgers}=await verifyDeployment(f.source.stage);
  const {binding}=ledgers.find(l=>l.binding.chatId==='oc_topic1')!;
  const file=intakePath(topics.registryFile,binding.chatId);
  const data={version:1,binding:intakeBinding(binding),tasks:[{messageId:'cancelled',text:'',replyInThread:false,state:'cancelled'}]};
  await save(file,data);
  const copy=await prepareStateRelocation(f.source,f.destination);
  const next=await verifyDeployment(copy.target.stage);
  expect(await load(intakePath(next.topics.registryFile,binding.chatId))).toEqual(data);
  await save(file,{...data,tasks:[{messageId:'pending',text:'prepare',replyInThread:false,state:'received'}]});
  await expect(verifyDeployment(f.source.stage)).rejects.toThrow('Pending intake');
});

it('reads every catalog page including the required tool on the last page', async()=>{
  expect(await collectDesktopTools(async ({cursor})=>cursor==='last'?{tools:[{name:'list_projects'}]}:
    {tools:[{name:'first'}],nextCursor:'last'})).toEqual(['first','list_projects']);
});
it.each(['cycle','badPage','duplicate','blank','limit','badCursor'])('rejects incomplete catalog on %s',async kind=>{
  let pages=0;
  await expect(collectDesktopTools(async()=>{
    pages++;
    if(kind==='badPage')return {};
    return {tools:[{name:kind==='blank'?' ':kind==='duplicate'?'same':'tool'+pages}],
      nextCursor:kind==='badCursor'?42:kind==='cycle'?'same':String(pages)};
  })).rejects.toThrow();
  expect(pages).toBeLessThanOrEqual(16);
});
async function upgradedFixture(){
  const f=await fixture(),desktopVersion='26.1212.1000.0';
  const app=join(dir,'OpenAI.Codex_'+desktopVersion+'_x64__2p2nqsd0c76g0','app');
  await mkdir(join(app,'resources'),{recursive:true});
  await rm(f.desktopExe);await rm(join(dir,'codex.exe'));
  const desktopExe=join(app,'ChatGPT.exe'),cli=join(app,'resources','codex.exe');
  await writeFile(desktopExe,'desktop','utf8');await writeFile(cli,'cli','utf8');
  const observed={desktopVersion,desktopExe,desktopSha256:sha('desktop'),codexSha256:sha('cli'),expectedToolNames:['new_tool','list_projects']};
  const review=await reviewDesktopUpgrade(f.source,observed);
  return {...f,observed,review,cli};
}
it('reviews same-count drift and seals a new baseline before relocation, preserving old paths and appended bindings',async()=>{
  const f=await upgradedFixture();
  expect(f.review).toMatchObject({toolCount:2,removed:['old_tool'],added:['new_tool'],originalBindings:12});
  f.observed.expectedToolNames.reverse();
  const result=await prepareDesktopUpgrade(f.source,f.observed,f.review.reviewSha256,f.destination);
  expect(result).toMatchObject({bindings:13,servicesChanged:false});
  const d=await verifyDeployment(result.target.stage);
  expect(d.topics.registryFile).toBe(f.topics.registryFile);
  expect(d.host.desktopVersion).toBe(f.observed.desktopVersion);
  expect(d.snapshot.spec.expectedToolNames).toEqual(['list_projects','new_tool']);
  await expect(verifyDeployment(f.source.stage)).rejects.toThrow();
  const moved=await prepareStateRelocation(result.target,join(dir,'moved'));
  await verifyStateParity(result.target,moved.target,result.stateDigest);
});
it.each(['approval','catalog','required','duplicate','desktop','cli','backup','artifact','manifest','overlap','lock','existing','original'])('blocks unsafe upgrade on %s',async kind=>{
  const f=await upgradedFixture();
  if(kind==='approval')f.review.reviewSha256='0'.repeat(64);
  if(kind==='catalog')f.observed.expectedToolNames[0]='different';
  if(kind==='required')f.observed.expectedToolNames.pop();
  if(kind==='duplicate')f.observed.expectedToolNames.push('new_tool');
  if(kind==='desktop')await writeFile(f.observed.desktopExe,'changed','utf8');
  if(kind==='cli')await writeFile(f.cli,'changed','utf8');
  if(kind==='backup')await save(join(f.source.stage,'host.json'),{});
  if(kind==='artifact')await writeFile(join(f.root,'bin','desktop-service-start.ps1'),'changed','utf8');
  if(kind==='manifest')f.source.manifestSha256='0'.repeat(64);
  if(kind==='overlap')f.destination=join(f.sourceTree,'bad');
  if(kind==='lock')await mkdir(f.topics.registryFile+'.lock');
  if(kind==='existing')await mkdir(f.destination);
  if(kind==='original')await writeFile(f.desktopExe,'tampered','utf8');
  await expect(prepareDesktopUpgrade(f.source,f.observed,f.review.reviewSha256,f.destination)).rejects.toThrow();
});
it('re-seals all current bindings and a fresh cold plan without the source checkout, then verifies a no-write fallback', async () => {
  const {source,root,destination,sourceTree,topics} = await fixture();
  const before = await verifyDeployment(source.stage);
  expect(before.snapshot.bindings).toHaveLength(12);
  const primary = await prepareManagedService(source.stage,join(dir,'old-service'),root);
  const copy = await prepareStateRelocation(source,destination);
  expect(copy).toMatchObject({files:16,retired:7,servicesChanged:false});
  const parked = join(dir,'offline');
  await rename(sourceTree,parked);
  const after = await verifyDeployment(copy.target.stage);
  expect(after.snapshot.bindings).toHaveLength(13);
  expect(after.ledgers.map(l=>[l.binding,l.sha256])).toEqual(before.ledgers.map(l=>[l.binding,l.sha256]));
  expect(after.ledgers.every(l=>l.deliveryReceiptsUnconfirmed===1)).toBe(true);
  expect(after.topics.projects).toEqual(topics.projects);
  expect(JSON.stringify(after)).not.toContain('old-checkout');
  expect(await readFile(after.snapshot.spec.topicConfigFile,'utf8')).not.toContain('IGNORED_VALUE');
  expect(await readdir(join(destination,'runtime'))).toEqual([]);
  expect(await readdir(join(destination,'state'))).toHaveLength(6);
  const registry = new TopicRegistry(after.topics.registryFile);
  await registry.load(true);
  expect(await registry.visible()).toHaveLength(4);
  const service = await prepareManagedService(copy.target.stage,join(destination,'service'),root);
  expect(service).toMatchObject({servicesChanged:false,startupInstalled:false});
  const m = await readManagedService(service.manifestFile,service.manifestSha256);
  const prepared = await prepareColdRuntime(m.sourceStage,join(destination,'run'),root,undefined,'new-only',{mode:m.serviceMode});
  const plan = await verifyColdRuntimePlan(prepared.planFile,prepared.planSha256);
  const cold = await verifyDeployment(plan.stage);
  expect(cold.topics.connectionFile).toBe(join(plan.directory,'connection.json'));
  expect(cold.topics.registryFile).toBe(after.topics.registryFile);
  expect(await readdir(m.directory)).toEqual(['service.json']);
  await rename(parked,sourceTree);
  await verifyStateParity(source,copy.target,copy.stateDigest);
  expect((await readManagedService(primary.manifestFile,primary.manifestSha256)).sourceStage).toBe(source.stage);
  expect((await verifyDeployment(source.stage)).ledgers).toEqual(before.ledgers);
});

it.each(['source','target'] as const)('blocks fallback after a new %s message', async side => {
  const {source,destination} = await fixture();
  const copy = await prepareStateRelocation(source,destination);
  const file = (await verifyDeployment((side==='source'?source:copy.target).stage)).topics.directControl!.stateFile;
  const data = await load(file);
  data.messages.push({messageId:'m2',prompt:'new',replyInThread:false,state:'completed',result:'done',receipt:'r'});
  await save(file,data);
  await expect(verifyStateParity(source,copy.target,copy.stateDigest)).rejects.toThrow('diverged');
  expect((await load(file)).messages).toHaveLength(2);
});

it.each(['stale desktop','wrong proof','active lock','connection','pending approval','invalid retirement','dependent evidence','orphan','unfinished topic',
  'uncertain','unsent','binding drift','missing journal','project destination'])('rejects %s before copying', async issue => {
  const {source,destination,topics,retired,approvals,desktopExe} = await fixture();
  let target = destination;
  const file = topics.existing.stateFile, data = await load(file);
  switch(issue) {
    case 'stale desktop': await rename(desktopExe,desktopExe+'.old'); break;
    case 'wrong proof': source.manifestSha256='0'.repeat(64); break;
    case 'active lock': await mkdir(topics.registryFile+'.lock'); break;
    case 'connection': await save(topics.connectionFile,{active:true}); break;
    case 'pending approval': {const a=await load(approvals);a.cards[0].state='open';await save(approvals,a);break;}
    case 'invalid retirement': {const r=await load(retired);r.topics[0].threadId='other';await save(retired,r);break;}
    case 'dependent evidence': {
      const r=await load(retired);
      r.topics[0].evidenceFile=join(dirname(topics.registryFile),'ignored.secret.json');
      await save(retired,r);
      break;
    }
    case 'orphan': await save(join(topics.stateDir,'extra.json'),{}); break;
    case 'unfinished topic': {const r=await load(topics.registryFile);r.topics.at(-1).stage='chat_ready';await save(topics.registryFile,r);break;}
    case 'uncertain': delete data.messages[0].reconciliation;data.messages[0].state='uncertain';await save(file,data);break;
    case 'unsent': data.messages[0].deliveryAttempted=false;await save(file,data);break;
    case 'binding drift': data.binding.threadId='other';await save(file,data);break;
    case 'missing journal': await rename(approvals,approvals+'.old');break;
    case 'project destination': target=join(topics.projects[0]!.projectRoot,'new');break;
  }
  await expect(prepareStateRelocation(source,target)).rejects.toThrow();
  await expect(readdir(target)).rejects.toMatchObject({code:'ENOENT'});
});

it('never overwrites a previous copy or restores changed retirement data', async () => {
  const {source,destination} = await fixture();
  const copy = await prepareStateRelocation(source,destination);
  await expect(prepareStateRelocation(source,destination)).rejects.toMatchObject({code:'EEXIST'});
  await save(join(destination,'state','topics-registry.json.retired.json'),{version:1,topics:[]});
  await expect(verifyStateParity(source,copy.target,copy.stateDigest)).rejects.toThrow('diverged');
});
