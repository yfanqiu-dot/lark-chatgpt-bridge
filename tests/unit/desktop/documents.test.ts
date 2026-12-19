import { expect, it, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { Readable } from 'node:stream';
import type { LarkChannel } from '@larksuite/channel';
import { candidates, documentChannel, extractDocument, fileLimit, matchDocuments, readDocuments, recentIntent } from '../../../src/desktop/documents';
import { recordRequest, reportMetrics, startMetrics } from '../../../src/desktop/task-metrics';
import { desktopInbound } from '../../../src/desktop/inbound';

function zip(parts:Record<string,string>) {
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(parts).map(([k,v])=>[k,strToU8(v)]))));
}
export const word = zip({'word/document.xml':'<w:document xmlns:w="example"><w:body><w:p><w:r><w:t>执行情况</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>测试项目甲</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'});
const workbook={
  'xl/workbook.xml':'<workbook><sheets><sheet name="计划" r:id="r1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml':'<sst><si><t>合计</t></si></sst>',
};
function book(value:string) {
  return zip({...workbook,'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><f>5+2</f>'+value+'</c></row><row hidden="1"><c r="A2"><v>666</v></c></row></sheetData></worksheet>'});
}

function pdf(text:string) {
  const stream='BT /F1 12 Tf 50 700 Td ('+text+') Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream'];
  let data='%PDF-1.4\n', xref='xref\n0 6\n0000000000 65535 f \n';
  objects.forEach((object,i)=>{
    xref+=String(data.length).padStart(10,'0')+' 00000 n \n';
    data+=(i+1)+' 0 obj\n'+object+'\nendobj\n';
  });
  return Buffer.from(data+xref+'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n'+data.length+'\n%%EOF');
}

