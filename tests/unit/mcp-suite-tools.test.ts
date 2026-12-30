import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { listSqliteSuites, resolveSuiteToolArgs } from '../../mcp-suite-tools';
describe('MCP suite database and argument helpers',()=>{
  it('accepts aliases and rejects empty, malformed, conflicting or flag-like arguments',()=>{
    expect(resolveSuiteToolArgs({suite:'one'})).toEqual({suiteName:'one'});
    expect(resolveSuiteToolArgs({suiteName:'one',suite:'one',profile:'qa'})).toEqual({suiteName:'one',profile:'qa'});
    for(const args of [{},{suite:''},{suite:42},{suite:'--ci'},{suite:'one',suiteName:'two'},{suite:'one',profile:'--ci'}]) expect(()=>resolveSuiteToolArgs(args)).toThrow(/suiteName|suite|profile/i);
  });
  it('reads suites and ordered flows without writing or migrating an earlier DB',()=>{
    expect(listSqliteSuites(null)).toEqual({total:0,suites:[]});
    const db=new Database(':memory:');
    try {
      expect(listSqliteSuites(db)).toEqual({total:0,suites:[]});
      db.exec("CREATE TABLE suites(id TEXT,name TEXT,description TEXT,created_at TEXT); CREATE TABLE flows(id TEXT,name TEXT); CREATE TABLE suite_flows(suite_id TEXT,flow_id TEXT,order_index INTEGER); INSERT INTO suites VALUES ('s','suite',NULL,'2026-12-30T00:00:00Z'); INSERT INTO flows VALUES ('a','A'),('b','B'); INSERT INTO suite_flows VALUES ('s','b',1),('s','a',0);");
      const result=listSqliteSuites(db);
      expect(result).toMatchObject({total:1,suites:[{id:'s',name:'suite',flowCount:2,flows:[{flowId:'a',flowName:'A',orderIndex:0},{flowId:'b',flowName:'B',orderIndex:1}]}]});
    } finally{db.close()}
  });
});
