/** Alpha.23 installed CLI assertion timing, screenshot masks, and dry-run. */
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

export async function qa23Ui({check,assert,config,flow,run,verdict,listen,close,ensureCode,noSecrets,project,gr,req,cmd,walk}) {
  const secret='593827461905'; // synthetic device PIN
  let mutationCount=0, requests=0;
  const server=createServer((q,s)=>{
    requests++;
    const route=new URL(q.url,'http://localhost').pathname;
    if(route==='/submit') { mutationCount++; s.end('changed'); return; }
    if(route==='/fixture.css') {
      s.setHeader('Content-Type','text/css');
      s.end('#public{position:absolute;left:20px;top:100px;width:200px;height:40px;background:#16a34a} #device-pin{position:absolute;left:20px;top:160px;width:200px;height:40px;background:#dc2626}');
      return;
    }
    if(route==='/fixture.js') {
      s.setHeader('Content-Type','text/javascript');
      s.end("document.querySelector('#scan').onclick=()=>{const t=document.querySelector('#toast');t.hidden=false;setTimeout(()=>{t.hidden=true},800)};document.querySelector('#submit').onclick=()=>fetch('/submit',{method:'POST'})");
      return;
    }
    s.setHeader('Content-Type','text/html');
    s.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'");
    s.end('<!doctype html><title>UI fixture</title><link rel="stylesheet" href="/fixture.css"><button id="scan">Scan</button><button id="submit">Save changes</button><p id="toast" hidden>Scan accepted</p><div id="public">Public content</div><div id="device-pin">'+(route==='/mask'?secret:'Not a secret')+'</div><script src="/fixture.js"></script>');
  });
  const origin='http://127.0.0.1:'+await listen(server);
  const nav={action:'navigate',url:origin};
  try {
    config(false);
    await check('G23-12','Missing visible assertion honors a single three-second deadline',async()=>{
      await flow('qa23-missing-visible',[nav,{action:'assert:visible',selector:'#no-such-element',timeoutMs:3000}]);
      const r=await verdict('qa23-missing-visible',false,{failAt:1,stepCount:2,off:true});
      const duration=r.json.steps[1].duration;
      assert(duration>=2800&&duration<5000,'Expected about 3000 ms, observed '+duration);
      assert.match(r.json.steps[1].errorMessage,/3000ms/);
    });
    await check('G23-15','Configured screenshot selector mask preserves other pixels',async()=>{
      config(false,{screenshotMaskSelectors:['#device-pin']});
      await flow('qa23-masked-pin',[{action:'navigate',url:origin+'/mask'},{action:'assert:visible',selector:'#public',timeoutMs:3000}]);
      const r=await verdict('qa23-masked-pin',true,{stepCount:2,extra:['--video','--trace']});
      const shot=r.json.steps[1].screenshotPath;
      assert(shot,'Missing screenshot');
      const image=req('pngjs').PNG.sync.read(fs.readFileSync(path.resolve(project,shot)));
      const pixel=(x,y)=>[...image.data.subarray((y*image.width+x)*4,(y*image.width+x)*4+4)];
      for(const y of [164,180,196])for(const x of [25,80,150,215])assert.deepEqual(pixel(x,y),[31,41,55,255]);
      for(const x of [25,180,215])assert.deepEqual(pixel(x,130),[22,163,74,255]);
      assert.deepEqual(pixel(230,180),[255,255,255,255],'Mask extends past configured selector');
      const o=ensureCode(await cmd('tesseract',[path.resolve(project,shot),'stdout']),0);
      noSecrets(o.stdout+r.out.stdout+r.out.stderr+r.xml+r.html,[secret]);
      assert.match(o.stdout,/Public content/i,'Public text is missing from screenshot');
      for(const f of walk(gr).filter(f=>/\.(json|jsonl|txt|log|html|xml|db|db-wal)$/.test(f))) {
        assert(!fs.readFileSync(f).includes(Buffer.from(secret)),'Synthetic PIN persisted in non-screenshot evidence');
      }
      assert(!fs.readdirSync(r.dir).some(name=>/\.webm$|trace\.zip$/.test(name)),'Unsafe video/trace persisted');
      // A selector that cannot be parsed must omit the screenshot entirely.
      config(false,{screenshotMaskSelectors:['css=[']});
      const invalid=await verdict('qa23-masked-pin',true,{stepCount:2});
      assert(invalid.json.steps.every(step=>!step.screenshotPath),'Invalid mask selector leaked screenshot');
      config(false);
    });
    await check('G23-16','Dry-run plans without target I/O and skips save click',async()=>{
      config(false);
      await flow('qa23-dry-run',[nav,{action:'click',selector:'#submit'},{action:'assert:visible',selector:'#public'}]);
      const before=requests;
      const r=ensureCode(await run(['run','qa23-dry-run','--dry-run','--no-ai','--output','json']),0);
      const json=JSON.parse(r.stdout);
      assert.equal(json.dryRun,true);assert.equal(json.passed,null);assert.equal(json.runId,null);
      assert.deepEqual(json.skippedSteps.map(item=>[item.stepNumber,item.action]),[[1,'navigate'],[2,'click'],[3,'assert:visible']]);
      assert.match(json.skippedSteps[1].reason,/submit\/save/);
      assert.equal(requests,before,'Dry-run contacted target');assert.equal(mutationCount,0,'Dry-run changed target');
      ensureCode(await run(['run','qa23-dry-run','--dry-run','--ci']),2);
    });
    await check('G23-20','800ms transient scan confirmation is seen ten of ten times',async()=>{
      config(false);
      await flow('qa23-transient-visible',[nav,{action:'click',selector:'#scan'},{action:'assert:visible',selector:'#toast',timeoutMs:3000}]);
      for(let i=0;i<10;i++)await verdict('qa23-transient-visible',true,{stepCount:3,off:i%2===0});
    });
  } finally { config(false); await close(server); }
}
