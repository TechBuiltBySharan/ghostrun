/** Installed CLI regression tests for profile auth and isolated suite login reuse. */
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

export async function qa23Auth({check,assert,config,profile,flow,run,verdict,listen,close,ensureCode,secrets,noSecrets,gr,defaultFlags,walk}) {
  const syntheticPhone = 'QA_SYNTHETIC_PHONE_A23';
  const syntheticOtp = '573921';
  const sessionSecret = 'QA_SYNTHETIC_SESSION_A23';
  const localSecret = 'QA_SYNTHETIC_LOCAL_A23';
  secrets.push(syntheticPhone, syntheticOtp, sessionSecret, localSecret);
  let verified = 0;
  const server = createServer((q,s) => {
    const route = new URL(q.url,'http://127.0.0.1').pathname;
    const loggedIn = (q.headers.cookie || '').split(';').some(c=>c.trim() === 'qa_sid='+sessionSecret);
    if (route === '/auth-script') {
      s.setHeader('Content-Type','application/javascript');
      return s.end(`
        document.querySelector('#verify').onclick=async()=>{
          const resp=await fetch('/verify',{method:'POST',body:JSON.stringify({phone:document.querySelector('#username').value,otp:document.querySelector('#otp').value})});
          if(resp.ok){localStorage.setItem('qaSession','${localSecret}');location.href='/ready'}
        }
      `);
    }
    if (route === '/verify') {
      let body='';q.on('data',v=>body+=v);
      return q.on('end',()=>{
        let input;try{input=JSON.parse(body)}catch{input={}}
        if (input.phone!==syntheticPhone || input.otp!==syntheticOtp) {s.statusCode=401;return s.end('invalid');}
        verified++;
        // Make the race deterministic: click returns before cookie/redirect.
        setTimeout(()=>{s.setHeader('Set-Cookie','qa_sid='+sessionSecret+'; Path=/; HttpOnly; SameSite=Lax');s.end('ok')},300);
      });
    }
    if ((route==='/ready' || route==='/protected') && !loggedIn) {
      s.statusCode=302;s.setHeader('Location','/signin?unauthenticated=1');return s.end();
    }
    s.setHeader('Content-Type','text/html');
    if (route==='/ready') return s.end('<!doctype html><p id="ready">authenticated</p>');
    if (route==='/protected') return s.end(`<!doctype html><div id="result"></div>
      <script>const clean=!sessionStorage.getItem('seen')&&!localStorage.getItem('seen')&&localStorage.getItem('qaSession')=== '${localSecret}';
      sessionStorage.setItem('seen','1');localStorage.setItem('seen','1');document.querySelector('#result').textContent=clean?'isolated authenticated context':'invalid context';</script>`);
    // An already-authenticated visit does not expose the sign-in form.
    if(loggedIn)return s.end('<!doctype html><div id="blank"></div>');
    s.end('<!doctype html><input id="username"><input id="otp"><button id="verify">Verify</button><script src="/auth-script"></script>');
  });
  try {
    const origin='http://127.0.0.1:'+await listen(server);
    const nav=url=>({action:'navigate',url:origin+url});
    const fill=(selector,value)=>({action:'fill',selector,value});
    const entry=[nav('/signin'),fill('#username','{{testPhone}}'),fill('#otp','{{testOtp}}'),{action:'click',selector:'#verify'}];
    const auth={strategy:'otp-bypass',loginFlow:'qa23-login',usernameSecret:'QA23_USERNAME',otpSecret:'QA23_OTP'};
    const runFlags=profileName=>['--profile',profileName,'--no-screenshots'];
    const authEnv={QA23_OTP:syntheticOtp,QA23_USERNAME:syntheticPhone};
    config(false);
    profile('qa23-none',{baseUrl:origin,auth:{strategy:'none'}});
    profile('qa23-otp',{baseUrl:origin,auth});
    await flow('qa23-login',[...entry,{action:'wait:url',value:'/ready'},{action:'assert:element',selector:'#ready'}]);
    await check('G23-01','Direct OTP-profile login renders form just as auth-none (no pre-login)',async()=>{
      const before=verified;
      const none=await verdict('qa23-login',true,{extra:runFlags('qa23-none'),moreEnv:{testPhone:syntheticPhone,testEmail:syntheticPhone,testOtp:syntheticOtp}});
      const otp=await verdict('qa23-login',true,{extra:runFlags('qa23-otp'),moreEnv:authEnv});
      assert.deepEqual(none.json.steps.map(s=>[s.name,s.status]),otp.json.steps.map(s=>[s.name,s.status]));
      assert.equal(verified-before,2,'each direct login must execute exactly once');
    });
    await check('G23-17','Suite login once then three independent contexts',async()=>{
      const before=verified;
      for(let i=0;i<3;i++) await flow('qa23-isolated-'+i,[nav('/protected'),{action:'assert:text',value:'isolated authenticated context'}]);
      ensureCode(await run(['suite:create','qa23-session-suite']),0);
      for(let i=0;i<3;i++) ensureCode(await run(['suite:add','qa23-session-suite','qa23-isolated-'+i]),0);
      const result=ensureCode(await run(['suite:run','qa23-session-suite',...defaultFlags,'--login-once','--profile','qa23-otp','--output','json','--reporter','junit','--no-screenshots'],authEnv),0);
      const json=JSON.parse(result.stdout);
      assert.equal(json.success,true);assert.equal(json.passed,3);assert.equal(verified-before,1);
      noSecrets(result.stdout+result.stderr+fs.readFileSync(json.junitPath,'utf8'),[syntheticOtp,sessionSecret,localSecret]);
      // Never emit OTP/session values into DB, WAL, reports or logs.
      for(const f of [...walk(path.join(gr,'runs')),...walk(path.join(gr,'data'))].filter(f=>/\.(?:json|jsonl|txt|log|html|xml|db|sqlite)(?:-wal)?$/.test(f))) {
        noSecrets(fs.readFileSync(f,'utf8'),[syntheticOtp,sessionSecret,localSecret]);
      }
      // No bootstrap storage-state file may persist cookies or tokens.
      for(const f of walk(path.join(gr,'data','sessions'))) noSecrets(fs.readFileSync(f,'utf8'),[sessionSecret,localSecret]);
    });
    await check('G23-18','Post-OTP authenticated readiness survives immediate navigation, 10/10',async()=>{
      profile('qa23-ready',{baseUrl:origin,auth:{...auth,loginFlow:'qa23-race',readyUrl:origin+'/ready',readyAfterSelector:'#verify',readyTimeoutMs:5000}});
      await flow('qa23-race',[...entry,nav('/protected'),{action:'assert:text',value:'isolated authenticated context'}]);
      const before=verified;
      for(let i=0;i<10;i++) await verdict('qa23-race',true,{extra:runFlags('qa23-ready'),moreEnv:authEnv});
      assert.equal(verified-before,10);
    });
  }finally{if(server.listening)await close(server);}
}
