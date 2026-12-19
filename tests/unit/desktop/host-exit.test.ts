import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {expect,it,vi} from 'vitest';
import {PassThrough} from 'node:stream';
import {stopOwnedChild} from '../../../src/desktop/host';

it('closes a still-open diagnostics stream even for an already exited child',async()=>{
  const stderr=new PassThrough(),kill=vi.fn();
  expect(await stopOwnedChild({exitCode:0,stderr,kill} as unknown as ReturnType<typeof spawn>)).toBe(true);
  expect(stderr.destroyed).toBe(true);
  expect(kill).not.toHaveBeenCalled();
});

it.each(['managed-closed',undefined])('bounds residual CLI handles only after managed cleanup: %s',async result=>{
  vi.useFakeTimers();
  const exit=vi.spyOn(process,'exit').mockImplementation((()=>{}) as typeof process.exit);
  try{
    vi.resetModules();
    vi.doMock('../../../src/desktop/host',()=>({desktopHostMain:async()=>result}));
    await import('../../../src/desktop/host-main');
    await vi.advanceTimersByTimeAsync(999);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledTimes(result?1:0);
  }finally{vi.doUnmock('../../../src/desktop/host');exit.mockRestore();vi.useRealTimers();vi.resetModules();}
});

it('releases the server pipe on direct exit even when a descendant inherited stderr',async()=>{
  const code=`
    const helper=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},4000)'],
      {windowsHide:true,stdio:['ignore','ignore',2]});
    helper.once('spawn',()=>process.stdout.write('ready'));
    setInterval(()=>{},1000);
  `;
  const child=spawn(process.execPath,['-e',code],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  try{
    await once(child.stdout,'data');
    const closed=once(child,'close');
    expect(await stopOwnedChild(child)).toBe(true);
    expect(child.stderr.destroyed).toBe(true);
    await closed;
    expect(await stopOwnedChild(child)).toBe(true);
  }finally{if(child.exitCode===null && !child.signalCode)child.kill();child.stderr.destroy();}
},3000);
