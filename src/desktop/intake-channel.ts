import type { LarkChannel } from '@larksuite/channel';
import { cleanParagraphs } from './inbound';
import { documentChannel, type DocumentsPort } from './documents';

export type Quote = { text: string } | { problem: string };
export interface Progress { text: string; token?: string; ambiguous?: boolean; retry?: boolean; partial?:boolean }
export interface Target { messageId: string; replyInThread: boolean }
export interface IntakePort {
  documents?:DocumentsPort;
  quote(id: string): Promise<Quote>;
  history(): Promise<{ ids: string[]; partial: boolean; times?:Map<string,number> }>;
  receipt(to: Target, progress: Progress, card: boolean): Promise<string>;
  update(id: string, progress: Progress): Promise<void>;
}

interface RawMessage {
  message_id?: string; chat_id?: string; deleted?: boolean; msg_type?: string; create_time?: string;
  body?: {content?:string}; sender?: {id?:string; id_type?:string; sender_type?:string};
  mentions?: {key?:string; name?:string; id?:string|{open_id?:string}}[];
}

const unsupported = { problem:'引用包含暂不支持的内容，请补发纯文字' };
export const quoteLimit = 30_000;

// Reject unknown blocks rather than accepting the SDK's fallback/partial rendering as a complete source.
export function readQuote(chat: string, id: string, item?: RawMessage): Quote {
  if (!item || item.message_id !== id || item.chat_id !== chat) return { problem:'无法核实本群引用' };
  if (item.deleted) return { problem:'引用已撤回' };
  if (item.msg_type !== 'text' && item.msg_type !== 'post') return unsupported;
  const raw = item.body?.content;
  if (!raw || raw.length > 500_000) return { problem:'引用为空或过大' };
  try {
    const data = JSON.parse(raw);
    let text = '';
    if (item.msg_type === 'text') {
      if (typeof data?.text !== 'string') return unsupported;
      text = data.text;
      for (const m of item.mentions ?? []) {
        if (m.key && m.name) text = text.split(m.key).join('@'+m.name);
      }
    } else {
      const post = data?.zh_cn ?? data?.en_us ?? data;
      if (!Array.isArray(post?.content) || post.files?.length || data.files?.length) return unsupported;
      const lines: string[] = post.title ? [String(post.title)] : [];
      for (const line of post.content) {
        if (!Array.isArray(line)) return unsupported;
        let value = '';
        for (const node of line) {
          if (['text','md','code_block'].includes(node.tag) && typeof node.text === 'string') value += node.text;
          else if (node.tag === 'a' && (node.text || node.href)) value += node.text || node.href;
          else if (node.tag === 'at' && node.user_name) value += '@'+node.user_name;
          else if (node.tag === 'hr') value += '---';
          else if (node.tag === 'emotion' && node.emoji_type) value += '['+node.emoji_type+']';
          else return unsupported;
        }
        lines.push(value);
      }
      text = lines.join('\n');
    }
    text = cleanParagraphs(text);
    if (!text || text.length > quoteLimit) return {problem:'引用为空或超出 30000 字符，请缩小范围'};
    return {text};
  } catch { return {problem:'引用格式无法解析'}; }
}

export function historyCandidates(items: RawMessage[], chat: string, owner: string, bot: string, now: number) {
  const ids = new Set<string>();
  let partial = false;
  for (const m of items) {
    if (m.deleted || m.sender?.sender_type==='app' || m.sender?.sender_type==='bot') continue;
    if (m.chat_id !== chat || !m.message_id || !m.sender?.id || !Number.isFinite(Number(m.create_time)) ||
        (m.sender.id_type && m.sender.id_type !== 'open_id')) { partial = true; continue; }
    const time = Number(m.create_time);
    if (time < now - 600_000 || time > now || m.sender.id !== owner) continue;
    if (m.mentions?.some(x => (typeof x.id === 'string' ? x.id : x.id?.open_id) === bot)) ids.add(m.message_id);
  }
  return {ids:[...ids], partial};
}

function card(p: Progress) {
  const actions = p.ambiguous ? [['quote','引用根消息'],['plain','只用本条文字']] : p.retry ? [['retry','重新读取']] : [];
  if (p.partial) actions.push(['partial','仅用已读资料']);
  if (p.token) actions.push(['cancel','取消任务']);
  return { schema:'2.0', config:{update_multi:true}, body:{ elements:[
    {tag:'div',text:{tag:'plain_text',content:p.text}},
    ...actions.map(([action,label])=>({tag:'button',text:{tag:'plain_text',content:label},
      behaviors:[{type:'callback',value:{material:p.token,action}}]})),
  ]}};
}

export function intakeChannel(channel:LarkChannel, chat:string, owner:string): IntakePort {
  return {
    documents:documentChannel(channel,chat,owner),
    async quote(id) {
      const items = await channel.fetchRawMessage(id);
      return readQuote(chat,id,items[0] as RawMessage|undefined);
    },
    async history() {
      const bot = channel.botIdentity?.openId;
      if (!bot) throw Error('Bot identity unavailable');
      const now = Date.now();
      const res = await channel.rawClient.im.v1.message.list({params:{
        container_id_type:'chat',container_id:chat,page_size:50,sort_type:'ByCreateTimeDesc',
        start_time:String(Math.floor((now-600_000)/1000)), end_time:String(Math.floor(now/1000)+1),
      }});
      if (res.code || !Array.isArray(res.data?.items)) throw Error('History unavailable');
      const result = historyCandidates(res.data.items,chat,owner,bot,now);
      result.partial ||= res.data.has_more !== false;
      return {...result,times:new Map(res.data.items.map(item=>[item.message_id!,Number(item.create_time)]))};
    },
    async receipt(to,p,useCard) {
      const result = await channel.send(chat,useCard ? {card:card(p)} : {text:p.text},
        {replyTo:to.messageId,replyInThread:to.replyInThread});
      if (!result.messageId) throw Error('Receipt unavailable');
      return result.messageId;
    },
    update: (id,p) => channel.updateCard(id,card(p)),
  };
}
