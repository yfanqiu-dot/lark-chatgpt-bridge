import { createHmac, randomBytes } from 'node:crypto';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { CardActionEvent } from '@larksuite/channel';
import type { DesktopSync } from './desktop-sync';
import type { Binding } from './ledger';
import { digest, type SyncState } from './sync-journal';

type Summary={id:string;completed:number;count:number;expires:number};
type Active=Summary & {command:string;messageId:string;confirm:string;cancel:string;timer:NodeJS.Timeout};
const label=(content:string)=>({tag:'plain_text',content});
const clock=(ms:number)=>new Date(ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
function card(meta:Summary,buttons?:{confirm:string;cancel:string},status?:string){
  const actions=buttons?[[buttons.confirm,'确认分享','primary_filled'],[buttons.cancel,'取消','default']]:[];
  return {schema:'2.0',config:{update_multi:true,enable_forward:false},
    header:{title:label(buttons?'分享桌面答复？':'桌面分享结果'),template:buttons?'blue':'grey'},
    body:{elements:[
      {tag:'div',text:label('答复 '+meta.id+' · 共 '+meta.count+' 段\n完成于 '+clock(meta.completed*1000)+'（北京时间）')},
      {tag:'div',text:label(status??('请先在本机核对全文。仅群主可确认，点击后发送全部正文到本群。\n有效至 '+clock(meta.expires)+'（北京时间）'))},
      ...actions.map(([token,name,type])=>({tag:'button',type,text:label(name!),
        behaviors:[{type:'callback',value:{desktopShare:token}}]})),
    ]}};
}
export interface ReviewPort {
  publish(value:ReturnType<typeof card>):Promise<string>;
  update(messageId:string,value:ReturnType<typeof card>):Promise<void>;
}

// Only an explicit local request can publish a card. No listener for Feishu
// events here: clicks arrive through the existing topic channel.
function endpoint(state:SyncState){
  const key=createHmac('sha256',state.session).update('review-card:'+state.binding).digest('hex').slice(0,40);
  return process.platform==='win32'?'\\\\.\\pipe\\qiu-review-'+key:join(tmpdir(),'qiu-'+key+'.sock');
}
export function requestReviewCard(state:SyncState,command:string){
  return new Promise<void>((resolve,reject)=>{
    if(state.mode!=='manual' || !/^\/sync share [a-f0-9]{12} \d{13}-[a-f0-9]{24}$/.test(command)){
      reject(Error('Invalid preview'));return;
    }
    const socket=createConnection(endpoint(state));
    let response='';
    socket.setTimeout(65000,()=>socket.destroy());
    // The local transport carries a domain-specific fingerprint, never the
    // reusable /sync command, answer, or session key.
    const fields=command.split(' ');
    const request=fields[2]+' '+fields[3]!.slice(0,13)+' '+digest('card:'+command);
    socket.once('connect',()=>socket.write(request+'\n'));
    socket.on('data',b=>{response+=b.toString();if(response.length>8)socket.destroy();});
    socket.once('error',()=>socket.destroy());
    socket.once('close',()=>response==='posted\n'?resolve():reject(Error('Card not confirmed')));
  });
}

export class ReviewCards {
  private server?:Server;
  private clients=new Set<Socket>();
  private active?:Active;
  private publishing=false;
  private closed=false;
  private jobs=new Set<Promise<void>>();
  constructor(private sync:DesktopSync,private binding:Binding,private port:ReviewPort,private now=Date.now){}

  listen(state:SyncState) {
    return new Promise<void>((resolve,reject)=>{
      if(this.closed || this.server || state.mode!=='manual'){reject(Error('Inactive'));return;}
      const server=this.server=createServer(socket=>{
        this.clients.add(socket);
        socket.once('close',()=>this.clients.delete(socket));
        socket.on('error',()=>socket.destroy());
        socket.setTimeout(3000,()=>socket.destroy());
        let buffer='';
        socket.on('data',chunk=>{
          buffer+=chunk.toString('utf8');
          if(buffer.length>92){socket.destroy();return;}
          if(!buffer.includes('\n'))return;
          socket.pause();socket.setTimeout(65000);
          const command=this.sync.cardRequest(buffer.slice(0,-1));
          if(!command){socket.end('blocked\n');return;}
          const job=this.offer(command).then(()=>{socket.end('posted\n');},()=>{socket.end('blocked\n');});
          this.track(job);
        });
      });
      server.maxConnections=4;
      server.on('error',reject);
      server.listen(endpoint(state),()=>{server.unref();resolve();});
    });
  }
  private track(job:Promise<void>){
    this.jobs.add(job);
    void job.then(()=>this.jobs.delete(job),()=>this.jobs.delete(job));
  }
  async offer(command:string){
    if(this.closed || this.publishing || this.active)throw Error('Card pending');
    this.publishing=true;
    try{
      const meta=await this.sync.reviewForCard(command);
      if(this.closed)throw Error('Closed');
      const tokens={confirm:randomBytes(18).toString('hex'),cancel:randomBytes(18).toString('hex')};
      const messageId=await this.port.publish(card(meta,tokens));
      if(!/^om_[a-zA-Z0-9_-]+$/.test(messageId) || this.closed || this.now()>=meta.expires)throw Error('Card unavailable');
      const timer=setTimeout(()=>this.expire(),meta.expires-this.now());
      timer.unref();
      this.active={...meta,...tokens,messageId,command,timer};
    }finally{this.publishing=false;}
  }
  private finish(row:Active,status:string){
    return this.port.update(row.messageId,card(row,undefined,status));
  }
  private expire(){
    const row=this.active;
    if(!row)return;
    clearTimeout(row.timer);this.active=undefined;
    this.track(this.finish(row,'卡片已过期。请重新核对本地预览。'));
  }
  click(evt:CardActionEvent){
    const row=this.active;
    if(!row || this.closed)return false;
    if(row.expires<=this.now()){this.expire();return false;}
    const value=evt.action.value as {desktopShare?:unknown}|null;
    if(evt.operator.openId!==this.binding.ownerOpenId || evt.chatId!==this.binding.chatId ||
      evt.messageId!==row.messageId || evt.action.tag!=='button' || !value || Object.keys(value).length!==1 ||
      (value.desktopShare!==row.confirm && value.desktopShare!==row.cancel))return false;
    // Consume synchronously before acknowledging the event. Delivery may outlive the callback.
    clearTimeout(row.timer);this.active=undefined;
    const result=value.desktopShare===row.cancel?Promise.resolve('本次分享已取消。'):this.sync.command(row.command);
    this.track(result.then(status=>this.finish(row,status)));
    return true;
  }
  async idle(){await Promise.allSettled([...this.jobs]);}
  async close(){
    this.closed=true;
    if(this.active)clearTimeout(this.active.timer);
    this.active=undefined;
    this.server?.close();
    for(const client of this.clients)client.destroy();
    await this.idle();
  }
}
