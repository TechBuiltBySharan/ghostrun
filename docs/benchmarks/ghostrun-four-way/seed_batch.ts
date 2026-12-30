// Seed only a fresh disposable benchmark project using the regular runner's own DatabaseManager.
// This is excluded from timings; every measured case executes via the actual suite:run CLI.
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { DatabaseManager } from '../../../packages/database/src/manager';

const project = resolve(process.argv[2] || '');
const planFile = resolve(process.argv[3] || '');
const plan = JSON.parse(readFileSync(planFile, 'utf8')) as {
  files: string[],
  suites: {name:string, files:string[]}[]
};
if (!existsSync(join(project,'.ghostrun','config.json'))) throw new Error('Expected fresh disposable project config');
const dbPath=join(project,'.ghostrun','data','ghostrun.db');
if (existsSync(dbPath)) throw new Error('Refusing existing benchmark database');
mkdirSync(join(project,'.ghostrun','data'),{recursive:true});
const manager=new DatabaseManager({dbPath,screenshotsPath:join(project,'.ghostrun','screenshots'),sessionsPath:join(project,'.ghostrun','sessions')});
try {
  const ids=new Map<string,string>();
  for(const file of plan.files){
    if (!/^case-\d{3}\.json$/.test(file)||ids.has(file)) throw new Error('Invalid fixture file');
    const {flow}=JSON.parse(readFileSync(join(project,file),'utf8'));
    const created=manager.createFlow({name:flow.name,graph:flow.graph,createdBy:'human'});
    ids.set(file,created.id);
  }
  for(const suite of plan.suites){
    const created=manager.createSuite({name:suite.name});
    for(const file of suite.files){
      const id=ids.get(file);if(!id)throw new Error('Unknown fixture member');
      manager.addFlowToSuite(created.id,id);
    }
    const actual=manager.getSuiteFlows(created.id);
    if(actual.length!==suite.files.length||actual.some((x,i)=>x.flowId!==ids.get(suite.files[i])))throw new Error('Suite order mismatch');
  }
  if(manager.listFlows().length!==plan.files.length)throw new Error('Flow count mismatch');
  console.log(JSON.stringify({flows:plan.files.length,suites:plan.suites.map(x=>({name:x.name,count:x.files.length}))}));
} finally {manager.close();}
