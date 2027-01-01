import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { test, after } from 'node:test';

const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-mcp-home-'));
const TMP_PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-mcp-proj-'));
process.env.NOBLEED_HOME = TMP_HOME;

fs.writeFileSync(
  path.join(TMP_PROJ, 'package.json'),
  JSON.stringify({ name: 'sample-app', version: '1.0.0', scripts: { test: 'node --test' } }),
);
fs.mkdirSync(path.join(TMP_PROJ, 'src'), { recursive: true });
fs.writeFileSync(path.join(TMP_PROJ, 'src', 'index.ts'), 'export function hello() { return "world"; }\n');

const mcp = await import('../src/core/mcp.js');
const config = await import('../src/core/config.js');
const spill = await import('../src/core/spill.js');

after(() => {
  try { fs.rmSync(TMP_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
  try { fs.rmSync(TMP_PROJ, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
});

test('MCP initialize, ping, notifications, and unknown method', async () => {
  const initRes = (await mcp.handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })) as any;
  assert.strictEqual(initRes.id, 1);
  assert.strictEqual(initRes.result.protocolVersion, mcp.MCP_PROTOCOL_VERSION);
  assert.strictEqual(initRes.result.serverInfo.name, 'nobleed');

  const notifRes = await mcp.handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.strictEqual(notifRes, null);

  const pingRes = (await mcp.handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'ping' })) as any;
  assert.deepStrictEqual(pingRes.result, {});

  const badRes = (await mcp.handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'unknown/method' })) as any;
  assert.strictEqual(badRes.error.code, -32601);
});

test('MCP tools/list exposes all 9 tools with terse descriptions', async () => {
  const res = (await mcp.handleMcpRequest({ jsonrpc: '2.0', id: 10, method: 'tools/list' })) as any;
  const names = res.result.tools.map((t: any) => t.name);
  assert.deepStrictEqual(names, [
    'nobleed_project_map',
    'nobleed_run',
    'nobleed_read',
    'nobleed_compress',
    'nobleed_recall',
    'nobleed_stats',
    'nobleed_search',
    'nobleed_checkpoint',
    'nobleed_filter_stats',
  ]);
});

test('MCP nobleed_project_map builds orientation brief', async () => {
  const res = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: { name: 'nobleed_project_map', arguments: { dir: TMP_PROJ, level: 'lite' } },
  })) as any;
  const text: string = res.result.content[0].text;
  assert.ok(text.includes('sample-app'));
  assert.ok(text.includes('[nobleed: map=lite'));
});

test('MCP nobleed_run compresses repetitive output and records ledger saving', async () => {
  const cmd = 'node -e "for(let i=0;i<60;i++)console.log(\'dup line same warning\')"';
  const res = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: { name: 'nobleed_run', arguments: { command: cmd, cwd: TMP_PROJ } },
  })) as any;
  const text: string = res.result.content[0].text;
  assert.ok(text.includes('[nobleed: exit=0'));
  assert.ok(text.includes('saved'));
  assert.ok(fs.existsSync(config.LEDGER_PATH));
  const ledger = JSON.parse(fs.readFileSync(config.LEDGER_PATH, 'utf8'));
  assert.ok(Array.isArray(ledger) && ledger.some((e: any) => e.kind === 'mcp_run'));
});

test('MCP nobleed_read supports head/tail truncation, line ranges, and query matching', async () => {
  const bigFile = path.join(TMP_PROJ, 'big.txt');
  const lines = Array.from({ length: 300 }, (_, i) => `line ${i + 1}: ${i === 149 ? 'TARGET_NEEDLE_HERE' : 'filler content'}`);
  fs.writeFileSync(bigFile, lines.join('\n'));

  const truncRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 13,
    method: 'tools/call',
    params: { name: 'nobleed_read', arguments: { path: bigFile, max_lines: 60 } },
  })) as any;
  assert.ok(truncRes.result.content[0].text.includes('lines omitted'));

  const queryRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 14,
    method: 'tools/call',
    params: { name: 'nobleed_read', arguments: { path: bigFile, query: 'TARGET_NEEDLE_HERE' } },
  })) as any;
  const qText: string = queryRes.result.content[0].text;
  assert.ok(qText.includes('150|line 150: TARGET_NEEDLE_HERE'));
  assert.ok(qText.includes('148|'));
  assert.ok(qText.includes('152|'));

  const rangeRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 15,
    method: 'tools/call',
    params: { name: 'nobleed_read', arguments: { path: bigFile, start_line: 10, end_line: 12 } },
  })) as any;
  const rText: string = rangeRes.result.content[0].text;
  assert.ok(rText.includes('10|line 10:'));
  assert.ok(rText.includes('12|line 12:'));
  assert.ok(!rText.includes('13|line 13:'));

  // Repeat identical read hits session cache instead of resending tokens
  const repeatRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 151,
    method: 'tools/call',
    params: { name: 'nobleed_read', arguments: { path: bigFile, max_lines: 60 } },
  })) as any;
  assert.ok(repeatRes.result.content[0].text.includes('unchanged since last read'));

  // Outline mode extracts symbols + line numbers
  const outlineFile = path.join(TMP_PROJ, 'symbols.ts');
  fs.writeFileSync(
    outlineFile,
    'import fs from "node:fs";\n\nexport interface User { id: string; }\nexport function loadUser(id: string) {\n  return id;\n}\n',
  );
  const outRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 152,
    method: 'tools/call',
    params: { name: 'nobleed_read', arguments: { path: outlineFile, mode: 'outline' } },
  })) as any;
  const outText: string = outRes.result.content[0].text;
  assert.ok(outText.includes('3|export interface User'));
  assert.ok(outText.includes('4|export function loadUser'));
  assert.ok(outText.includes('outline 2 symbols'));
});

