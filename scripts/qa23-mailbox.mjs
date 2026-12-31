import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

export async function qa23Mailbox({check,assert,config,profile,flow,run,verdict,listen,close,ensureCode,secrets,noSecrets,gr,walk}) {
  await check('G23-19','Mailbox OTP consumed by flow; no code in evidence',async()=>{
    const code='123456', token='fixture-inbox-token-a23';
    let seen='', requests=0;
    secrets.push(code, token);
    const server=createServer((q,s)=>{
      if(q.url==='/inbox') {
        if(q.headers.authorization!=='Bearer '+token){s.statusCode=401;return s.end();}
        requests++;
        s.setHeader('Content-Type','application/json');
        return s.end(JSON.stringify({messages:[{to:'fixture@example.test',subject:'Sign-up',text:'Your code is '+code,receivedAt:Date.now()}]}));
      }
      if(q.url==='/verify'){q.on('data',v=>seen+=v);return q.on('end',()=>{s.statusCode=seen===code?200:400;s.end('ok');});}
      s.statusCode=404;s.end();
    });
    try {
      const origin='http://127.0.0.1:'+await listen(server);
      config(false);
      profile('qa23-mailbox',{services:{mailbox:{provider:'test-inbox',apiUrl:origin+'/inbox',tokenSecret:'QA_INBOX_TOKEN'}}});
      await flow('qa23-mailbox',[
        {action:'mailbox:otp',to:'fixture@example.test',subject:'Sign-up',pattern:'Your code is (\\d{6})',variable:'CODE',timeoutMs:3000},
        {action:'http:request',method:'POST',url:origin+'/verify',body:'{{CODE}}'},
        {action:'assert:response',assert:'status',expected:200}
      ]);
      await verdict('qa23-mailbox',true,{extra:['--profile','qa23-mailbox'],moreEnv:{QA_INBOX_TOKEN:token},stepCount:3});
      assert.equal(requests,1);assert.equal(Number(seen===code),1,'Code did not reach verify fixture');
      for(const f of walk(path.join(gr,'data')).filter(f=>/\.db(?:-wal|-shm)?$/.test(f))) noSecrets(fs.readFileSync(f,'utf8'),[code,token]);
    } finally {
      await close(server);
      // Retain redaction values so the gate can redact even a failing check.
    }
  });
}
