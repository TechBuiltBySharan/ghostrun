import { it, expect } from 'vitest';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
// Shared scenarios run against the built CLI here and the installed tarball in CI.
// @ts-expect-error JavaScript release-gate module has no declaration file.
import {qa23Suites} from '../../scripts/qa23-suites.mjs';

it('runs teardown, mixed-profile suite and portable file roundtrip scenarios',async()=>{
  const project=mkdtempSync(join(tmpdir(),'ghostrun-suites23-'));
  const gr=join(project,'.ghostrun'),home=join(project,'home');
  mkdirSync(join(gr,'profiles'),{recursive:true});mkdirSync(home,{recursive:true});
  const cli=resolve('ghostrun.js');
  const env={...process.env,HOME:home,USERPROFILE:home,NO_COLOR:'1',CI:'true'};
  const run=(args:string[])=>new Promise<{code:number,stdout:string,stderr:string}>((ok,reject)=>{
    execFile(process.execPath,[cli,...args],{cwd:project,env,timeout:30000},(err,stdout,stderr)=>{
      if(err&&typeof err.code!=='number') reject(err);
      else ok({code:typeof err?.code==='number'?err.code:0,stdout,stderr});
    });
  });
  const ensureCode=(r:Awaited<ReturnType<typeof run>>,code:number)=>{expect(r.code,r.stdout+r.stderr).toBe(code);return r;};
  let flowCounter=0;
  const completed:string[]=[];
  await qa23Suites({
    project,gr,assert,run,ensureCode,
    check:async(id:string,_name:string,f:()=>Promise<void>)=>{await f();completed.push(id);},
    config:()=>writeFileSync(join(gr,'config.json'),JSON.stringify({version:'1.0',interactionMode:'auto',policies:{allowAiInCi:'off'}})),
    profile:(name:string,values:object)=>writeFileSync(join(gr,'profiles',name+'.json'),JSON.stringify({name,auth:{strategy:'none'},...values})),
    flow:async(name:string,nodes:object[])=>{
      const file=join(project,'flow-'+(++flowCounter)+'.json');
      writeFileSync(file,JSON.stringify({version:'1.0.0',flow:{name,graph:{nodes:nodes.map((node,i)=>({id:String(i+1),type:'action',...node})),edges:nodes.slice(1).map((_,i)=>({source:String(i+1),target:String(i+2)}))}}}));
      ensureCode(await run(['flow:import',file]),0);
    },
    verdict:async(name:string,pass:boolean,opts:{stepCount:number,failAt?:number})=>{
      const result=JSON.parse(ensureCode(await run(['run',name,'--ci','--no-ai','--no-screenshots','--output','json','--reporter','junit']),pass?0:1).stdout);
      assert.equal(result.passed,pass);assert.equal(result.steps.length,opts.stepCount);
      if(opts.failAt!==undefined)assert.equal(result.steps[opts.failAt].status,'failed');
      assert.match(readFileSync(result.junitPath,'utf8'),pass?/failures="0"/:/failures="1"/);
      return {json:result};
    },
    listen:(s:any)=>new Promise<number>((ok,reject)=>s.once('error',reject).listen(0,'127.0.0.1',()=>ok(s.address().port))),
    close:(s:any)=>new Promise<void>(ok=>s.close(()=>ok())),
  });
  expect(completed).toEqual(['G23-10','G23-11','G23-13','G23-14']);
},120000);
