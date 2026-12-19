import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, realpath, mkdir, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { WebSocket, WebSocketServer } from 'ws';
import lockfile from 'proper-lockfile';
import { writeFileAtomic } from '../platform/atomic-write';
import { DesktopRpc, loopbackEndpoint } from './rpc';
import { desktopToolOverrides, prepareResumeTools } from './resume-tools';
import { cleanDesktopEnvironment, desktopPipes, desktopToolCatalog } from './windows-tools';
import { DesktopReadiness, type ReadinessSnapshot } from './readiness';
import { launchPackagedDesktop, type PackagedDesktop } from './packaged-desktop';
import {ListenerOwnerLease} from './listener-owner';

export interface HostConfig { codexBinary: string; codexSha256: string; desktopExe: string; desktopVersion: string; projectRoot: string; endpoint: string; backendEndpoint: string; connectionFile: string; desktopQuitPolicy?: 'stop-with-desktop'; toolBindings?: Array<{threadId: string; projectId: string | null}>; topicRegistryFile?: string; topicProjects?: Array<{projectId: string; projectRoot: string}> }
export function isCleanManagedDesktopExit(policy:HostConfig['desktopQuitPolicy'],verified:boolean,stopping:boolean,desktop:{exitCode:number|null;signalCode:NodeJS.Signals|null},server:{exitCode:number|null;signalCode:NodeJS.Signals|null},serverError?:Error):boolean{
  return policy==='stop-with-desktop' && verified && !stopping && desktop.exitCode===0 && desktop.signalCode===null && server.exitCode===null && server.signalCode===null && !serverError;
}
const exec = promisify(execFile);
const sleep = (ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
// The CLI accepts a socket address, while WebSocket clients accept a URL ending in '/'.
export function appServerArgs(endpoint: string): string[] {
  const address = new URL(loopbackEndpoint(endpoint));
  return ['-c','features.code_mode_host=true','app-server','--listen',`ws://${address.host}`,'-c','plugins.codex-app-tools@openai-bundled.mcp_servers.codex_app.enabled=true'];
}
function launchAppServer(cfg: HostConfig, env: NodeJS.ProcessEnv) {
  const child=spawn(cfg.codexBinary,appServerArgs(cfg.backendEndpoint),{env,cwd:cfg.projectRoot,windowsHide:true,stdio:['ignore','ignore','pipe']});
  let startupError: Error | undefined, startupStderr='';
  const collect=(data: Buffer)=>{startupStderr=(startupStderr+data.toString()).slice(-4000);};
  child.stderr!.on('data',collect);
  child.on('error',e=>{startupError=e;});
  return {child, async ready() {
    try {
      for(let i=0;i<50;i++) {
        if(startupError)throw startupError;
        if(child.exitCode!==null || child.signalCode!==null)throw new Error(`Owned App Server exited before readiness (code ${child.exitCode}, signal ${child.signalCode}): ${startupStderr.trim()}`);
        try {const response=await fetch(`http://${new URL(cfg.backendEndpoint).host}/readyz`,{signal:AbortSignal.timeout(1000)});if(response.ok)return;}catch{}
        await sleep(200);
      }
      throw new Error('Shared server did not become ready');
    } finally { child.stderr!.removeListener('data',collect);child.stderr!.resume();startupStderr=''; }
  }, error:()=>startupError};
}
export function unexpectedChildExit(name: string, child: {exitCode: number | null; signalCode: NodeJS.Signals | null}, startupError?: Error): Error {
  return new Error(`${name} exited during shared desktop session (code ${child.exitCode}, signal ${child.signalCode})${startupError ? `: ${startupError.message}` : ''}`);
}
export async function restoreOrdinaryDesktop(cfg:HostConfig):Promise<void> {
  await rm(`${cfg.connectionFile}.restored.json`,{force:true});
  const ordinary=await launchPackagedDesktop(cfg);
  try{
    const until=Date.now()+60_000;
    let lastProbe='No tool probe completed';
    while(Date.now()<until){
      await ordinary.refresh();
      if(ordinary.exitCode!==null)throw unexpectedChildExit('Ordinary desktop',ordinary);
      let verified=false;
      try{
        const candidates=await desktopPipes(ordinary.pid,cfg.desktopExe);
        const matches=[];
        const failures:string[]=[];
        for(const c of candidates){
          try{if((await desktopToolCatalog(join(dirname(cfg.desktopExe),'resources/plugins/openai-bundled/plugins/codex-app-tools'),c.pipe)).includes('list_projects'))matches.push(c);}
          catch(e){failures.push(String(e));}
        }
        lastProbe=`${candidates.length} pipe candidates, ${matches.length} matching tool catalogs${failures.length?`; ${failures.join('; ')}`:''}`;
        verified=matches.length===1;
      }catch(e){lastProbe=String(e);}
      if(verified){
        await ordinary.detach();
        await writeFileAtomic(`${cfg.connectionFile}.restored.json`,JSON.stringify({desktopPid:ordinary.pid,desktopVersion:cfg.desktopVersion,verifiedAt:Date.now(),packageIdentityVerified:true,toolsVerified:true}));
        console.log('Ordinary packaged desktop and tool catalog verified.');return;
      }
      await sleep(1000);
    }
    throw new Error(`Ordinary desktop tools did not become ready within 60 seconds: ${lastProbe}`);
  }catch(e){await ordinary.stop();throw e;}
}
export async function checkAppServer(cfg: HostConfig): Promise<void> {
  const server=launchAppServer(cfg,cleanDesktopEnvironment(process.env));
  try {await server.ready();}
  finally {if(!await stopOwnedChild(server.child))throw new Error('App Server preflight child did not exit');}
}
export async function stopOwnedChild(child?: ReturnType<typeof spawn>): Promise<boolean> {
  if(!child)return true;
  const exited=child.exitCode!==null || child.signalCode!==null || !child.pid || await new Promise<boolean>(resolve=>{
    const timer=setTimeout(()=>{child.removeListener('exit',done);resolve(false);},5000);
    const done=()=>{clearTimeout(timer);resolve(true);};
    child.once('exit',done);child.kill();
  });
  // A descendant may retain the writer after the direct child has exited.
  // This channel only drains startup diagnostics and is not an exit proof.
  if(exited)child.stderr?.destroy();
  return exited;
}
export async function validateHostConfig(raw: HostConfig): Promise<HostConfig> {
  if(raw.desktopQuitPolicy!==undefined && raw.desktopQuitPolicy!=='stop-with-desktop')throw new Error('Invalid desktop quit policy');
  for(const key of ['codexBinary','desktopExe','projectRoot','connectionFile'] as const) if(typeof raw[key] !== 'string' || !isAbsolute(raw[key])) throw new Error(`${key} must be an absolute path`);
  const cfg = {...raw, endpoint:loopbackEndpoint(raw.endpoint),backendEndpoint:loopbackEndpoint(raw.backendEndpoint)};
  if(cfg.endpoint===cfg.backendEndpoint)throw new Error('Proxy and backend addresses must differ');
  cfg.codexBinary=await realpath(cfg.codexBinary);cfg.desktopExe=await realpath(cfg.desktopExe);cfg.projectRoot=await realpath(cfg.projectRoot);
  if(!/^[a-f0-9]{64}$/i.test(cfg.codexSha256)||createHash('sha256').update(await readFile(cfg.codexBinary)).digest('hex')!==cfg.codexSha256.toLowerCase())throw new Error('Codex binary hash differs from verified version');
  const match=/[\\/]OpenAI\.Codex_([0-9.]+)_x64__2p2nqsd0c76g0[\\/]app[\\/]ChatGPT\.exe$/i.exec(cfg.desktopExe);
  if(!match || match[1]!==cfg.desktopVersion)throw new Error('Installed desktop version differs from configured version');
  if(cfg.toolBindings !== undefined && (!Array.isArray(cfg.toolBindings) || cfg.toolBindings.length>10 || cfg.toolBindings.some(b=>!b || typeof b.threadId!=='string' || !/^[\w-]+$/.test(b.threadId) || (b.projectId!==null && (typeof b.projectId!=='string' || !/^[\w-]+$/.test(b.projectId)))) || new Set(cfg.toolBindings.map(b=>b.threadId)).size!==cfg.toolBindings.length))throw new Error('Invalid tool bindings');
  if(cfg.topicRegistryFile !== undefined && (!isAbsolute(cfg.topicRegistryFile) || !Array.isArray(cfg.topicProjects) || !cfg.topicProjects.length || cfg.topicProjects.some(p=>!p || typeof p.projectId!=='string' || !p.projectId || typeof p.projectRoot!=='string' || !isAbsolute(p.projectRoot))))throw new Error('Invalid topic registry or project allowlist');
  if(cfg.topicRegistryFile === undefined && cfg.topicProjects !== undefined)throw new Error('Topic projects require a registry file');
  if(cfg.topicProjects)cfg.topicProjects=await Promise.all(cfg.topicProjects.map(async p=>({...p,projectRoot:await realpath(p.projectRoot)})));
  return cfg;
}

/** Only a saved topic in the host allowlist may receive desktop tool wiring. */
export async function registeredTopicBinding(cfg: HostConfig, threadId: string, readThread: (id: string) => Promise<any>): Promise<boolean> {
  if(!cfg.topicRegistryFile || !cfg.topicProjects)return false;
  let saved: any;
  try{saved=JSON.parse(await readFile(cfg.topicRegistryFile,'utf8'));}
  catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}
  if(saved.version!==1 || !Array.isArray(saved.topics))throw new Error('Malformed topic registry for host');
  const row=saved.topics.find((r:any)=>r?.threadId===threadId && ['thread_ready','chat_creating','chat_ready','active'].includes(r.stage));
  if(!row)return false;
  const allowed=cfg.topicProjects.find(p=>p.projectId===row.projectId && resolve(p.projectRoot)===resolve(row.projectRoot));
  if(!allowed)throw new Error('Topic project is not allowed by host');
  const thread=await readThread(threadId);
  if(thread?.id!==threadId || thread.projectId!==allowed.projectId || resolve(await realpath(thread.cwd))!==resolve(allowed.projectRoot))throw new Error('Topic task identity changed');
  return true;
}

