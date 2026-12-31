import { SaxesParser } from 'saxes';
import * as yauzl from 'yauzl';
import { posix as path } from 'node:path';

const FILE_LIMIT = 4 * 1024 * 1024, XML_LIMIT = 16 * 1024 * 1024, ENTRY_LIMIT = 512;
const CELL_LIMIT = 100_000;
type XmlNode = { name: string, attrs: Record<string,string>, text: string, children: XmlNode[] };
const invalid = () => new Error('assert:xlsx invalid or unsupported XLSX (values redacted)');
function parseXml(input: Buffer): XmlNode {
  const root: XmlNode = {name:'',attrs:{},children:[],text:''};
  const stack = [root]; let nodes = 0;
  const parser = new SaxesParser({xmlns:false});
  parser.on('doctype', () => { throw invalid(); });
  parser.on('opentag', t => {
    if (++nodes > 400_000 || stack.length > 64) throw invalid();
    const node: XmlNode = {name:t.name.split(':').pop()!,attrs:{...t.attributes},children:[],text:''};
    stack.at(-1)!.children.push(node); stack.push(node);
  });
  parser.on('text', t => {stack.at(-1)!.text += t;});
  parser.on('cdata', t => {stack.at(-1)!.text += t;});
  parser.on('closetag', () => {stack.pop();});
  try { parser.write(input.toString('utf8')).close(); } catch { throw invalid(); }
  if (root.children.length !== 1) throw invalid();
  return root.children[0];
}
const children = (node: XmlNode | undefined, name: string) => node?.children.filter(n=>n.name===name) || [];
const child = (node: XmlNode | undefined, name: string) => children(node,name)[0];
function stringText(node: XmlNode): string {
  return children(node,'t').map(t=>t.text).join('') + children(node,'r').map(r=>child(r,'t')?.text||'').join('');
}
function readZip(payload: Buffer): Promise<Map<string,Buffer>> {
  if (payload.length > FILE_LIMIT) return Promise.reject(invalid());
  return new Promise((resolve,reject) => {
    yauzl.fromBuffer(payload,{lazyEntries:true,validateEntrySizes:true}, (error, zip) => {
      if(error || !zip) return reject(invalid());
      const entries = new Map<string,Buffer>(); let total=0, count=0;
      const bad = () => {zip.close(); reject(invalid());};
      zip.on('error', bad); zip.on('end', () => resolve(entries));
      zip.on('entry', (entry:yauzl.Entry) => {
        if (++count>ENTRY_LIMIT || entry.uncompressedSize>XML_LIMIT || (total+=entry.uncompressedSize)>XML_LIMIT) return bad();
        if (!entry.fileName.endsWith('.xml') && !entry.fileName.endsWith('.rels')) {zip.readEntry();return;}
        if(entries.has(entry.fileName)) return bad();
        zip.openReadStream(entry,(err,stream)=>{
          if(err||!stream)return bad();
          const chunks: Buffer[]=[]; let length=0;
          stream.on('error',bad); stream.on('data', chunk=>{
            length+=chunk.length;
            if(length>entry.uncompressedSize||length>XML_LIMIT){stream.destroy();bad();}
            else chunks.push(Buffer.from(chunk));
          });
          stream.on('end',()=>{entries.set(entry.fileName,Buffer.concat(chunks));zip.readEntry();});
        });
      });
      zip.readEntry();
    });
  });
}
function colIndex(ref: string): [number,number] {
  const match=ref.match(/^([A-Z]{1,3})([1-9]\d{0,5})$/);
  if(!match)throw invalid();
  let col=0;for(const c of match[1]) col=col*26+c.charCodeAt(0)-64;
  const row=Number(match[2]);if(row*col>CELL_LIMIT)throw invalid();
  return [row-1,col-1];
}
const normalize=(v: unknown): string => v === null || v === undefined ? '' : typeof v==='string'||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v) ? String(v) : (()=>{throw invalid();})();
export async function assertXlsx(payload: Buffer|undefined, sheet: unknown, headers: unknown, rows: unknown): Promise<void> {
  if(!payload)throw new Error('assert:xlsx no captured download payload');
  if(!Array.isArray(headers)||headers.length===0||!headers.every(c=>typeof c==='string')||!Array.isArray(rows)||!rows.every(r=>Array.isArray(r)&&r.length===headers.length)||(rows.length+1)*headers.length>CELL_LIMIT||sheet!==undefined&&typeof sheet!=='string')
    throw new Error('assert:xlsx requires string headers, matching rows and optional sheet name');
  const expected=[headers,...rows].map(r=>r.map(normalize));
  let actual: string[][];
  try {
    const entries=await readZip(payload);
    const xml=(name:string)=>{const b=entries.get(name);if(!b)throw invalid();return parseXml(b);};
    const workbook=xml('xl/workbook.xml'), rels=xml('xl/_rels/workbook.xml.rels');
    const worksheets=children(child(workbook,'sheets'),'sheet');
    const selected=sheet===undefined?worksheets[0]:worksheets.find(s=>s.attrs.name===sheet);
    if(!selected)throw new Error('assert:xlsx requested sheet not found');
    const rel=children(rels,'Relationship').find(r=>r.attrs.Id===selected.attrs['r:id']);
    if(!rel||rel.attrs.TargetMode==='External'||!rel.attrs.Type?.endsWith('/worksheet')||!rel.attrs.Target)throw invalid();
    const target=rel.attrs.Target;
    const file=target.startsWith('/')?target.slice(1):path.normalize(path.join('xl',target));
    if(!file.startsWith('xl/')||!file.endsWith('.xml'))throw invalid();
    const shared=entries.has('xl/sharedStrings.xml')?children(xml('xl/sharedStrings.xml'),'si').map(stringText):[];
    const cells=new Map<string,string>();let nr=0,nc=0;
    for(const row of children(child(xml(file),'sheetData'),'row')){
      for(const cell of children(row,'c')){
        const [r,c]=colIndex(cell.attrs.r);if(cells.has(r+':'+c)||cells.size>=CELL_LIMIT)throw invalid();
        const val=child(cell,'v')?.text??'';
        let value=val;
        if(cell.attrs.t==='s'){if(!/^\d+$/.test(val)||Number(val)>=shared.length)throw invalid();value=shared[Number(val)];}
        else if(cell.attrs.t==='inlineStr'){const inline=child(cell,'is');value=inline?stringText(inline):'';}
        else if(cell.attrs.t==='b'){if(val!=='0'&&val!=='1')throw invalid();value=val==='1'?'true':'false';}
        else if(cell.attrs.t==='e')throw invalid();
        if(value!==''){nr=Math.max(nr,r+1);nc=Math.max(nc,c+1);}
        cells.set(r+':'+c,value);
      }
    }
    if(nr*nc>CELL_LIMIT)throw invalid();
    actual=Array.from({length:nr},(_,r)=>Array.from({length:nc},(_,c)=>cells.get(r+':'+c)??''));
  } catch(e) {
    if(e instanceof Error&&e.message==='assert:xlsx requested sheet not found')throw e;
    throw invalid();
  }
  // Compare every expected cell including explicitly empty trailing fields; never report any operand.
  for(let r=0;r<Math.max(actual.length,expected.length);r++){
    if(r>=actual.length||r>=expected.length)throw new Error('assert:xlsx row mismatch at row '+r+' (zero-based)');
    for(let c=0;c<Math.max(actual[r].length,expected[r].length);c++){
      if(c>=expected[r].length||(actual[r][c]??'')!==expected[r][c])throw new Error('assert:xlsx mismatch at row '+r+', column '+c+' (zero-based; values redacted)');
    }
  }
}
