import { randomBytes } from 'node:crypto';
import { writeFileAtomic } from '../platform/atomic-write';
import type { DesktopLedger } from './ledger';
import { classify, recheck, type ReadHistory } from './sync-history';
import { digest, initialState, loadSync, parseSync, previewProof, syncBinding, validTime,
  type Attempt, type Candidate, type Mode, type SyncState } from './sync-journal';

export interface SyncPort {
  history:ReadHistory;
  guard():Promise<void>;
  send(text:string):Promise<string>;
  ready?(state:SyncState):void;
}

// Bound each JSON-encoded text payload, including escaped controls and newlines.
// Plain text only. Disable Feishu mention tags and literal @ expansions.
export function segments(text:string) {
  const parts:string[]=[];
  let current='',bytes=0;
  for(const char of text.replace(/<(?=\/?at\b)/gi,'＜').replaceAll('@','＠')) {
    const size=Buffer.byteLength(JSON.stringify(char))-2;
    if(bytes+size>8_000) {
      parts.push(current); current=''; bytes=0;
      if(parts.length>=64) throw Error('Desktop result too long');
    }
    current+=char; bytes+=size;
  }
  if(current) parts.push(current);
  return parts;
}
const unavailable='桌面答复未发送，请核对本地预览、目标群权限和同步状态。';
const progress=(a:Attempt)=>a.parts.filter(p=>p.state==='confirmed').length+'/'+a.total;

// A command only authorizes the chosen answer. No timer or startup path invokes send.
export class DesktopSync {
  private state?:SyncState;
  private serial=Promise.resolve();
  private timer?:ReturnType<typeof setTimeout>;
  private closed=false;
  private failed=false;
  private degraded=false;
  private backoff=5000;

  constructor(private path:string,private mode:Mode,private ledger:DesktopLedger,private port:SyncPort,
    private now:()=>number=Date.now) {}

  private run<T>(work:()=>Promise<T>) {
    const next=this.serial.then(work);
    this.serial=next.then(()=>{},()=>{});
    return next;
  }
  private async save(s:SyncState) {
    try {
      const raw=JSON.stringify(s);
      parseSync(raw,syncBinding(this.ledger.binding));
      await writeFileAtomic(this.path,raw);
      this.state=s;
    } catch(e) {this.failed=true;throw e;}
  }
  private async verifyState(s:SyncState) {
    const disk=await loadSync(this.path,s.binding);
    if(!disk || JSON.stringify(s)!==JSON.stringify(disk)) {
      this.failed=true;
      throw Error('Desktop sync journal changed');
    }
  }
  start() {
    const tick=async()=>{
      await this.scan();
      if(!this.closed && !this.failed) {
        this.timer=setTimeout(tick,this.backoff);
        this.timer.unref();
      }
    };
    this.timer=setTimeout(tick,Math.floor(Math.random()*900));
    this.timer.unref();
  }
  async close() {
    this.closed=true;
    clearTimeout(this.timer);
    await this.serial;
  }

  scan() {
    return this.run(async()=>{
      if(this.closed || this.failed) return;
      try {
        const changed=await this.port.history(async history=>{
          if(!this.state) {
            const binding=syncBinding(this.ledger.binding);
            const prior=await loadSync(this.path,binding);
            const turns=await history.turns([]);
            const s=initialState(binding,this.mode,this.now());
            s.head=s.original=turns[0]?.id;
            s.active=turns.filter(t=>t.status==='inProgress'||t.completedAt==null).map(t=>t.id);
            if(prior) {
              const index=prior.head?turns.findIndex(t=>t.id===prior.head):turns.length;
              s.counts.offline=index<0?turns.length:index;
              // No unapproved candidate or preview code survives a restart.
              s.candidates=prior.candidates.filter(c=>c.attempts.length);
              for(const c of s.candidates) for(const a of c.attempts) for(const part of a.parts)
                if(part.state==='attempted') part.state='unknown';
            }
            if(!this.closed) {await this.save(s);this.port.ready?.(s);}
            return true;
          }
          await this.verifyState(this.state);
          const s=structuredClone(this.state);
          const turns=await history.turns(s.head?[s.head,...s.pending]:[]);
          const at=s.head?turns.findIndex(t=>t.id===s.head):turns.length;
          if(at<0) throw Error('Boundary lost');
          const pending=new Set(s.pending);
          const changed=turns.filter((t,i)=>i<at || pending.has(t.id));
          if(!changed.length) return false;
          for(const t of changed) {
            if(this.closed) return false;
            pending.delete(t.id);
            if(s.candidates.some(c=>c.turn===t.id)) continue;
            if(!validTime(t.startedAt!) || t.startedAt!*1000<=s.enabledAt || s.active.includes(t.id)) {
              s.counts.early++;continue;
            }
            if(t.status==='inProgress' || (t.status==='completed' && t.completedAt==null)) {
              pending.add(t.id);continue;
            }
            if(t.status!=='completed' || !validTime(t.completedAt!)) {s.counts.incomplete++;continue;}
            const result=classify(t,await history.items(t.id),this.ledger.all());
            if('reason' in result) {
              if(result.reason==='uncertain') pending.add(t.id);
              else s.counts[result.reason]++;
              continue;
            }
            s.candidates.push({id:randomBytes(6).toString('hex'),turn:t.id,started:t.startedAt!,completed:t.completedAt!,
              digest:digest(result.text),attempts:[]});
          }
          s.head=turns[0]?.id;
          s.pending=[...pending];
          if(!this.closed && JSON.stringify(s)!==JSON.stringify(this.state)) await this.save(s);
          return true;
        });
        this.degraded=false;
        this.backoff=changed?5000:Math.min(this.backoff*2,30000);
      } catch {
        this.degraded=true;this.backoff=15000;
      }
    });
  }

