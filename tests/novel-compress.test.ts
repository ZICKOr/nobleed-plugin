import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { test, after } from 'node:test';

const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-novel-home-'));
const TMP_PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-novel-proj-'));
process.env.NOBLEED_HOME = TMP_HOME;

const novel = await import('../src/core/novel-compress.js');
const mcp = await import('../src/core/mcp.js');

after(() => {
  try { fs.rmSync(TMP_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
  try { fs.rmSync(TMP_PROJ, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
});

test('computeLineDelta produces compact unified hunk for small edits in a large file', () => {
  const prev = Array.from({ length: 120 }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n');
  const nextLines = prev.split('\n');
  nextLines[59] = 'export const v60 = 9999;';
  const next = nextLines.join('\n');

  const res = novel.computeLineDelta(prev, next, 2);
  assert.strictEqual(res.changed, true);
  assert.ok(res.diff.includes('-60|export const v60 = 60;'));
  assert.ok(res.diff.includes('+60|export const v60 = 9999;'));
  assert.ok(res.diff.length < next.length * 0.25);
});

test('foldJsonOutput collapses homogeneous JSON arrays and preserves anomaly outliers', () => {
  const items = Array.from({ length: 50 }, (_, i) => ({
    id: i + 1,
    name: `user-${i + 1}`,
    status: i === 33 ? 'error' : 'ok',
    ...(i === 33 ? { error: 'token expired' } : {}),
  }));
  const raw = JSON.stringify({ total: 50, items }, null, 2);
  const folded = novel.foldJsonOutput(raw);
  assert.ok(folded !== null);
  assert.ok(folded!.length < raw.length * 0.4);
  assert.ok(folded!.includes('"_folded": "50 items"'));
  assert.ok(folded!.includes('"token expired"'));
  assert.ok(folded!.includes('"index": 33'));
});

test('foldBlobsAndCascades strips data URIs, long blobs, internal stack frames, and TS error cascades', () => {
  const dataUri = `img = "data:image/png;base64,${'A'.repeat(400)}"`;
  const svg = `<svg><path d="${'M10 10 L20 20 '.repeat(30)}" /></svg>`;
  const stack = [
    'Error: boom',
    '    at myFn (src/app.ts:10:5)',
    '    at Module._compile (node:internal/modules/cjs/loader:1234:14)',
    '    at Object.<anonymous> (node_modules/foo/index.js:42:9)',
    '    at processTicks (node:internal/process/task_queues:95:5)',
  ].join('\n');
  const tsCascade = Array.from(
    { length: 6 },
    (_, i) => `src/f${i}.ts(${i + 1},1): error TS2307: Cannot find module './missing' or its corresponding type declarations.`,
  ).join('\n');

  const input = [dataUri, svg, stack, tsCascade].join('\n');
  const res = novel.foldBlobsAndCascades(input);
  assert.ok(res.applied.includes('data-uri'));
  assert.ok(res.applied.includes('svg-path'));
  assert.ok(res.applied.includes('stack-frames'));
  assert.ok(res.applied.includes('ts-cascade'));
  assert.ok(res.text.includes('data:image/png;base64 omitted'));
  assert.ok(res.text.includes('svg path omitted'));
  assert.ok(res.text.includes('internal/vendor frames omitted'));
  assert.ok(res.text.includes('similar TS2307 errors across 6 file(s)'));
});

test('computeTestFailureDelta reports FIXED, STILL FAILING, and NEW across consecutive runs', () => {
  novel.resetNovelCaches();
  const run1 = [
    '✔ passing test (1ms)',
    '✖ auth handles expired token (12ms)',
    '  AssertionError: expected 401 got 200',
    '✖ billing computes tax (8ms)',
    '  AssertionError: expected 10 got 0',
    'x'.repeat(300),
  ].join('\n');

  assert.strictEqual(novel.computeTestFailureDelta('k1', 'npm test', run1, 1), null);

  const run2 = [
    '✔ passing test (1ms)',
    '✔ auth handles expired token (4ms)',
    '✖ billing computes tax (8ms)',
    '  AssertionError: expected 10 got 0',
    '✖ checkout validates coupon (5ms)',
    '  TypeError: coupon is null',
    'x'.repeat(300),
  ].join('\n');

  const delta = novel.computeTestFailureDelta('k1', 'npm test', run2, 1);
  assert.ok(delta !== null);
  assert.ok(delta!.includes('FIXED (1): auth handles expired token'));
  assert.ok(delta!.includes('STILL FAILING (1, unchanged): billing computes tax'));
  assert.ok(delta!.includes('NEW (1): checkout validates coupon'));
  assert.ok(delta!.includes('TypeError: coupon is null'));
});

test('MCP nobleed_read returns delta on modified file and full slice when force=true', async () => {
  mcp.resetMcpCaches();
  const fp = path.join(TMP_PROJ, 'delta-file.ts');
  const lines = Array.from({ length: 100 }, (_, i) => `export const item${i + 1} = ${i + 1};`);
  fs.writeFileSync(fp, lines.join('\n'));

  const first = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'nobleed_read', arguments: { path: fp } },
  })) as any;
  assert.ok(first.result.content[0].text.includes('all 100 lines'));

  // Edit 1 line and re-read -> should return delta
  lines[49] = 'export const item50 = 5050;';
  fs.writeFileSync(fp, lines.join('\n'));
  const second = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'nobleed_read', arguments: { path: fp } },
  })) as any;
  const secondText: string = second.result.content[0].text;
  assert.ok(secondText.includes('delta since last read'));
  assert.ok(secondText.includes('+50|export const item50 = 5050;'));

  // Re-read with force=true -> full content
  const forced = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'nobleed_read', arguments: { path: fp, force: true } },
  })) as any;
  assert.ok(forced.result.content[0].text.includes('all 100 lines'));
});

test('MCP nobleed_compress auto-applies JSON schema folding', async () => {
  const payload = JSON.stringify(
    Array.from({ length: 30 }, (_, i) => ({ id: i, role: 'worker', ok: i !== 12 })),
    null,
    2,
  );
  const res = (await mcp.handleMcpRequest({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'nobleed_compress', arguments: { text: payload } },
  })) as any;
  const txt: string = res.result.content[0].text;
  assert.ok(txt.includes('filter=json-schema'));
  assert.ok(txt.includes('"_folded": "30 items"'));
});
