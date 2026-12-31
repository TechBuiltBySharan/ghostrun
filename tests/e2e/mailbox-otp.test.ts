import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const root=resolve(__dirname,'../..'),cwd=mkdtempSync(join(tmpdir(),'ghostrun-inbox-')),gr=join(cwd,'.ghostrun');
const code='123456',token='fixture-test-inbox-token';
let origin='',seen='',requests=0;
const server=createServer((q,s)=>{
  if(q.url==='/inbox') {
    if(q.headers.authorization!=='Bearer '+token){s.statusCode=401;return s.end();}
    requests++;return s.end(JSON.stringify({messages:[{to:'fixture@example.test',subject:'Sign-up',text:'Your code is '+code,receivedAt:Date.now()}]}));
  }
  if(q.url==='/verify'){q.on('data',v=>seen+=v);return q.on('end',()=>{s.statusCode=seen===code?200:401;s.end('ok');});}
  s.statusCode=404;s.end();
});
function cli(args:string[]) {
  return new Promise<{code:number;stdout:string;stderr:string}>((r,reject)=>execFile(process.execPath,[join(root,'ghostrun.js'),...args],{
    cwd,env:{PATH:process.env.PATH,HOME:join(cwd,'home'),USERPROFILE:join(cwd,'home'),CI:'true',QA_INBOX_TOKEN:token,NO_COLOR:'1'},timeout:30000,
  },(err,stdout,stderr)=>err && typeof err.code!=='number'?reject(err):r({code:err?Number(err.code):0,stdout,stderr})));
}
beforeAll(async()=>{
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  for(const d of [join(cwd,'home'),join(gr,'profiles')]) mkdirSync(d,{recursive:true});
  writeFileSync(join(gr,'config.json'),JSON.stringify({version:'1.0',interactionMode:'auto',policies:{allowAiInCi:'off',allowAutoRepairApply:false}}));
  writeFileSync(join(gr,'profiles','qa.json'),JSON.stringify({name:'qa',auth:{strategy:'none'},services:{mailbox:{provider:'test-inbox',apiUrl:origin+'/inbox',tokenSecret:'QA_INBOX_TOKEN'}}}));
  const actions=[
    {action:'mailbox:otp',to:'fixture@example.test',subject:'Sign-up',pattern:'Your code is (\\d{6})',variable:'ENTRY',timeoutMs:3000},
    {action:'http:request',method:'POST',url:origin+'/verify',body:'{{ENTRY}}'},
    {action:'assert:response',assert:'status',expected:200}
  ];
  const file=join(cwd,'flow.json');
  writeFileSync(file,JSON.stringify({version:'1.0.0',flow:{name:'OTP fixture',graph:{nodes:actions.map((n,i)=>({id:String(i+1),type:'action',...n})),edges:actions.slice(1).map((_,i)=>({source:String(i+1),target:String(i+2)}))}}}));
  expect((await cli(['flow:import',file])).code).toBe(0);
});
afterAll(async()=>{if(server.listening){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}});
function scan(d:string):string[] {return readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?scan(join(d,e.name)):[join(d,e.name)]);}
it('uses retrieved OTP without leaking it or the inbox bearer into CLI and persisted evidence',async()=>{
  const r=await cli(['run','OTP fixture','--profile','qa','--ci','--no-ai','--output','json','--reporter','junit']);
  expect(r.code).toBe(0);
  expect(JSON.parse(r.stdout).passed).toBe(true);
  expect(seen===code).toBe(true);
  expect(requests).toBe(1);
  const evidence=r.stdout+r.stderr+scan(gr).filter(f=>/\.(json|xml|html|log|db(?:-wal|-shm)?)$/.test(f)).map(f=>readFileSync(f).toString()).join('');
  expect(evidence.includes(code)).toBe(false);
  expect(evidence.includes(token)).toBe(false);
});
