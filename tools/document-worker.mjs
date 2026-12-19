// One short-lived parser per document. Input is stdin, output is a single JSON
// value. No file paths, external references or document-supplied code are run.
import { unzipSync } from 'fflate';
import { SaxesParser } from 'saxes';

const limit = 60_000;
class Incomplete extends Error {}
function requireData(condition, message = '文件损坏或格式不符') {
  if (!condition) throw new Incomplete(message);
}

function decode(bytes) {
  const text = new TextDecoder('utf-8', { fatal:true }).decode(bytes);
  requireData(!text.includes('\0'), '需要 UTF-8 文本');
  return text;
}

function archive(bytes) {
  requireData(bytes.readUInt32LE(0) === 0x04034b50);
  let total = 0;
  const names = new Set();
  const files = unzipSync(bytes, { filter({name,originalSize,size,compression}) {
    requireData(!/^(?:\/|[a-z]:)|\\|(?:^|\/)\.\.?(?:\/|$)|\0/i.test(name) && !names.has(name));
    names.add(name);
    requireData(names.size <= 2000 && (total += originalSize) <= 80*1024*1024 &&
      originalSize <= 24*1024*1024 && originalSize <= Math.max(1_000_000, size*250), '压缩内容超限');
    requireData(compression === 0 || compression === 8);
    requireData(!/vbaProject|\/embeddings\/|\/externalLinks\//i.test(name),'含宏、嵌入对象或外部数据');
    return /^(?:word\/document\.xml|xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/sheet\d+\.xml))$/.test(name);
  }});
  return files;
}

function xml(bytes, open, text, close) {
  requireData(bytes?.length);
  const parser = new SaxesParser();
  let depth = 0, events = 0;
  parser.on('doctype',()=>requireData(false,'不支持 DTD'));
  parser.on('opentag', node=>{
    requireData(++depth<=80 && ++events<=500000,'文档结构过大');
    open(node.name.split(':').at(-1),node.attributes);
  });
  parser.on('text',text);
  parser.on('cdata',text);
  parser.on('closetag',node=>{ depth--; close(node.name.split(':').at(-1)); });
  parser.write(decode(bytes)).close();
}

function docx(files) {
  let out='', writing=false, document=false, body=false;
  xml(files['word/document.xml'], tag=>{
    if (tag==='document') document=true;
    if (tag==='body') body=true;
    if (tag==='t') writing=true;
    if (tag==='tab') out+='\t';
    if (tag==='br'||tag==='cr') out+='\n';
    if (['drawing','object','pict','altChunk','del','vanish'].includes(tag))
      throw new Incomplete('Word 含图形、隐藏内容或未处理修订，请提供纯文字版');
  }, value=>{if(writing) out+=value;},tag=>{
    if (tag==='t') writing=false;
    if (tag==='p' || tag==='tr') out+='\n';
    if (tag==='tc') out=out.replace(/\n$/,'\t');
  });
  requireData(document && body);
  return out;
}

