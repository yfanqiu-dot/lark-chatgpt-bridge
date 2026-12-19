import type { Approval } from './backend';
import { createHash } from 'node:crypto';

export interface TaskMetrics {
  received:number;
  delivered?:number;
  ended?:number;
  requests:Record<string,'command'|'change'|'permission'|'input'>;
  cards:number;
  decisions:number;
  selections:number;
  supplements:number;
  waitStart?:number;
  waitMs:number;
}
export function validMetrics(m:TaskMetrics) {
  return m && [m.received,m.cards,m.decisions,m.selections,m.supplements,m.waitMs].every(n=>Number.isSafeInteger(n)&&n>=0) &&
    [m.delivered,m.ended,m.waitStart].every(n=>n===undefined||Number.isSafeInteger(n)) &&
    m.requests && typeof m.requests==='object' && !Array.isArray(m.requests) &&
    Object.entries(m.requests).every(([key,kind])=>/^[a-f0-9]{64}$/.test(key) && ['command','change','permission','input'].includes(kind));
}
export function startMetrics(now:number):TaskMetrics {
  return {received:now,requests:{},cards:0,decisions:0,selections:0,supplements:0,waitMs:0};
}
export function startWait(stats:TaskMetrics,now:number) {stats.waitStart??=now;}
export function endWait(stats:TaskMetrics,now:number) {
  if(stats.waitStart!==undefined) stats.waitMs+=Math.max(0,now-stats.waitStart);
  delete stats.waitStart;
}
export function recordRequest(stats:TaskMetrics,req:Approval,now:number) {
  const id=createHash('sha256').update(JSON.stringify([req.turnId,req.requestId])).digest('hex');
  stats.requests[id]??=req.method==='item/commandExecution/requestApproval'?'command':
    req.method==='item/fileChange/requestApproval'?'change':
    req.method==='item/permissions/requestApproval'?'permission':'input';
  startWait(stats,now);
}
export function reportMetrics(stats:TaskMetrics,now:number) {
  const kinds=Object.values(stats.requests);
  const n=(kind:string)=>kinds.filter(k=>k===kind).length;
  const seconds=(ms:number)=>Math.max(0,ms/1000).toFixed(1);
  const waiting=stats.waitMs+(stats.waitStart===undefined?0:Math.max(0,now-stats.waitStart));
  return [
    '最近任务原生请求 '+kinds.length+'（命令 '+n('command')+'，文件 '+n('change')+'，权限 '+n('permission')+'，补充 '+n('input')+'）',
    '审批通知 '+stats.cards+'，飞书决定 '+stats.decisions+'，选材 '+stats.selections+'，补充操作 '+stats.supplements,
    '可观测交互 '+(stats.decisions+stats.selections+stats.supplements)+' 次，耗时 '+seconds((stats.delivered??stats.ended??now)-stats.received)+' 秒，等待 '+seconds(waiting)+' 秒',
  ].join('\n');
}
