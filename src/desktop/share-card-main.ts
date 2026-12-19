import { readFile } from 'node:fs/promises';
import { currentTarget, preview } from './sync-preview';
import { loadSync, syncBinding, syncPath } from './sync-journal';
import { requestReviewCard } from './review-cards';
import { parseTopicConfig } from './topics';

async function main(){
  const [file,chat,id,...extra]=process.argv.slice(2);
  if(!file || !chat || !/^oc_[a-zA-Z0-9]+$/.test(chat) || !id || !/^[a-f0-9]{12}$/.test(id) || extra.length)
    throw Error('Invalid arguments');
  const config=parseTopicConfig(JSON.parse(await readFile(file,'utf8')));
  const {binding,mode}=await currentTarget(config,chat);
  if(mode!=='manual'||!config.experience?.bindings.some(p=>p.chatId===chat&&p.threadId===binding.threadId&&p.shareCard))
    throw Error('Disabled');
  const state=await loadSync(syncPath(config.registryFile,chat),syncBinding(binding));
  const selected=state?.candidates.find(c=>c.id===id);
  if(!state||!selected||selected.attempts.length)throw Error('Unavailable');
  const command=(await preview(config,chat,id)).split('\n').at(-1);
  if(!command?.startsWith('/sync share '+id+' '))throw Error('Invalid preview');
  await requestReviewCard(state,command);
  console.log('确认卡已发至目标群，正文尚未发送。请在五分钟内点击卡片。');
}
void main().catch(()=>{
  console.error('未能确认新卡片，请先检查原群是否已有卡片，再核对本地预览及服务状态。');
  process.exitCode=1;
});
