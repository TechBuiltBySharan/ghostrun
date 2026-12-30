import type Database from 'better-sqlite3';

export function listSqliteSuites(db: Database.Database | null) {
  if (!db || !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'suites'").get()) return { total:0, suites:[] };
  const rows=db.prepare('SELECT id, name, description, created_at FROM suites ORDER BY created_at DESC').all() as Array<{id:string;name:string;description:string|null;created_at:string}>;
  const getFlows=db.prepare('SELECT sf.flow_id, f.name AS flow_name, sf.order_index FROM suite_flows sf JOIN flows f ON sf.flow_id = f.id WHERE sf.suite_id = ? ORDER BY sf.order_index');
  const suites=rows.map(row=>{
    const flows=(getFlows.all(row.id) as Array<{flow_id:string;flow_name:string;order_index:number}>).map(f=>({flowId:f.flow_id,flowName:f.flow_name,orderIndex:f.order_index}));
    return {id:row.id,name:row.name,description:row.description,createdAt:new Date(row.created_at),flowCount:flows.length,flows};
  });
  return {total:suites.length,suites};
}

export function resolveSuiteToolArgs(value: unknown): {suiteName:string;profile?:string} {
  const {suiteName,suite,profile}=(value??{}) as {suiteName?:unknown;suite?:unknown;profile?:unknown};
  const validName=(v:unknown):v is string=>typeof v==='string' && Boolean(v.trim()) && !v.trimStart().startsWith('-');
  if ((suiteName!==undefined&&!validName(suiteName))||(suite!==undefined&&!validName(suite))) throw new Error('suiteName or suite must be a non-empty suite name or ID, not a CLI flag');
  if (suiteName!==undefined&&suite!==undefined&&suiteName!==suite) throw new Error('suiteName and suite disagree; provide one suite name or matching aliases');
  const selected=suiteName??suite;
  if (!validName(selected)) throw new Error('Provide suiteName or suite as a non-empty string');
  if (profile!==undefined&&!validName(profile)) throw new Error('profile must be a non-empty profile name, not a CLI flag');
  return {suiteName:selected,...(typeof profile==='string'?{profile}:{})};
}
