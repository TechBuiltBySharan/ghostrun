// Actual installed package regression fixture for HTTP and binary export contracts.
import { createServer } from 'node:http';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import {deflateRawSync} from 'node:zlib';

function crc32(bytes) {
 let c=0xffffffff;
 for(const byte of bytes){c^=byte;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}
 return (c^0xffffffff)>>>0;
}
export function fixtureXlsx() {
 // Deflated ZIP entries with CRC, central directory and EOCD. Real OOXML workbook, no third-party generator.
 const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
 const relns='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
 const pns='http://schemas.openxmlformats.org/package/2006/relationships';
 const files={
  '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
  '_rels/.rels':'<Relationships xmlns="'+pns+'"><Relationship Id="rId1" Type="'+relns+'/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  'xl/workbook.xml':'<workbook xmlns="'+ns+'" xmlns:r="'+relns+'"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':'<Relationships xmlns="'+pns+'"><Relationship Id="rId1" Type="'+relns+'/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml':'<worksheet xmlns="'+ns+'"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Count</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Alex</t></is></c><c r="B2"><v>2</v></c></row></sheetData></worksheet>'
 };
 const chunks=[],central=[];let offset=0;
 for(const [name,xml] of Object.entries(files)){
  const n=Buffer.from(name),b=Buffer.from(xml),crc=crc32(b),compressed=deflateRawSync(b),l=Buffer.alloc(30),c=Buffer.alloc(46);
  l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(8,8);l.writeUInt32LE(crc,14);l.writeUInt32LE(compressed.length,18);l.writeUInt32LE(b.length,22);l.writeUInt16LE(n.length,26);
  c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(8,10);c.writeUInt32LE(crc,16);c.writeUInt32LE(compressed.length,20);c.writeUInt32LE(b.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);
  chunks.push(l,n,compressed);central.push(c,n);offset+=l.length+n.length+compressed.length;
 }
 const centralBuf=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);end.writeUInt32LE(centralBuf.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...chunks,centralBuf,end]);
}
export async function qa23Api({check,assert,flow,verdict,listen,close,secrets,noSecrets,gr}) {
 const redirectSecret='fixture-location-token-X839';secrets.push(redirectSecret);
 let follows=0;
 const s=createServer((q,r)=>{
  const p=new URL(q.url,'http://127.0.0.1').pathname;
  if(p==='/redirect'){r.writeHead(302,{Location:'/target?token='+redirectSecret});return r.end();}
  if(p==='/target'){follows++;return r.end('ok');}
  if(p==='/401'){r.statusCode=401;return r.end('denied');}
  if(p==='/export'){r.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':'attachment; filename="fixture.xlsx"'});return r.end(fixtureXlsx());}
  r.setHeader('Content-Type','text/html');r.end('<!doctype html><a id="export" href="/export" download>Export spreadsheet</a>');
 });
 const origin='http://127.0.0.1:'+await listen(s);
 const request=(suffix,redirect)=>({action:'http:request',method:'GET',url:origin+suffix,...(redirect?{redirect}:{})});
 const status=(expected)=>({action:'assert:response',assert:'status',expected});
 const range=(expected)=>({action:'assert:response',assert:'status:range',expected});
 const xlsx=[{action:'navigate',url:origin+'/'},{action:'capture:download',selector:'#export',timeoutMs:5000}];
 const headers=['Name','Count'];
 try{
  await check('G23-02','Manual redirect exposes 302 and Location without following',async()=>{
   const before=follows;await flow('a23-manual',[request('/redirect','manual'),status(302),{action:'assert:response',assert:'header',header:'location',expected:'/target?token={{QA_REDIRECT_TOKEN}}'}]);await verdict('a23-manual',true,{stepCount:3,moreEnv:{QA_REDIRECT_TOKEN:redirectSecret}});assert.equal(follows,before);noSecrets(fs.readFileSync(path.join(gr,'data','ghostrun.db')).toString('utf8'),[redirectSecret]);
  });
  await check('G23-03','Default follows redirect',async()=>{const before=follows;await flow('a23-follow',[request('/redirect'),status(200)]);await verdict('a23-follow',true);assert.equal(follows,before+1);});
  await check('G23-04','Status range accepts expected string',async()=>{await flow('a23-range-pass',[request('/401'),range('401-403')]);await verdict('a23-range-pass',true);});
  await check('G23-05','Status range rejects 200',async()=>{await flow('a23-range-fail',[request('/target'),range('401-403')]);const v=await verdict('a23-range-fail',false,{failAt:1});assert.match(v.json.steps[1].errorMessage,/401-403/);});
  await check('G23-06','Legacy min/max range remains supported',async()=>{await flow('a23-range-legacy',[request('/401'),{action:'assert:response',assert:'status:range',min:401,max:403}]);await verdict('a23-range-legacy',true);});
  await check('G23-07','CSV assertion identifies non-CSV XLSX',async()=>{await flow('a23-not-csv',[...xlsx,{action:'assert:csv',headers,rows:[['Alex','2']]}]);const v=await verdict('a23-not-csv',false,{failAt:2});assert.match(v.json.steps[2].errorMessage,/XLSX.*not CSV/i);});
  await check('G23-08','XLSX headers and rows match',async()=>{await flow('a23-xlsx-pass',[...xlsx,{action:'assert:xlsx',sheet:'Sheet1',headers,rows:[['Alex',2]]}]);await verdict('a23-xlsx-pass',true);});
  await check('G23-09','Wrong XLSX cell reports coordinates, not values',async()=>{const wrong='QAXlsxWrongCell_42';secrets.push(wrong);await flow('a23-xlsx-fail',[...xlsx,{action:'assert:xlsx',sheet:'Sheet1',headers,rows:[['{{QA_XLSX_SECRET}}',2]]}]);const v=await verdict('a23-xlsx-fail',false,{failAt:2,moreEnv:{QA_XLSX_SECRET:wrong}});const message=v.json.steps[2].errorMessage;assert.match(message,/row 1, column 0/);noSecrets(message,['Alex',wrong]);noSecrets(v.out.stdout+v.out.stderr+v.xml+v.html,[wrong]);});
 }finally{await close(s);}
}