/** Owns only its child server/desktop. Start with the ordinary desktop closed. */
export async function runDesktopHost(cfg: HostConfig): Promise<'managed-closed'|undefined> {
  if(process.platform!=='win32')throw new Error('Desktop host currently requires Windows');
  const env=cleanDesktopEnvironment(process.env);
  const running=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process -Filter \"Name = 'ChatGPT.exe'\" | Where-Object { $_.ExecutablePath -like '*OpenAI.Codex_*' -and $_.CommandLine -notmatch '--type=' }).Count"],{windowsHide:true,env,timeout:20_000});
  if(Number(running.stdout.trim())!==0)throw new Error('Close the ordinary Codex desktop before starting the shared host. No existing process was stopped.');
  await mkdir(dirname(cfg.connectionFile),{recursive:true});
  if(cfg.desktopQuitPolicy && (!/^[a-f0-9-]{36}$/.test(process.env.BRIDGE_SUPERVISOR_RUN_ID??'') || process.env.BRIDGE_SUPERVISOR_OWNER_LEASE_FILE!==join(dirname(cfg.connectionFile),'broker-owner.json')))throw new Error('Managed host requires its supervisor owner lease');
  const managedOwner=cfg.desktopQuitPolicy?new ListenerOwnerLease(process.env.BRIDGE_SUPERVISOR_OWNER_LEASE_FILE!,process.env.BRIDGE_SUPERVISOR_RUN_ID!):undefined;
  await managedOwner?.assert();
  const release=await lockfile.lock(cfg.connectionFile,{realpath:false,retries:0});
  const backendUrl=new URL(cfg.backendEndpoint),proxyUrl=new URL(cfg.endpoint);
  const children = new Set<WebSocket>();
  let stopping=false;
  let cleanDesktopQuit=false;
  let leaseWrites: Promise<void> = Promise.resolve();
  let disconnect:{at:number;revision:number}|undefined;
  const invalidate = (snapshot?: ReadinessSnapshot, reason: 'desktop_readiness_changed'|'host_starting'|'lease_refresh_failed' = 'desktop_readiness_changed', errorSha256?: string) => {
    if(stopping)return;
    const observedAt=Date.now();
    // Keep the original deadline even if initialize replaces the close evidence between polls.
    if(snapshot?.lastChange==='desktop connection closed' && snapshot.initialized && snapshot.projectsRead
      && snapshot.configurationObserved && !snapshot.configurationFailures && !disconnect){
      disconnect={at:observedAt,revision:snapshot.revision};
    }
    const evidence={version:1,runId:process.env.BRIDGE_SUPERVISOR_RUN_ID??null,hostPid:process.pid,observedAt,reason,readiness:snapshot??null,disconnect,...(errorSha256?{errorSha256}:{})};
    leaseWrites=leaseWrites.then(async()=>{
      // Withdraw first. Diagnostic I/O never keeps an obsolete lease alive or
      // supplies an alternative readiness proof. No request/response bodies.
      await rm(cfg.connectionFile,{force:true});
      try{await writeFileAtomic(`${cfg.connectionFile}.invalidation.json`,JSON.stringify(evidence));}
      catch{console.error('Lease invalidation evidence unavailable.');}
    });
    void leaseWrites.catch(e => { console.error('Lease invalidation failed:',String(e));stopping=true; });
  };
  const readiness=new DesktopReadiness(invalidate);
  let proxy: WebSocketServer | undefined;
  let desktop: PackagedDesktop | undefined;
  const appServer=launchAppServer(cfg,env),server=appServer.child;
  const pluginDir=join(dirname(cfg.desktopExe),'resources/plugins/openai-bundled/plugins/codex-app-tools');
  const toolThreads=new Set((cfg.toolBindings??[]).map(b=>b.threadId));
  let earlyTools: Promise<Record<string, unknown>> | undefined;
  let earlyToolsAt=0;
  const resumeConfig=()=>{
    if(Date.now()-earlyToolsAt>10_000)earlyTools=undefined;
    if(!earlyTools)earlyToolsAt=Date.now();
    return earlyTools??= (async()=>{
    if(!desktop?.pid || stopping)throw new Error('Owned desktop is unavailable');
    const candidates=await desktopPipes(desktop.pid,cfg.desktopExe);
    const matches=[];
    for(const candidate of candidates){try{if((await desktopToolCatalog(pluginDir,candidate.pipe)).includes('list_projects'))matches.push(candidate);}catch{}}
    if(stopping || desktop.exitCode!==null || matches.length!==1)throw new Error('Owned desktop tool pipe is not ready for task resume');
    const definition=JSON.parse(await readFile(join(pluginDir,'.mcp.json'),'utf8')).mcpServers.codex_app;
    console.log('Verified desktop tools before first bound task resume.');
    return desktopToolOverrides({...definition,command:process.execPath,args:[join(pluginDir,'server.mjs')],cwd:cfg.projectRoot},matches[0]!.pipe);
  })().catch(e=>{earlyTools=undefined;throw e;});
  };
  const stop=()=>{stopping=true;};process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try {
    invalidate(undefined,'host_starting'); await leaseWrites;
    await rm(`${cfg.connectionFile}.restored.json`,{force:true});
    await rm(`${cfg.connectionFile}.stop`,{force:true});
    await appServer.ready();
    // Validate saved task identity before changing any native desktop resume.
    if(toolThreads.size){
      const check=new DesktopRpc(cfg.backendEndpoint);
      try {await check.connect();for(const binding of cfg.toolBindings!){
        const {thread}=await check.call('thread/read',{threadId:binding.threadId,includeTurns:false});
        if(thread.id!==binding.threadId || thread.projectId!==binding.projectId || resolve(await realpath(thread.cwd))!==resolve(cfg.projectRoot))throw new Error('Host tool binding does not match saved task/project/root');
      }} finally {check.close();}
    }
    proxy=new WebSocketServer({host:proxyUrl.hostname.replace(/[\[\]]/g,''),port:Number(proxyUrl.port),maxPayload:8*1024*1024});
    await new Promise<void>((resolve,reject)=>{proxy!.once('listening',resolve);proxy!.once('error',reject);});
    proxy.on('connection',down=>{
      if(stopping){down.terminate();return;}
      const up=new WebSocket(cfg.backendEndpoint);children.add(down);children.add(up);
      const queue:Array<{data:Buffer;binary:boolean}>=[];let queueBytes=0,inFlightBytes=0;
      let forwarding=Promise.resolve();
      down.on('message',(data,binary)=>{
        const buffer=Buffer.from(data as Buffer);
        inFlightBytes+=buffer.length;
        if(inFlightBytes+queueBytes>8*1024*1024){down.close();return;}
        // Preserve request order while the first task waits for verified wiring.
        forwarding=forwarding.then(async()=>{
          if(down.readyState!==WebSocket.OPEN)return;
          let prepared=buffer;
          let message;try{message=JSON.parse(buffer.toString());}catch{}
          if(message){
            try{
              const targets=new Set(toolThreads);
              let observedThread: any;
              const readTarget = async () => {
                if (observedThread) return observedThread;
                const check = new DesktopRpc(cfg.backendEndpoint);
                try { await check.connect(); return observedThread = (await check.call('thread/read', {threadId:message.params?.threadId,includeTurns:false})).thread; }
                finally { check.close(); }
              };
              if(message.method==='thread/resume' && !targets.has(message.params?.threadId)){
                const matches=await registeredTopicBinding(cfg,message.params?.threadId,readTarget);
                if(matches)targets.add(message.params.threadId);
              }
              prepared=Buffer.from(JSON.stringify(await prepareResumeTools(message,targets,resumeConfig,async()=>{
                const thread = await readTarget();
                if (!thread || thread.id !== message.params.threadId || !['idle','active','notLoaded'].includes(thread.status?.type)) throw new Error('Task state unavailable before tool wiring');
                return thread.status.type === 'active';
              })));
            }
            catch{if(message.id!==undefined)down.send(JSON.stringify({id:message.id,error:{code:-32603,message:'Desktop tool wiring unavailable; task was not resumed'}}));return;}
            readiness.request(down,message);
          }
          if(up.readyState===WebSocket.OPEN)up.send(prepared,{binary});else {queueBytes+=prepared.length;if(queueBytes>8*1024*1024){down.close();return;}queue.push({data:prepared,binary});}
        }).catch(()=>down.close()).finally(()=>{inFlightBytes-=buffer.length;});
      });
      up.on('open',()=>{for(const m of queue)up.send(m.data,{binary:m.binary});queue.length=0;queueBytes=0;});
      up.on('message',(data,binary)=>{
        try{readiness.response(down,JSON.parse(data.toString()));}catch{}
        if(down.readyState===WebSocket.OPEN)down.send(data,{binary});
      });
      let closed=false;
      const close=()=>{if(closed)return;closed=true;children.delete(down);children.delete(up);down.terminate();up.terminate();readiness.close(down);};
      down.on('error',close);up.on('error',close);down.on('close',close);up.on('close',close);
    });
    desktop=await launchPackagedDesktop(cfg,cfg.endpoint);
    console.log('Owned packaged desktop started:',desktop.pid);
    let verifiedOnce=false,lastReadiness='';const startedAt=Date.now();
    while(!stopping && server.exitCode===null && server.signalCode===null && desktop.exitCode===null && desktop.signalCode===null) {
      await desktop.refresh();
      if(desktop.exitCode!==null)break;
      try { await readFile(`${cfg.connectionFile}.stop`,'utf8');stopping=true;break; }
      catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
      if(appServer.error())throw appServer.error();
      const snapshot=readiness.snapshot();
      const summary=JSON.stringify({...snapshot,quietForMs:Math.min(snapshot.quietForMs,15000)});
      if(summary!==lastReadiness){console.log('Desktop readiness:',summary);lastReadiness=summary;}
      if(!verifiedOnce && Date.now()-startedAt>120_000)throw new Error(`Desktop did not finish shared initialization within 120 seconds: ${summary}`);
      if(readiness.canLease()) {
        const revision=readiness.revision;
        try {
          const candidates=await desktopPipes(desktop.pid!,cfg.desktopExe);
          const matches:Array<{pipe:string;serverPid:number;toolNames:string[]}>=[];
          for(const c of candidates){try{const names=await desktopToolCatalog(pluginDir,c.pipe);if(names.includes('list_projects'))matches.push({...c,toolNames:names});}catch{}}
          if(matches.length!==1)throw new Error('Desktop tool catalog is not uniquely identified');
          const match=matches[0]!;
          const definition=JSON.parse(await readFile(join(pluginDir,'.mcp.json'),'utf8')).mcpServers.codex_app;
          const mcpServer={...definition,command:process.execPath,args:[join(pluginDir,'server.mjs')],cwd:cfg.projectRoot};
          const lease=JSON.stringify({version:1,endpoint:cfg.endpoint,backendEndpoint:cfg.backendEndpoint,hostPid:process.pid,backendPid:server.pid,verifiedAt:Date.now(),desktopPid:desktop.pid,pipeServerPid:match.serverPid,pipe:match.pipe,toolNames:match.toolNames,mcpServer,desktopVersion:cfg.desktopVersion,codexSha256:cfg.codexSha256});
          leaseWrites=leaseWrites.then(async()=>{
            if(!readiness.canLease(revision) || stopping)return;
            await writeFileAtomic(cfg.connectionFile,lease);
            if(readiness.canLease(revision))disconnect=undefined;
            if(!verifiedOnce){verifiedOnce=true;console.log('Shared desktop and tool catalog ready.');}
          });
          await leaseWrites;
        }catch(e){invalidate(readiness.snapshot(),'lease_refresh_failed',createHash('sha256').update(e instanceof Error?e.message:'NonError').digest('hex'));console.error('Desktop lease not refreshed:',String(e));}
      }
      await sleep(10_000);
    }
    if(isCleanManagedDesktopExit(cfg.desktopQuitPolicy,verifiedOnce,stopping,desktop,server,appServer.error())){
      await managedOwner!.assert();
      // A clean GUI exit is distinct from SIGTERM, a stop request, a failed
      // initialization, and an App Server fault. Never restore on this path.
      await writeFileAtomic(`${cfg.connectionFile}.desktop-exit.json`,JSON.stringify({version:1,runId:process.env.BRIDGE_SUPERVISOR_RUN_ID,
        hostPid:process.pid,desktopPid:desktop.pid,backendPid:server.pid,observedAt:Date.now(),exitCode:0,verifiedOnce:true,backendWasRunning:true}));
      cleanDesktopQuit=true;
    }else if(!stopping){
      const reason=server.exitCode!==null || server.signalCode!==null
        ? unexpectedChildExit('Owned App Server',server,appServer.error())
        : unexpectedChildExit('Owned desktop',desktop);
      console.error(reason.message);
      throw reason;
    }
  } finally {
    process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);
    // Remove only the lease owned by this host; never touch conversation storage.
    stopping=true;
    const trace=async(stage:string)=>{
      if(!cleanDesktopQuit)return;
      try{await writeFileAtomic(`${cfg.connectionFile}.host-shutdown.json`,JSON.stringify({version:1,stage,observedAt:Date.now(),
        runId:process.env.BRIDGE_SUPERVISOR_RUN_ID,hostPid:process.pid,desktopPid:desktop?.pid,backendPid:server.pid,
        activeResources:process.getActiveResourcesInfo().length}));}catch{console.error('Host shutdown diagnostic unavailable');}
    };
    try{
      await trace('withdrawing');
      await leaseWrites.catch(()=>{});
      await rm(cfg.connectionFile,{force:true});
      const desktopStopped=desktop?await desktop.stop().catch(e=>{console.error('Owned desktop stop failed:',String(e));return false;}):true;
      await trace('stopping_backend');
      for(const c of children)c.terminate();
      const closed=new Promise<boolean>(resolve=>{
        if(!proxy){resolve(true);return;}
        const timer=setTimeout(()=>resolve(false),5000);
        proxy.close(error=>{clearTimeout(timer);resolve(!error);});
      });
      const serverStopped=await stopOwnedChild(server);
      const proxyStopped=await closed;
      await rm(`${cfg.connectionFile}.stop`,{force:true});
      if(cleanDesktopQuit && (!desktopStopped || !serverStopped || !proxyStopped)){
        await trace(!desktopStopped?'desktop_unconfirmed':!serverStopped?'backend_unconfirmed':'proxy_unconfirmed');
        throw new Error('Managed desktop shutdown incomplete');
      }
      await trace('releasing_lock');
      if(!cleanDesktopQuit && desktop?.pid && desktopStopped && serverStopped)await restoreOrdinaryDesktop(cfg);
      else console.log('Shared host stopped. Check remaining owned processes before opening Codex normally.');
    }finally{await release();}
    await trace('released');
  }
  return cleanDesktopQuit?'managed-closed':undefined;
}

