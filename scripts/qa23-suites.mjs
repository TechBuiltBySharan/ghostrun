import {createServer} from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

export async function qa23Suites({check,assert,config,profile,flow,run,verdict,listen,close,ensureCode,project,gr}) {
  const calls=[];
  let claimed=false;
  const server=createServer((req,res)=>{
    calls.push(req.url);
    res.setHeader('Content-Type','application/json');
    if(req.url==='/claim') claimed=true;
    if(req.url==='/release') claimed=false;
    res.end(JSON.stringify({ok:true,target:req.url}));
  });
  const base='http://127.0.0.1:'+await listen(server);
  const request=(route,rest={})=>({action:'http:request',method:'GET',url:base+route,...rest});
  const status=expected=>({action:'assert:response',assert:'status',expected});
  const teardown=request('/release',{phase:'teardown'});
  const clean=()=>{assert.equal(claimed,false,'fixture claim leaked');};
  try{
    config(false);
    await check('G23-10','Teardown after failing main step, verdict remains failed',async()=>{
      calls.length=0;
      await flow('g23-teardown-fail',[request('/claim'),status(418),request('/should-not-run'),teardown]);
      const result=await verdict('g23-teardown-fail',false,{off:true,failAt:1,stepCount:3});
      assert.deepEqual(calls,['/claim','/release']);clean();
      assert.equal(result.json.steps[2].status,'passed');
      assert.match(result.json.steps[2].name,/^Teardown:/);
    });
    await check('G23-11','Teardown on successful main flow; failed cleanup changes verdict and later cleanup continues',async()=>{
      calls.length=0;
      await flow('g23-teardown-pass',[request('/claim'),status(200),teardown]);
      await verdict('g23-teardown-pass',true,{off:true,stepCount:3});
      assert.deepEqual(calls,['/claim','/release']);clean();
      calls.length=0;
      await flow('g23-teardown-error',[request('/claim'),{...status(418),phase:'teardown'},teardown]);
      await verdict('g23-teardown-error',false,{off:true,failAt:1,stepCount:3});
      assert.deepEqual(calls,['/claim','/release']);clean();
    });
    await check('G23-13','Per-entry profiles override suite profile without cross-flow contamination',async()=>{
      calls.length=0;
      profile('g23-am',{baseUrl:base,variables:{TARGET:'/am'}});
      profile('g23-bs',{baseUrl:base,variables:{TARGET:'/bs'}});
      await flow('g23-profile-flow',[{action:'http:request',url:'{{BASE_URL}}{{TARGET}}',method:'GET'},status(200)]);
      ensureCode(await run(['suite:create','g23-mixed']),0);
      ensureCode(await run(['suite:add','g23-mixed','g23-profile-flow','--profile','g23-am']),0);
      ensureCode(await run(['suite:add','g23-mixed','g23-profile-flow','--profile','g23-bs']),0);
      const result=JSON.parse(ensureCode(await run(['suite:run','g23-mixed','--profile','g23-am','--ci','--no-ai','--output','json','--reporter','junit']),0).stdout);
      assert.equal(result.success,true);assert.equal(result.total,2);
      assert.deepEqual(result.results.map(r=>r.profile),['g23-am','g23-bs']);
      assert.deepEqual(calls,['/am','/bs']);
      calls.length=0;
      const parallel=JSON.parse(ensureCode(await run(['suite:run','g23-mixed','--parallel','--ci','--no-ai','--output','json']),0).stdout);
      assert.equal(parallel.success,true);assert.deepEqual(calls.sort(),['/am','/bs']);
    });
    await check('G23-14','Portable suite export/import preserves ordered membership and profiles',async()=>{
      const exported=path.join(project,'g23-suite.json');
      const copied=path.join(project,'g23-suite-copy.json');
      ensureCode(await run(['suite:export','g23-mixed',exported]),0);
      const original=JSON.parse(fs.readFileSync(exported,'utf8'));
      assert.deepEqual(original.entries,[{flow:'g23-profile-flow',profile:'g23-am'},{flow:'g23-profile-flow',profile:'g23-bs'}]);
      ensureCode(await run(['suite:import',exported,'--as-new','g23-copy']),0);
      ensureCode(await run(['suite:export','g23-copy',copied]),0);
      const roundtrip=JSON.parse(fs.readFileSync(copied,'utf8'));
      assert.deepEqual(roundtrip.entries,original.entries);
      calls.length=0;
      const result=JSON.parse(ensureCode(await run(['suite:run','g23-copy','--ci','--no-ai','--output','json']),0).stdout);
      assert.equal(result.success,true);assert.deepEqual(calls,['/am','/bs']);
      ensureCode(await run(['suite:import',exported]),2);
      ensureCode(await run(['suite:export','g23-mixed',exported]),1);
      assert.deepEqual(JSON.parse(fs.readFileSync(exported,'utf8')),original);
    });
  }finally{await close(server);}
}