// Handle common spreadsheet formats only. Keep unsupported formats explicit.
function numberFormatter(bytes) {
  const formats=new Map([[0,'General'],[1,'0'],[2,'0.00'],[3,'#,##0'],[4,'#,##0.00'],
    [9,'0%'],[10,'0.00%'],[14,'m/d/yy'],[22,'m/d/yy h:mm']]);
  const styles=[];
  let inCells=false;
  if(bytes) xml(bytes,(tag,a)=>{
    if(tag==='numFmt') formats.set(Number(a.numFmtId),a.formatCode);
    if(tag==='cellXfs') inCells=true;
    if(tag==='xf' && inCells) styles.push(Number(a.numFmtId??0));
  },()=>{},tag=>{if(tag==='cellXfs') inCells=false;});
  return (raw,style,date1904)=>{
    const id=styles[style]??(style===0?0:undefined);
    const fmt=formats.get(id);
    if(fmt==='General') return raw;
    const number=Number(raw);
    requireData(Number.isFinite(number));
    const decimal=/^(#,##)?0(?:\.(0{1,10}))?(%)?$/.exec(fmt);
    if(decimal) {
      const digits=decimal[2]?.length??0;
      return number.toLocaleString('en-US',{style:decimal[3]?'percent':'decimal',
        useGrouping:!!decimal[1],minimumFractionDigits:digits,maximumFractionDigits:digits});
    }
    if(/^(?:y{2,4}[-/]m{1,2}[-/]d{1,2}|m{1,2}\/d{1,2}\/y{2,4})(?: h{1,2}:mm(?::ss)?)?$/i.test(fmt) &&
      number>=0 && number<2957000 && (date1904 || Math.floor(number)!==60)) {
      const epoch=date1904?Date.UTC(1904,0,1):Date.UTC(1899,11,number<60?31:30);
      const stamp=new Date(epoch+Math.round(number*86400000)).toISOString();
      return stamp.slice(0,fmt.includes(':')?19:10).replace('T',' ');
    }
    return raw+' [原始值，未套用格式 '+(id??'未知')+']';
  };
}

function xlsx(files) {
  const shared=[], sheets=[], targets=new Map();
  const format=numberFormatter(files['xl/styles.xml']);
  let date1904=false;
  let writing=false, value='';
  if (files['xl/sharedStrings.xml']) xml(files['xl/sharedStrings.xml'],tag=>{
    if(tag==='si') value='';
    if(tag==='t') writing=true;
  },s=>{if(writing)value+=s;},tag=>{
    if(tag==='t') writing=false;
    if(tag==='si') shared.push(value);
  });
  xml(files['xl/_rels/workbook.xml.rels'],(tag,a)=>{
    if(tag==='Relationship' && a.TargetMode!=='External') targets.set(a.Id,a.Target);
  },()=>{},()=>{});
  xml(files['xl/workbook.xml'],(tag,a)=>{
    if(tag==='workbookPr') date1904=['1','true'].includes(a.date1904);
    if(tag==='sheet') sheets.push({name:a.name, id:a['r:id'],hidden:a.state && a.state!=='visible'});
  },()=>{},()=>{});
  requireData(sheets.length>0 && sheets.length<=100,'工作表数量异常');
  let out='', cells=0, visibleSize=0;
  for (const sheet of sheets) {
    const target=targets.get(sheet.id);
    requireData(sheet.name && /^(?:\/xl\/)?worksheets\/sheet\d+\.xml$/.test(target));
    out+='\n工作表 '+sheet.name+'\n';
    if (sheet.hidden) {out+='[已略过隐藏表]\n';continue;}
    let cell, rowHidden=false, hiddenColumns=[], row=[];
    xml(files[target.startsWith('/')?target.slice(1):'xl/'+target],(tag,a)=>{
      if (tag==='drawing' || tag==='legacyDrawing') throw new Incomplete('工作表包含未提取的图形或批注');
      if (tag==='col' && ['1','true'].includes(a.hidden)) {
        requireData(hiddenColumns.length<256);
        hiddenColumns.push([Number(a.min),Number(a.max)]);
        out+='[已略过隐藏列 '+a.min+'–'+a.max+']\n';
      }
      if (tag==='row') {row=[];rowHidden=['1','true'].includes(a.hidden);}
      if (tag==='c') {
        requireData(++cells<=100000 && /^[A-Z]{1,3}\d+$/.test(a.r),'单元格数量或位置异常');
        const col=[...a.r.replace(/\d+$/,'')].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0);
        cell={ref:a.r,type:a.t,style:Number(a.s??0),hidden:rowHidden||hiddenColumns.some(([start,end])=>start<=col && col<=end)};
        value='';
      }
      if (cell && tag==='f') cell.formula=true;
      if (cell && (tag==='t'||tag==='v')) writing=true;
    },s=>{if(writing)value+=s;},tag=>{
      if(tag==='v'||tag==='t') writing=false;
      if(tag==='c' && cell) {
        if(!cell.hidden) {
          if(cell.formula && !value) throw new Incomplete('公式无缓存结果，请在原文件中刷新后重发');
          if(cell.type==='s') {
            requireData(/^\d+$/.test(value) && shared[Number(value)]!==undefined);
            value=shared[Number(value)];
          }
          if(cell.type==='b') value=value==='1'?'TRUE':'FALSE';
          if(value && (!cell.type || cell.type==='n')) value=format(value,cell.style,date1904);
          if(value) {
            requireData((visibleSize+=value.length)<=limit,'工作表过长，请缩小范围');
            row.push(cell.ref+'='+value+(cell.formula?' [缓存]':''));
          }
        }
        cell=undefined;
      }
      if (tag==='row') out+=rowHidden?'[已略过隐藏行]\n':row.join('\t')+'\n';
      requireData(out.length<=limit,'工作表过长，请缩小范围');
    });
  }
  requireData(visibleSize>0,'无可读单元格');
  return out;
}

async function pdf(bytes) {
  requireData(bytes.subarray(0,5).toString()==='%PDF-');
  const {getDocumentProxy}=await import('unpdf');
  const doc=await getDocumentProxy(new Uint8Array(bytes),{
    isEvalSupported:false,useWorkerFetch:false,disableFontFace:true,stopAtErrors:true,verbosity:0,
  });
  try {
    requireData(doc.numPages<=200,'PDF 超过 200 页');
    let out='';
    for(let n=1;n<=doc.numPages;n++) {
      const page=await doc.getPage(n);
      const {items}=await page.getTextContent();
      const text=items.map(i=>i.str?(i.str+(i.hasEOL?'\n':' ')):'').join('').trim();
      requireData(text && !text.includes('\ufffd'),'PDF 第 '+n+' 页无可读文字或编码异常');
      out+='第 '+n+' 页\n'+text+'\n';
      requireData(out.length<=limit,'PDF 文字超限，请分批提供');
      page.cleanup();
    }
    return out;
  } finally {await doc.loadingTask.destroy();}
}

try {
  const chunks=[];
  let size=0;
  for await(const chunk of process.stdin) {
    requireData((size+=chunk.length)<=20*1024*1024,'文件超过 20 MiB');
    chunks.push(chunk);
  }
  const bytes=Buffer.concat(chunks);
  const kind=process.argv[2];
  const extract={docx:()=>docx(archive(bytes)),xlsx:()=>xlsx(archive(bytes)),pdf:()=>pdf(bytes),
    txt:()=>decode(bytes),md:()=>decode(bytes)};
  requireData(Object.hasOwn(extract,kind));
  const text=(await extract[kind]()).trim();
  requireData(text.length && text.length<=limit,'文字为空或超过 60000 字符');
  process.stdout.write(JSON.stringify({text}));
} catch(error) {
  const problem=error instanceof Incomplete ? error.message :
    error?.name==='PasswordException' ? '文件需要密码' : '格式无效、加密或无法解析';
  process.stdout.write(JSON.stringify({problem}));
}
