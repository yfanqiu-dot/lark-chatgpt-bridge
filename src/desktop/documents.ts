import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LarkChannel } from '@larksuite/channel';

export interface DocumentRef { id:string; key:string; name:string }
export interface DocumentScope { at:number; thread?:string }
export interface DocumentsPort {
  recent(scope:DocumentScope):Promise<{files:DocumentRef[];partial:boolean}>;
  direct(id:string,thread?:string):Promise<DocumentRef[]>;
  download(file:DocumentRef,remaining:number,scope?:DocumentScope):Promise<Buffer>;
}
export interface DocumentPlan extends DocumentScope {
  mode:'current'|'parent'|'recent';
  choices?:DocumentRef[];
  selected?:DocumentRef[];
  partial?:string;
  summary?:string;
}
export const fileLimit=20*1024*1024;
const totalLimit=50*1024*1024;
const supported=['txt','md','docx','xlsx','pdf'];
const clean=(s:string)=>s.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,160);
export function validRef(f:DocumentRef) {
  return f && [f.id,f.key,f.name].every(s=>typeof s==='string' && s.length>0 && s.length<=512);
}

interface Item {
  message_id?:string; chat_id?:string; thread_id?:string; create_time?:string;
  sender?:{id?:string;id_type?:string}; msg_type?:string; deleted?:boolean; body?:{content?:string};
}
function filesIn(m:Item):DocumentRef[] {
  if (!m.message_id || !['file','post'].includes(m.msg_type??'')) return [];
  const data=JSON.parse(m.body?.content??'');
  const post=data.zh_cn??data.en_us??data;
  const list=m.msg_type==='file'?[data]:data.files??post.files??[];
  if(!Array.isArray(list)) throw Error('Invalid attachments');
  if(m.msg_type==='post' && list.length && post.content?.flat().some((n:{tag?:string})=>
    !['text','md','code_block','a','at','hr','emotion','file'].includes(n.tag??''))) throw Error('Mixed attachment');
  return list.map(v=>{
    const ref={id:m.message_id!,name:v.file_name,key:v.file_key};
    if(v.is_folder===true || !validRef(ref)) throw Error('Unknown attachment');
    return ref;
  });
}

export function candidates(items:Item[],chat:string,owner:string,scope:DocumentScope,partial:boolean) {
  const files:DocumentRef[]=[];
  const seen=new Set<string>();
  for (const m of items) {
    if (m.deleted || m.chat_id!==chat || m.sender?.id!==owner || (m.sender.id_type && m.sender.id_type!=='open_id') ||
      (m.thread_id||undefined)!==scope.thread) continue;
    const time=Number(m.create_time);
    if (!Number.isFinite(time) || time<scope.at-600_000 || time>=scope.at) continue;
    for(const ref of filesIn(m)) {
      const key=JSON.stringify([ref.id,ref.key]);
      if(seen.has(key)) continue;
      seen.add(key);
      if(files.length<10) files.push(ref); else partial=true;
    }
  }
  return {files,partial};
}

