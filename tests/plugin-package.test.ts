import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { test, after } from 'node:test';

const ROOT = path.resolve('.');
const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-pkg-home-'));
process.env.NOBLEED_HOME = TMP_HOME;

const tokens = await import('../src/core/tokens.js');
const { runCommand } = await import('../src/cli/commands.js');

after(() => {
  try { fs.rmSync(TMP_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
});

test('all repo plugin and extension manifests are valid JSON with expected fields', () => {
  const manifests = [
    'plugin.json',
    'mcp_config.json',
    'hooks.json',
    '.claude-plugin/plugin.json',
    '.claude-plugin/marketplace.json',
    '.mcp.json',
    'hooks/hooks.json',
    'gemini-extension.json',
  ];

  for (const rel of manifests) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `missing ${rel}`);
    const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
    assert.strictEqual(typeof parsed, 'object');
  }

  const agyPlugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
  assert.strictEqual(agyPlugin.name, 'nobleed');

  const agyHooks = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks.json'), 'utf8'));
  assert.strictEqual(agyHooks['nobleed-token-saver'].PreToolUse, undefined);
  assert.ok(Array.isArray(agyHooks['nobleed-token-saver'].PostToolUse));

  const ccPlugin = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/plugin.json'), 'utf8'));
  assert.strictEqual(ccPlugin.name, 'nobleed');

  const geminiExt = JSON.parse(fs.readFileSync(path.join(ROOT, 'gemini-extension.json'), 'utf8'));
  assert.strictEqual(geminiExt.contextFileName, 'rules/AGENTS.md');
});

test('SKILL.md, Cursor rule, and always-on AGENTS.md meet frontmatter and token-budget requirements', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'skills', 'nobleed', 'SKILL.md'), 'utf8');
  assert.ok(skill.startsWith('---'));
  assert.ok(skill.includes('name: nobleed'));
  assert.ok(skill.includes('description:'));
  assert.ok(fs.existsSync(path.join(ROOT, 'skills', 'nobleed', 'references', 'tools-and-cli.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'skills', 'nobleed', 'references', 'compression-and-proxy.md')));

  const mdc = fs.readFileSync(path.join(ROOT, '.cursor', 'rules', 'nobleed.mdc'), 'utf8');
  assert.ok(mdc.startsWith('---'));
  assert.ok(mdc.includes('alwaysApply: true'));

  const alwaysRule = fs.readFileSync(path.join(ROOT, 'rules', 'AGENTS.md'), 'utf8');
  const tok = tokens.count_tokens(alwaysRule);
  assert.ok(tok > 50 && tok < 500, `rules/AGENTS.md should be compact (<500 tok), got ${tok}`);
});

test('CLI exec preserves child exit code and agents command succeeds', async () => {
  const code = await runCommand(['exec', '--', 'node', '-e', 'console.log("hello"); process.exit(3)']);
  assert.strictEqual(code, 3);

  const agentsCode = await runCommand(['agents']);
  assert.strictEqual(agentsCode, 0);
});
