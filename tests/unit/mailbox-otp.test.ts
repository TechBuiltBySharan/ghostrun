import {describe,it,expect,afterEach} from 'vitest';
import {createServer, type Server} from 'node:http';
import {waitForMailboxOtp} from '../../mailbox-otp';
let s:Server|undefined;
const node={to:'test@example.test',subject:'Sign-up',pattern:'Your code is (\\d{6})',timeoutMs:1200};
const code='123456';
async function inbox(handler:Parameters<typeof createServer>[0]) {
  s=createServer(handler); await new Promise<void>(r=>s!.listen(0,'127.0.0.1',r));
  return {provider:'test-inbox' as const,apiUrl:'http://127.0.0.1:'+(s.address() as {port:number}).port+'/inbox'};
}
afterEach(async()=>{if(s){s.closeAllConnections(); await new Promise<void>(r=>s!.close(()=>r()));s=undefined;}});
describe('optional test inbox OTP adapter',()=>{
  it('selects newest matching message; tracks code independent of output variable name',async()=>{
    const cfg=await inbox((_q,r)=>r.end(JSON.stringify({messages:[
      {to:'other@example.test',subject:'Sign-up',text:'Your code is 654321',receivedAt:Date.now()},
      {to:node.to,subject:node.subject,text:'Your code is 555555',receivedAt:Date.now()-1000},
      {to:node.to,subject:node.subject,text:'Your code is '+code,receivedAt:Date.now()},
    ]})));
    const remembered:string[]=[];
    expect(await waitForMailboxOtp(cfg,node,v=>remembered.push(v))).toBe(code);
    expect(remembered).toEqual([code]);
  });
  it('requires explicit bounded loopback endpoint and refuses redirects',async()=>{
    let requested=0;const cfg=await inbox((_q,r)=>{requested++;r.writeHead(302,{location:'/again'});r.end();});
    for(const url of ['http://example.test/','http://localhost/','http://127.0.0.1/?token=secret','http://user:pass@127.0.0.1/']) {
      await expect(waitForMailboxOtp({...cfg,apiUrl:url},node,()=>{})).rejects.toThrow('explicit test-inbox');
    }
    await expect(waitForMailboxOtp(undefined,node,()=>{})).rejects.toThrow('explicit test-inbox');
    await expect(waitForMailboxOtp(cfg,node,()=>{})).rejects.toThrow('inbox request failed');
    expect(requested).toBe(1);
  });
  it('times out stale mail; neither code nor body in errors',async()=>{
    let requested=0;
    const cfg=await inbox((_q,r)=>{requested++;r.end(JSON.stringify({messages:[{to:node.to,subject:node.subject,text:'Your code is '+code,receivedAt:0}]}));});
    const remembered:string[]=[];
    await expect(waitForMailboxOtp(cfg,{...node,timeoutMs:1000},v=>remembered.push(v))).rejects.toThrow('timed out');
    expect(requested).toBeGreaterThan(0);
    expect(remembered).toEqual([]);
  });
  it('reports the deadline consistently when an inbox request stalls',async()=>{
    const cfg=await inbox((_q,_r)=>{ /* do not send a response */ });
    const remembered:string[]=[];
    await expect(waitForMailboxOtp(cfg,{...node,timeoutMs:250},v=>remembered.push(v))).rejects.toThrow('timed out waiting for a matching code');
    expect(remembered).toEqual([]);
  });
  it('requires env named secret without exposing it',async()=>{
    const token='secret-fixture-token';const cfg=await inbox((q,r)=>{r.statusCode=q.headers.authorization==='Bearer '+token?200:401;r.end(JSON.stringify({messages:[{to:node.to,subject:node.subject,text:'Your code is '+code,receivedAt:Date.now()}]}));});
    const remembered:string[]=[];
    await expect(waitForMailboxOtp({...cfg,tokenSecret:'INBOX_TOKEN'},node,v=>remembered.push(v),()=>undefined)).rejects.toThrow('token secret unavailable');
    expect(await waitForMailboxOtp({...cfg,tokenSecret:'INBOX_TOKEN'},node,v=>remembered.push(v),()=>token)).toBe(code);
    expect(remembered).toEqual([token,code]);
  });
});
