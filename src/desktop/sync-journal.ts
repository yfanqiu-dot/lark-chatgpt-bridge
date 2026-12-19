import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Binding } from './ledger';

export type Mode='preview'|'manual';
export type Reason='bridge'|'mixed'|'system'|'incomplete'|'early'|'offline'|'uncertain'|'empty';
export interface Segment { state:'attempted'|'confirmed'|'unknown'; receipt?:string }
export interface Attempt { kind:'share'|'result'; total:number; parts:Segment[] }
export interface Candidate {
  id:string; turn:string; started:number; completed:number; digest:string; attempts:Attempt[];
}
export interface SyncState {
  version:1; binding:string; mode:Mode; session:string; enabledAt:number;
  head?:string; original?:string; active:string[]; pending:string[];
  counts:Record<Reason,number>; candidates:Candidate[];
}
const hex=(size:number)=>randomBytes(size).toString('hex');
export const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
export const syncPath=(registry:string,chat:string)=>registry+'.sync.'+chat+'.json';
export function syncBinding(b:Binding) {
  return digest(JSON.stringify([b.appId,b.ownerOpenId,b.projectId,b.projectRoot,b.chatId,b.threadId]));
}
export function initialState(binding:string,mode:Mode,now:number):SyncState {
  return {version:1,binding,mode,session:hex(32),enabledAt:now,active:[],pending:[],candidates:[],
    counts:{bridge:0,mixed:0,system:0,incomplete:0,early:0,offline:0,uncertain:0,empty:0}};
}
export function validTime(value:number) {return Number.isSafeInteger(value) && value>0;}
const id=(x:unknown):x is string=>typeof x==='string' && /^[a-zA-Z0-9_-]{1,160}$/.test(x);
function validList(xs:string[]) {return Array.isArray(xs) && xs.every(id) && new Set(xs).size===xs.length;}
export function parseSync(raw:string,binding:string):SyncState {
  const s:SyncState=JSON.parse(raw);
  const bad=()=>Error('Invalid desktop sync journal');
  if(!s || s.version!==1 || s.binding!==binding || !['manual','preview'].includes(s.mode) ||
     !/^[a-f0-9]{64}$/.test(s.session) || !validTime(s.enabledAt) ||
     (s.head!==undefined && !id(s.head)) || (s.original!==undefined && !id(s.original)) ||
     !validList(s.active) || !validList(s.pending) || !s.counts || !Array.isArray(s.candidates)) throw bad();
  for(const key of Object.keys(initialState(binding,s.mode,1).counts) as Reason[]) {
    if(!Number.isSafeInteger(s.counts[key]) || s.counts[key]<0) throw bad();
  }
  const ids=new Set<string>(), turns=new Set<string>();
  for(const c of s.candidates) {
    if (!c || !/^[a-f0-9]{12}$/.test(c.id) || ids.has(c.id) || !id(c.turn) || turns.has(c.turn) ||
        !validTime(c.started) || !validTime(c.completed) || c.started>c.completed ||
        !/^[a-f0-9]{64}$/.test(c.digest) || !Array.isArray(c.attempts)) throw bad();
    ids.add(c.id); turns.add(c.turn);
    for (const [i,a] of c.attempts.entries()) {
      if (!a || a.kind!==(i===0?'share':'result') || !validTime(a.total) || a.total>64 ||
          !Array.isArray(a.parts) || a.parts.length>a.total) throw bad();
      for(const [j,p] of a.parts.entries()) {
        if(!p || !['attempted','confirmed','unknown'].includes(p.state) ||
           (p.state==='confirmed' ? !id(p.receipt) : p.receipt!==undefined || j!==a.parts.length-1)) throw bad();
      }
    }
  }
  return s;
}

export async function loadSync(path:string,binding:string) {
  try {return parseSync(await readFile(path,'utf8'),binding);}
  catch(e) {if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e;}
}

export function pendingSegments(s:SyncState) {
  return s.candidates.flatMap(c=>c.attempts).filter(a=>a.parts.length!==a.total || a.parts.some(p=>p.state!=='confirmed')).length;
}

// Only the local preview prints this proof. Never put it into the chat ledger.
// It is bound to the current process session, target, exact projected text and expiry.
export function previewProof(s:SyncState,c:Candidate,expires:number) {
  return expires+'-'+createHmac('sha256',s.session).update(JSON.stringify([
    s.binding,s.mode,c.id,c.turn,c.digest,c.started,c.completed,expires,
  ])).digest('hex').slice(0,24);
}
