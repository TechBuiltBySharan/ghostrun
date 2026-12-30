import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const [binary, project] = process.argv.slice(2);
assert.ok(binary && project);
const client = new Client({ name: 'ghostrun-blood-fixture', version: '0.0.1' });
const transport = new StdioClientTransport({ command: binary, args: ['mcp:serve', project], stderr: 'pipe' });
try {
  await client.connect(transport);
  const {tools} = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), ['ghostrun_get_run', 'ghostrun_list_suites', 'ghostrun_run_suite']);
  const good = await client.callTool({name:'ghostrun_run_suite',arguments:{name:'good'}});
  assert.equal(good.isError,false);
  assert.equal(good.structuredContent.success,true);
  const bad = await client.callTool({name:'ghostrun_run_suite',arguments:{name:'bad'}});
  assert.equal(bad.isError,true);
  assert.equal(bad.structuredContent.success,false);
  const empty = await client.callTool({name:'ghostrun_run_suite',arguments:{name:'empty'}});
  assert.equal(empty.isError,true);
  assert.equal(empty.structuredContent.total,0);
  const saved = await client.callTool({name:'ghostrun_get_run',arguments:{runId:good.structuredContent.runId}});
  assert.deepEqual(saved.structuredContent,good.structuredContent);
  console.log('PASS official MCP SDK connected and ran actual pass, fail and empty suites');
} finally { await client.close(); }