export function documentChannel(channel:LarkChannel,chat:string,owner:string):DocumentsPort {
  async function lookup(id:string,thread?:string) {
    const item=(await channel.fetchRawMessage(id))[0] as Item|undefined;
    if(!item || item.deleted || item.message_id!==id || item.chat_id!==chat ||
      (item.thread_id||undefined)!==thread) throw Error('Document scope mismatch');
    const refs=filesIn(item);
    if(refs.length && (item.sender?.id!==owner || (item.sender.id_type && item.sender.id_type!=='open_id'))) throw Error('Owner mismatch');
    return {item,refs};
  }
  return {
    async recent(scope) {
      if (!Number.isSafeInteger(scope.at)||scope.at<=0) throw Error('No event timestamp');
      const res=await channel.rawClient.im.v1.message.list({params:{
        container_id_type:scope.thread?'thread':'chat',container_id:scope.thread??chat,
        page_size:50,sort_type:'ByCreateTimeDesc',start_time:String(Math.floor((scope.at-600_000)/1000)),
        end_time:String(Math.floor(scope.at/1000)+1),
      }});
      if(res.code || !Array.isArray(res.data?.items)) throw Error('History unavailable');
      return candidates(res.data.items,chat,owner,scope,res.data.has_more!==false);
    },
    async direct(id,thread) {
      return (await lookup(id,thread)).refs;
    },
    async download(file,remaining,scope) {
      // A choice may survive a restart. Never rely on a cached file key alone.
      const {item,refs}=await lookup(file.id,scope?.thread);
      if(!refs.some(f=>f.key===file.key && f.name===file.name) ||
        (scope?.at && !candidates([item],chat,owner,scope,false).files.length)) throw Error('Attachment changed');
      const r=await channel.rawClient.im.v1.messageResource.get({
        path:{message_id:file.id,file_key:file.key},params:{type:'file'},
      });
      const stream=r.getReadableStream();
      const parts:Buffer[]=[];
      let size=0;
      const timer=setTimeout(()=>stream.destroy(Error('Download timeout')),30_000);
      try {
        for await (const part of stream) {
          size+=part.length;
          if(size>Math.min(fileLimit,remaining)) throw Error('Download limit');
          parts.push(Buffer.from(part));
        }
        return Buffer.concat(parts);
      } catch {
        throw new InterruptedDownload(size);
      } finally {clearTimeout(timer); stream.destroy();}
    },
  };
}
class InterruptedDownload extends Error {
  constructor(readonly received:number) {super('Download interrupted');}
}

export type Parsed={text:string}|{problem:string};
export async function extractDocument(name:string,bytes:Buffer):Promise<Parsed> {
  const kind=extname(name).slice(1).toLowerCase();
  if(!supported.includes(kind)) return {problem:'暂不支持此格式'};
  if(!bytes.length || bytes.length>fileLimit) return {problem:'空文件或超过 20 MiB'};
  // Recovery tools also import intake code in CommonJS bundles without a parser.
  const here=import.meta.url?dirname(fileURLToPath(import.meta.url)):__dirname;
  const root=resolve(here,basename(here)==='desktop'?'../..':'..');
  const worker=join(root,'tools','document-worker.mjs');
  return new Promise(resolveResult=>{
    const child=spawn(process.execPath,['--experimental-permission','--allow-fs-read='+worker,
      '--allow-fs-read='+join(root,'node_modules'),'--allow-fs-read='+join(root,'package.json'),
      '--max-old-space-size=192',worker,kind],{
      cwd:root,windowsHide:true,env:{SystemRoot:process.env.SystemRoot,LANG:'C.UTF-8'},stdio:['pipe','pipe','ignore'],
    });
    const timer=setTimeout(()=>child.kill(),30_000);
    let output='';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',s=>{output+=s;if(output.length>400_000)child.kill();});
    child.stdin.on('error',()=>{ /* close handles a terminated parser */ });
    child.once('error',()=>{clearTimeout(timer);resolveResult({problem:'解析进程不可用'});});
    child.once('close',code=>{
      clearTimeout(timer);
      if(code===0 && output.length<=400_000) {
        try {
          const data=JSON.parse(output);
          if(typeof data.text==='string' && data.text.trim() && data.text.length<=60_000) return resolveResult({text:data.text});
          if(typeof data.problem==='string') return resolveResult({problem:data.problem});
        } catch { /* never surface child output */ }
      }
      resolveResult({problem:'解析超时、资源超限或格式错误'});
    });
    child.stdin.end(bytes);
  });
}

const counts:Record<string,number>={'一':1,'两':2,'二':2,'三':3,'四':4,'五':5};
const fileSuffix=/\.(?:docx?|xlsx?|pdf|txt|md)\b/gi;
const reportPair=/(?<!\d)[2两二]份(?:年度)?总结.{0,35}规划/s;
const quantity=/(\d+|[一二两三四五六七八九十]+)(?:份|个)(?:文件|材料|资料|附件|文档|报告|总结|年度总结|表格)/;
export function specifiesFiles(text:string) {
  return Boolean(text.match(fileSuffix) || quantity.test(text) || reportPair.test(text));
}
export function recentIntent(text:string) {
  if(reportPair.test(text) || (text.match(fileSuffix) && /刚发|上传|之前发|刚才发|最近发|参考|读取/.test(text))) return true;
  return /(?:刚|刚才|之前|前面|先前|刚刚|最近|群里|上面|已发|上传|发[给到你]|前面发).{0,60}(?:文件|材料|资料|附件|年度总结|规划|文档|表格|报告|[一二两三四五\d]份)|(?:根据|参考|结合|使用|读取|分析|整理).{0,12}(?:附件|[一二两三四五\d]+份(?:材料|资料|文件|文档|总结|年度总结|报告))|(?:recent|uploaded|previous)\s+(?:files|documents)/is.test(text);
}