async function main() {
  const [path,mode]=process.argv.slice(2);
  if(!path || !['--check','--check-server','--check-tools','--start','--stop','--restore'].includes(mode??''))throw new Error('Usage: lark-chatgpt-host <host.json> --check|--check-server|--check-tools <desktopPid>|--start|--stop|--restore');
  const cfg=await validateHostConfig(JSON.parse(await readFile(path,'utf8')));
  if(mode==='--restore'){
    if(await lockfile.check(cfg.connectionFile,{realpath:false}))throw new Error('Shared host is still running; restore was not started');
    const running=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',"@(Get-CimInstance Win32_Process -Filter \"Name = 'ChatGPT.exe'\" | Where-Object { $_.ExecutablePath -like '*OpenAI.Codex_*' -and $_.CommandLine -notmatch '--type=' }).Count"],{windowsHide:true,timeout:20_000});
    if(Number(running.stdout.trim())!==0)throw new Error('Desktop already exists; verify it instead of starting another');
    await restoreOrdinaryDesktop(cfg);return;
  }
  if(mode==='--stop'){
    if(!await lockfile.check(cfg.connectionFile,{realpath:false}))throw new Error('No running host owns this configuration');
    await writeFileAtomic(`${cfg.connectionFile}.stop`,'Restore ordinary desktop startup');
    console.log('Stop requested; wait for the host to confirm ordinary startup.');return;
  }
  if(mode==='--check'){console.log('Pinned desktop and Codex binary verified; nothing started.');return;}
  if(mode==='--check-server'){
    await checkAppServer(cfg);
    console.log('App Server readiness verified; probe process stopped. Desktop unchanged.');return;
  }
  if(mode==='--check-tools'){
    const pid=Number(process.argv[4]);if(!Number.isInteger(pid)||pid<=0)throw new Error('Expected the current desktop process ID');
    const candidates=await desktopPipes(pid,cfg.desktopExe);
    const matches=[];
    for(const candidate of candidates){
      try { const names=await desktopToolCatalog(join(dirname(cfg.desktopExe),'resources/plugins/openai-bundled/plugins/codex-app-tools'),candidate.pipe);if(names.includes('list_projects'))matches.push({serverPid:candidate.serverPid,toolCount:names.length,hasListProjects:true}); }catch{}
    }
    if(matches.length!==1)throw new Error('Desktop tool catalog is not uniquely identified');
    console.log(JSON.stringify({ok:true,desktopVersion:cfg.desktopVersion,...matches[0],businessToolsExecuted:0}));return;
  }
  return runDesktopHost(cfg);
}
// Separate entry module keeps imports safe for tests.
export { main as desktopHostMain };
