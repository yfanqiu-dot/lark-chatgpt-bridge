import { desktopHostMain } from './host';
void desktopHostMain().then(result=>{
  // The standalone CLI owns this event loop. After a verified GUI exit,
  // backend/proxy shutdown and lock release, bound leftover handles only.
  if(result==='managed-closed')setTimeout(()=>process.exit(process.exitCode??0),1000).unref();
}).catch(e=>{console.error(String(e));process.exitCode=1;});