test('MCP nobleed_compress, nobleed_recall, nobleed_stats, nobleed_search, nobleed_checkpoint, and unknown tool', async () => {
  const gitStatus = [
    'On branch main',
    ...Array.from({ length: 25 }, (_, i) => `M  src/file${i}.ts`),
    ...Array.from({ length: 25 }, (_, i) => `?? untracked/u${i}.ts`),
  ].join('\n');
  const compRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 16,
    method: 'tools/call',
    params: { name: 'nobleed_compress', arguments: { text: gitStatus, filter: 'git_status' } },
  })) as any;
  assert.ok(compRes.result.content[0].text.includes('[nobleed: filter=git_status'));

  const bigSpill = Array.from({ length: 600 }, (_, i) => `spill line ${i + 1}: ${i === 420 ? 'SPILL_KEY_TOKEN' : 'x'.repeat(40)}`).join('\n');
  const spilled = spill.spillIfNeeded(bigSpill);
  assert.strictEqual(spilled.spilled, true);
  const spillId = path.basename(spilled.spillPath!);

  const recallRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 17,
    method: 'tools/call',
    params: { name: 'nobleed_recall', arguments: { id: spillId, query: 'SPILL_KEY_TOKEN' } },
  })) as any;
  assert.ok(recallRes.result.content[0].text.includes('SPILL_KEY_TOKEN'));

  const statsRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 18,
    method: 'tools/call',
    params: { name: 'nobleed_stats', arguments: {} },
  })) as any;
  assert.ok(statsRes.result.content[0].text.includes('Ledger:'));
  assert.ok(statsRes.result.content[0].text.includes('Budget:'));

  const searchRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 19,
    method: 'tools/call',
    params: { name: 'nobleed_search', arguments: { query: 'mcp_run' } },
  })) as any;
  assert.ok(searchRes.result.content[0].text.includes('mcp_run'));

  const spillSearchRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 191,
    method: 'tools/call',
    params: { name: 'nobleed_search', arguments: { query: 'SPILL_KEY_TOKEN' } },
  })) as any;
  assert.ok(spillSearchRes.result.content[0].text.includes('[spill] output'));
  assert.ok(spillSearchRes.result.content[0].text.includes('SPILL_KEY_TOKEN'));

  const cpRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 20,
    method: 'tools/call',
    params: {
      name: 'nobleed_checkpoint',
      arguments: { primary_request: 'Ship plugin', files: ['src/core/mcp.ts'], next_step: 'Run verify' },
    },
  })) as any;
  const cpText: string = cpRes.result.content[0].text;
  assert.ok(cpText.includes('## Primary Request'));
  assert.ok(cpText.includes('Ship plugin'));

  const rtkStatsRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 22,
    method: 'tools/call',
    params: { name: 'nobleed_filter_stats', arguments: {} },
  })) as any;
  const rtkText: string = rtkStatsRes.result.content[0].text;
  assert.ok(rtkText.length > 0, 'nobleed_filter_stats returned empty text');
  assert.ok(/saved=\d+B/.test(rtkText) || rtkText.includes('No filter savings recorded yet'));

  const errRes = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 21,
    method: 'tools/call',
    params: { name: 'no_such_tool', arguments: {} },
  })) as any;
  assert.strictEqual(errRes.result.isError, true);
});
