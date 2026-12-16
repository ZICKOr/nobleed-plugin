import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-facts-'));
process.env.NOBLEED_HOME = TMP;

const facts = await import('../src/core/facts.js');

test('normCmdCmd collapses arguments to the action identity', () => {
  // Bare command + one bare subcommand kept; flags/paths are arguments, dropped.
  assert.strictEqual(facts.normCmdCmd('pytest tests/foo.py'), 'pytest');
  assert.strictEqual(facts.normCmdCmd('tsc -p tsconfig.build.json'), 'tsc');
  // Module runners: -m <module> is the action.
  assert.strictEqual(facts.normCmdCmd('python -m pytest tests/bar.py'), 'python -m pytest');
  // Package managers: the script name is the action.
  assert.strictEqual(facts.normCmdCmd('npm run build -- --watch'), 'npm build');
  assert.strictEqual(facts.normCmdCmd('npx tsc --noEmit'), 'npx tsc');
});

test('repo facts learning heuristic (failed -> fixed, x3 confirmations)', () => {
  const root = fs.mkdtempSync(path.join(TMP, 'proj-'));

  // Each confirmation is a failure immediately followed by the fix. The
  // flagship pair (pytest vs `python -m pytest`) is NOT a string sibling, so
  // adjacency is what links them. Three pairs promote the fact.
  for (let i = 0; i < facts.FACT_CONFIRMATIONS; i++) {
    facts.recordRun(root, 'pytest', 1, 'Command not found: pytest');
    facts.recordRun(root, 'python -m pytest', 0, 'tests passed');
  }

  const list = facts.listFacts(root);
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].failedCmd, 'pytest');
  assert.strictEqual(list[0].useCmd, 'python -m pytest');
  assert.strictEqual(list[0].confirmations, facts.FACT_CONFIRMATIONS);

  // The injected block carries both sides.
  const block = facts.projectFactBlock(root);
  assert.ok(block);
  assert.ok(block.includes('[nobleed:repo-facts]'));
  assert.ok(block.includes('FAILED: pytest'));
  assert.ok(block.includes('use: python -m pytest'));
});

test('repo facts: build a confirmed fact via alternating pairs', () => {
  const root = fs.mkdtempSync(path.join(TMP, 'proj-park-'));
  for (let i = 0; i < facts.FACT_CONFIRMATIONS; i++) {
    facts.recordRun(root, 'oldcmd', 1, 'boom');
    facts.recordRun(root, 'newcmd', 0, 'ok');
  }
  assert.strictEqual(facts.listFacts(root).length, 1);
});
