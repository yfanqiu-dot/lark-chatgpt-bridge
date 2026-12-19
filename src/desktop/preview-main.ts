import { readFile } from 'node:fs/promises';
import { parseTopicConfig } from './topics';
import { preview } from './sync-preview';

// A separate process entry with no consumer or mutation dispatch.
async function main() {
  const [file,chat,id,...extra]=process.argv.slice(2);
  if (!file || file.startsWith('-') || !chat || !/^oc_[a-zA-Z0-9]+$/.test(chat) ||
      (id!==undefined && !/^[a-f0-9]{12}$/.test(id)) || extra.length) {
    console.error('Usage: lark-chatgpt-preview <config.json> <chatId> [shortId]');
    process.exitCode=2;
    return;
  }
  const config=parseTopicConfig(JSON.parse(await readFile(file,'utf8')));
  console.log(await preview(config,chat,id));
}
void main().catch(()=>{
  console.error('无法核验预览，请核对绑定、运行状态及答复显示权限。');
  process.exitCode=1;
});