it('reads isolated Word paragraphs, sheet references and a PDF text layer',async()=>{
  expect((await extractDocument('a.docx',word))).toMatchObject({text:expect.stringContaining('测试项目甲')});
  const result=await extractDocument('b.xlsx',book('<v>7</v>'));
  expect(result).toMatchObject({text:expect.stringContaining('A1=合计\tB1=7 [缓存]')});
  expect(JSON.stringify(result)).not.toContain('666');
  expect(await extractDocument('c.pdf',pdf('Annual 2026'))).toMatchObject({text:expect.stringContaining('Annual 2026')});
},20000);
it('distinguishes formatted numbers, dates and unknown display formats from raw numeric values',async()=>{
  const data=zip({...workbook,
    'xl/styles.xml':'<styleSheet><numFmts><numFmt numFmtId="164" formatCode="0.0%"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="14"/><xf numFmtId="999"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c r="A1" s="1"><v>0.372</v></c><c r="B1" s="2"><v>45292</v></c><c r="C1" s="3"><v>5</v></c></row></sheetData></worksheet>',
  });
  const result=await extractDocument('formats.xlsx',data);
  expect(result).toMatchObject({text:expect.stringContaining('A1=37.2%')});
  expect(result).toMatchObject({text:expect.stringContaining('B1=2024-01-01')});
  expect(result).toMatchObject({text:expect.stringContaining('C1=5 [原始值')});
});
it('refuses unreadable, excessive or active inputs',async()=>{
  const bad:[string,Buffer][]=[
    ['scan.pdf',pdf('')],['f.xlsx',book('')],['empty.txt',Buffer.from(' ')],['bad.md',Buffer.from([255])],
    ['macro.docx',zip({'word/vbaProject.bin':'x','word/document.xml':'<document><body><t>q</t></body></document>'})],
    ['x.txt',Buffer.alloc(fileLimit+1)],['x.doc',Buffer.from('doc')],['x.pdf',word],
    ['unsafe.docx',zip({'word/document.xml':'<!DOCTYPE document><document><body><t>a</t></body></document>'})],
    ['big.txt',Buffer.alloc(60001,65)],
  ];
  for(const [name,data] of bad) expect(await extractDocument(name,data),name).toHaveProperty('problem');
},25000);
const files=['年度总结一.docx','年度总结二.pdf','建设规划.xlsx'].map((name,i)=>({name,id:'m'+i,key:'key'+i}));
it('includes three formats and keeps one copy of identical content',async()=>{
  const download=vi.fn(async f=>[word,pdf('second-report'),book('<v>7</v>')][files.indexOf(f)]!);
  const result=await readDocuments({download,recent:async()=>({files,partial:false}),direct:async()=>[]},[...files,files[0]!]);
  expect(result.failures).toEqual([]);
  expect(result.body).toContain('second-report');expect(result.body).toContain('B1=7');
  expect(result.body.match(/测试项目甲/g)).toHaveLength(1);
  expect(download).toHaveBeenCalledTimes(3);
},15000);
it('selects only unambiguous sets when users explicitly refer to recent materials',()=>{
  const prompt='请用群里我刚发的两份年度总结和规划撰写新闻';
  expect(recentIntent(prompt)).toBe(true);
  expect(recentIntent('两份总结和一份规划')).toBe(true);
  expect(recentIntent('请帮我起草三份报告')).toBe(false);
  expect(recentIntent('用刚发的预算.xlsx')).toBe(true);
  expect(matchDocuments('用刚发的预算.xlsx',files.slice(2),false)).toEqual([]);
  expect(matchDocuments('请参考刚发的两份总结和两份规划',files,false)).toEqual([]);
  expect(recentIntent('请帮我起草一个通知')).toBe(false);
  expect(matchDocuments(prompt,files,false)).toEqual(files);
  expect(matchDocuments(prompt,files,true)).toEqual([]);
  expect(matchDocuments(prompt,[...files,files[1]!],false)).toEqual([]);
  expect(matchDocuments('刚发的三份文件',files.slice(0,2),false)).toEqual([]);
});
it('excludes foreign, stale, withdrawn, future and out-of-thread material',()=>{
  const m={chat_id:'g',sender:{id:'u'},message_id:'one',msg_type:'file',create_time:'999999',thread_id:'t',
    body:{content:JSON.stringify({file_key:'file_key',file_name:'report.txt'})}};
  const others=[{chat_id:'x'},{sender:{id:'x'}},{deleted:true},{thread_id:'other'},{create_time:'1'},{create_time:'1000001'}];
  const result=candidates([m,m,...others.map((x,i)=>({...m,message_id:String(i),...x}))],'g','u',{at:1000000,thread:'t'},false);
  expect(result.files.map(f=>f.id)).toEqual(['one']);
});
it('uses only the original attachment and bounds the download stream',async()=>{
  const get=vi.fn(async()=>({getReadableStream:()=>Readable.from([Buffer.alloc(4),Buffer.alloc(4)])}));
  const channel={rawClient:{im:{v1:{messageResource:{get}}}},fetchRawMessage:async()=>[
    {chat_id:'g',sender:{id:'u'},message_id:'m',msg_type:'file',body:{content:'{"file_key":"x","file_name":"a.txt"}'}},
  ]} as unknown as LarkChannel;
  const port=documentChannel(channel,'g','u');
  const [f]=await port.direct('m');
  expect(f).toEqual({id:'m',key:'x',name:'a.txt'});
  await expect(port.direct('unrelated')).rejects.toThrow();
  await expect(documentChannel(channel,'g','other').direct('m')).rejects.toThrow();
  await expect(port.download({...f!,key:'changed'},6)).rejects.toThrow();
  await expect(port.download({...f!,id:'withdrawn'},6)).rejects.toThrow();
  expect(get).not.toHaveBeenCalled();
  await expect(port.download(f!,6)).rejects.toThrow();
  expect(get).toHaveBeenCalledWith({path:{message_id:'m',file_key:'x'},params:{type:'file'}});
});
it('removes SDK file tags only for supported file posts and never treats a file as a command',()=>{
  const m={messageId:'m',chatId:'g',senderId:'u',content:'写简报\n<file key="key" name="a.txt"/>',rawContentType:'post',
    resources:[{type:'file',fileKey:'key'}],mentions:[],mentionedBot:true};
  expect(desktopInbound(m,'bot',true,true)).toMatchObject({attached:true,content:'写简报',unsupported:false});
  expect(desktopInbound(m,'bot',true)).toMatchObject({unsupported:true});
});
it('counts requests by turn without storing tokens, commands or inferring a decision',()=>{
  const m=startMetrics(100);
  const a={token:'secret',description:'not logged',method:'item/commandExecution/requestApproval',requestId:1,turnId:'turn',threadId:'thread',decisions:[]};
  recordRequest(m,a,200);recordRequest(m,a,250);
  expect(reportMetrics(m,1200)).toContain('命令 1');
  expect(reportMetrics(m,1200)).toContain('飞书决定 0');
  expect(JSON.stringify(m)).not.toMatch(/secret|not logged/);
});