  status() {
    const s=this.state;
    if(this.closed || this.failed || this.degraded) return '桌面同步已暂停，未通过历史或状态核验。';
    if(!s) return '桌面同步正在建立起点。';
    const sent=s.candidates.filter(c=>c.attempts.length);
    const uncertain=sent.flatMap(c=>c.attempts.map((a,i)=>({c,a,i})))
      .filter(({a})=>a.parts.length!==a.total || a.parts.some(p=>p.state!=='confirmed'));
    return ['桌面同步：'+(s.mode==='preview'?'仅本地预览':'本地预览后单次分享')+'，自动发送关闭。',
      '来源未证实，待本地预览 '+(s.candidates.length-sent.length)+'，观察中 '+s.pending.length+
      '，离线新增 '+s.counts.offline+'，投递待核对 '+uncertain.length,
      ...uncertain.slice(-5).map(({c,a,i})=>c.id+' 第 '+(i+1)+' 次，已确认 '+progress(a)+
        (a.parts.at(-1)?.state==='unknown'?'，第 '+a.parts.length+' 段回执不明':'，已停止'))].join('\n');
  }

  private shareSelection(text:string) {
    const s=this.state;
    const m=/^\/sync share ([a-f0-9]{12}) (\d{13}-[a-f0-9]{24})$/.exec(text);
    if(!s || !m || this.closed || this.degraded || this.failed || s.mode!=='manual') return;
    const c=s.candidates.find(row=>row.id===m[1]);
    const expires=Number(m[2]!.slice(0,13));
    if(!c || c.attempts.length || !validTime(expires) || expires<=this.now() || expires>this.now()+300_000 ||
      m[2]!==previewProof(s,c,expires)) return;
    return {s,c,expires};
  }

  cardRequest(request:string){
    const m=/^([a-f0-9]{12}) (\d{13}) ([a-f0-9]{64})$/.exec(request);
    const s=this.state;
    if(!s||!m||s.mode!=='manual')return;
    const c=s.candidates.find(row=>row.id===m[1]);
    if(!c)return;
    const command='/sync share '+c.id+' '+previewProof(s,c,Number(m[2]));
    if(digest('card:'+command)===m[3])return command;
  }
  // Metadata only. Keep the same binding, eligibility, history and audience
  // checks as the eventual share. No delivery attempt is recorded here.
  reviewForCard(text:string) {
    return this.run(async()=>{
      const selected=this.shareSelection(text);
      if(!selected)throw Error('Invalid review');
      const {s,c,expires}=selected;
      await this.verifyState(s);
      const answer=await recheck(this.port.history,c,()=>this.ledger.all());
      await this.port.guard();
      if(!this.shareSelection(text))throw Error('Review expired');
      return {id:c.id,completed:c.completed,count:segments(answer).length,expires};
    });
  }

  command(text:string) {
    return this.run(async()=>{
      if(text==='/sync status') return this.status();
      const s=this.state;
      if(!s || this.closed || this.degraded || this.failed || s.mode!=='manual') return unavailable;
      const selection=this.shareSelection(text);
      const result=/^\/sync result ([a-f0-9]{12})$/.exec(text);
      const c=selection?.c??s.candidates.find(row=>row.id===result?.[1] && row.attempts.length);
      if(!c)return unavailable;
      try {return await this.send(s,c,selection?'share':'result',selection?.expires);}
      catch {return unavailable;}
    });
  }

  private async send(s:SyncState,c:Candidate,kind:Attempt['kind'],expires?:number) {
    const verify=()=>recheck(this.port.history,c,()=>this.ledger.all());
    const chunks=segments(await verify());
    const attempt:Attempt={kind,total:chunks.length,parts:[]};
    for(const [i,chunk] of chunks.entries()) {
      try {
        if(this.closed) throw Error('Stopping');
        await this.verifyState(s);
        if(i) await verify();
        await this.port.guard();
        if(this.closed || (!i && expires!==undefined && expires<=this.now())) throw Error('Stopping or expired');
        if(!i) c.attempts.push(attempt);
        attempt.parts.push({state:'attempted'});
        await this.save(s);
        if(this.closed) throw Error('Stopping');
        const receipt=await this.port.send('桌面答复 '+c.id+'（'+(i+1)+'/'+chunks.length+'）\n'+chunk);
        if(!receipt || !/^[\w-]{1,160}$/.test(receipt)) throw Error('Missing receipt');
        attempt.parts[i]={state:'confirmed',receipt};
        await this.save(s);
      } catch {
        const p=attempt.parts[i];
        if(p?.state==='attempted') p.state='unknown';
        if(!this.failed && p) await this.save(s);
        return !attempt.parts.length?unavailable:'桌面答复 '+c.id+' 投递待核对，已确认 '+progress(attempt)+'。不会自动重发。';
      }
    }
    return '桌面答复 '+c.id+' 已送达 '+progress(attempt)+'。';
  }
}
