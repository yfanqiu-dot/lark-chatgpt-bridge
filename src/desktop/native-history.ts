import { desktopHistoryItem } from './history-item';
import type { DesktopRpc } from './rpc';

export type Reader = Pick<DesktopRpc,'call'|'connect'|'close'>;

// Shared by the archive and the opt-in observer. Submission/approval RPCs use
// their own connections and never wait for these background readers.
const waiting:Array<()=>void>=[];
let readers=0;
export async function withHistorySlot<T>(read:()=>Promise<T>) {
  if(readers>=2) await new Promise<void>(resume=>waiting.push(resume));
  else readers++;
  try {return await read();}
  finally {
    const next=waiting.shift();
    if(next) next(); else readers--;
  }
}

async function* pages(rpc:Reader, method:string, params:Record<string,unknown>) {
  const seen=new Set<string>();
  let cursor:string|undefined;
  do {
    const page=await rpc.call(method,{...params,...(cursor?{cursor}:{})});
    if (!Array.isArray(page?.data)) throw Error('Invalid desktop history page');
    cursor=page.nextCursor??undefined;
    if (cursor!==undefined) {
      if (!cursor || typeof cursor!=='string' || seen.has(cursor) || !page.data.length)
        throw Error('Invalid desktop history cursor');
      seen.add(cursor);
    }
    yield page.data;
  } while(cursor);
}

// Descending turn pages. Stop only after reaching both the previous head and
// every still-open turn, even if a newer turn finished first.
export async function readTurns(rpc:Reader,threadId:string,until:string[] = []) {
  const wanted=new Set(until), seen=new Set<string>();
  const turns:any[]=[];
  for await (const page of pages(rpc,'thread/turns/list',{threadId,limit:50,itemsView:'notLoaded'})) {
    for (const turn of page) {
      if (typeof turn?.id!=='string' || !turn.id || seen.has(turn.id) ||
          (turn.threadId!=null && turn.threadId!==threadId)) throw Error('Invalid native turn');
      seen.add(turn.id); wanted.delete(turn.id); turns.push(turn);
    }
    if (until.length && !wanted.size) break;
  }
  if (wanted.size) throw Error('Incomplete desktop history');
  return turns;
}

export async function readTurnItems(rpc:Reader,threadId:string,turnId:string) {
  const items:any[]=[], ids=new Set<string>();
  for await (const page of pages(rpc,'thread/items/list',{threadId,turnId,limit:100,sortDirection:'asc'})) {
    for (const entry of page) {
      if (entry?.turnId!==turnId || typeof entry.item?.type!=='string' ||
          (entry.threadId!=null && entry.threadId!==threadId)) throw Error('Item belongs to another turn');
      const id=entry.item.id;
      if (id!=null) {
        if(typeof id!=='string'||!id||ids.has(id)) throw Error('Invalid native item identity');
        ids.add(id);
      }
      items.push(desktopHistoryItem(entry));
    }
  }
  return items;
}

export function itemText(item:any):string {
  if (typeof item.text==='string') return item.text;
  if (!Array.isArray(item.content)) return '';
  return item.content.filter((x:any)=>x?.type==='text' && typeof x.text==='string').map((x:any)=>x.text).join('\n');
}