export function matchDocuments(text:string,files:DocumentRef[],partial:boolean) {
  if(partial || !files.length) return [];
  const names=files.filter(f=>text.toLowerCase().includes(f.name.toLowerCase()));
  const explicit=text.match(fileSuffix);
  if(explicit && (names.length!==explicit.length || names.some(f=>files.some(other=>
    other!==f && other.name.toLowerCase().endsWith(f.name.toLowerCase()))))) return [];
  const pair=reportPair.test(text);
  const count=text.match(quantity)?.[1];
  const wanted=pair?3:count?(counts[count]??Number(count)):undefined;
  let selected=names.length?names:files;
  if(pair) {
    const reports=files.filter(f=>f.name.includes('总结'));
    const plans=files.filter(f=>f.name.includes('规划'));
    if(reports.length!==2 || plans.length!==1 || /(?:[2-9两二三四五六七八九十]|\d{2,})份(?:建设)?规划/.test(text)) return [];
    selected=[...reports,...plans];
    if(names.some(f=>!selected.includes(f))) return [];
  } else if (/年度总结/.test(text) && selected.some(f=>!f.name.includes('总结'))) {
    return [];
  } else if (/规划/.test(text) && selected.some(f=>!f.name.includes('规划'))) {
    return [];
  }
  if(selected.length>5 || (wanted??(names.length || 1))!==selected.length ||
    new Set(selected.map(f=>f.name.toLowerCase())).size!==selected.length) return [];
  return selected;
}

export function labels(files:DocumentRef[]) {
  return files.map((f,i)=>(i+1)+'. '+clean(f.name)).join('\n');
}

// Limit concurrent parser processes even when several groups submit together.
let running=0;
const blocked:Array<()=>void>=[];
async function slot<T>(work:()=>Promise<T>) {
  if(running>=2) await new Promise<void>(r=>blocked.push(r)); else running++;
  try {return await work();} finally {const next=blocked.shift();if(next)next();else running--;}
}

export async function readDocuments(port:DocumentsPort,files:DocumentRef[],scope?:DocumentScope,stopping=()=>false) {
  const included:string[]=[], failures:string[]=[], sections:string[]=[];
  const seen=new Map<string,string>();
  const refs=new Set<string>();
  let remaining=totalLimit,chars=0;
  for(const f of files) {
    const ref=JSON.stringify([f.id,f.key]);
    if(refs.has(ref)) continue;
    refs.add(ref);
    const name=clean(f.name);
    if(stopping()) throw Error('Stopping');
    if(remaining<=0 || !supported.includes(extname(f.name).slice(1).toLowerCase())) {
      failures.push(name+'（容量不足或格式不支持）');continue;
    }
    try {
      await slot(async()=>{
        if(stopping()) throw Error('Stopping');
        const bytes=await port.download(f,remaining,scope);
        remaining-=bytes.length;
        if(remaining<0) throw Error('Size limit');
        const key=extname(f.name).toLowerCase()+createHash('sha256').update(bytes).digest('hex');
        const prior=seen.get(key);
        if(prior) {included.push(name);sections.push(name+' 与 '+prior+' 内容相同。');return;}
        const parsed=await extractDocument(f.name,bytes);
        if('problem' in parsed) {failures.push(name+'（'+parsed.problem+'）');return;}
        if(chars+parsed.text.length>60_000) {failures.push(name+'（任务文字超限）');return;}
        chars+=parsed.text.length;
        seen.set(key,name);
        included.push(name);
        sections.push('附件 '+included.length+' '+name+'\n'+parsed.text);
      });
    } catch(error) {
      if(error instanceof InterruptedDownload) remaining-=error.received;
      failures.push(name+'（无法读取或超过大小限制）');
    }
  }
  return {included,failures,body:sections.join('\n\n')};
}
