import type { InboundMessage } from './controller';

interface ChannelMessage {
  messageId: string; chatId: string; senderId: string; content: string;
  rawContentType: string; resources: readonly unknown[]; mentionedBot: boolean; senderIsBot?: boolean;
  mentions: ReadonlyArray<{key: string; name?: string; isBot?: boolean; openId?: string}>;
  threadId?: string; chatMode?: string; chatType?: 'p2p'|'group';
  replyToMessageId?: string; rootId?: string;
  createTime?:number;
}

/** Feishu sends ordinary formatted text as `post`; the channel already normalizes
 * its text and resource list. Accept both text envelopes without enabling media.
 */
export function desktopInbound(msg: ChannelMessage, botOpenId?: string, enhanced = false, documents=false): InboundMessage | undefined {
  const attached=documents && msg.rawContentType==='post' && msg.resources.length>0 &&
    msg.resources.every(r=>r && typeof r==='object' && 'type' in r && r.type==='file');
  const unsupported = !attached && Boolean(msg.resources.length || !['text','post'].includes(msg.rawContentType));
  if (!enhanced && unsupported) return;
  let content=msg.content;
  for(const mention of msg.mentions.filter(m=>m.isBot || (botOpenId && m.openId===botOpenId))){
    if (enhanced) {
      // The SDK normally removes placeholders. Do not strip a literal name from the user's text.
      if (/^@_user_\d+$/.test(mention.key)) content=content.replace(new RegExp(mention.key+'(?!\\d)','g'),' ');
      continue;
    }
    content=content.replace(mention.key,'');
    if(mention.name)content=content.replace(`@${mention.name}`,'');
  }
  if (attached) content=content.replace(/<file key="[^"]+"(?: name="[^"]*")?\s*\/>/g,'');
  if (enhanced) content = cleanParagraphs(content);
  return {messageId:msg.messageId,chatId:msg.chatId,senderId:msg.senderId,content,
    ...(documents?{attached,createdAt:msg.createTime,feishuThread:msg.threadId||undefined,missingThread:msg.chatMode==='topic'&&!msg.threadId}:{}),
    ...(enhanced ? {unsupported, parentId:msg.replyToMessageId,
      ambiguousRoot:Boolean(msg.replyToMessageId && msg.replyToMessageId===msg.rootId &&
        (msg.chatMode==='topic' || (!msg.chatMode && msg.threadId)))} : {}),
    mentionedBot:msg.mentionedBot,isBot:Boolean(msg.senderIsBot || (botOpenId && msg.senderId===botOpenId)),
    replyInThread:msg.chatType==='p2p'?false:Boolean(msg.threadId || msg.chatMode==='topic'),
    ...(msg.chatType?{chatType:msg.chatType}:{})};
}

export function cleanParagraphs(value: string): string {
  const text = value.trim();
  if (!text.startsWith('<p>') || !text.endsWith('</p>') || text.includes('`')) return text;
  const parts = text.slice(3,-4).split(/<\/p>\s*<p>/);
  if (parts.some(part => /<\/?p>/.test(part))) return text;
  return parts.map(part => part.replace(/<br\s*\/?>/g,'\n').trim()).join('\n\n');
}
