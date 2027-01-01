import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { test, after } from 'node:test';
import type { AgentId } from '../src/core/installer.js';

const APP_ROOT = path.resolve('.');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-inst-'));
const TMP_NOBLEED = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-inst-nb-'));
process.env.NOBLEED_HOME = TMP_NOBLEED;

const installer = await import('../src/core/installer.js');

after(() => {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
  try { fs.rmSync(TMP_NOBLEED, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
});

function makeEnv(name: string) {
  const homeDir = path.join(TMP_ROOT, name, 'home');
  const projectDir = path.join(TMP_ROOT, name, 'proj');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
  return { homeDir, projectDir, appRoot: APP_ROOT };
}

test('dry-run makes zero filesystem modifications', () => {
  const env = makeEnv('dry');
  const res = installer.installForAgent('antigravity', { ...env, scope: 'global', dryRun: true });
  assert.ok(res.actions.some((a) => a.includes('[dry-run]')));
  assert.strictEqual(fs.existsSync(path.join(env.homeDir, '.gemini')), false);
});

test('install and uninstall across global and project agent targets preserve user data and stay idempotent', () => {
  const env = makeEnv('all');
  fs.writeFileSync(
    path.join(env.projectDir, '.mcp.json'),
    JSON.stringify({ mcpServers: { other: { command: 'node', args: ['other.js'] } } }),
  );

  // Seed pre-existing user files
  fs.mkdirSync(path.join(env.homeDir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(env.homeDir, '.claude', 'CLAUDE.md'), '# My Existing Claude Rules\nKeep this.\n');
  fs.writeFileSync(
    path.join(env.homeDir, '.claude', 'settings.json'),
    JSON.stringify({ permissions: { allow: ['Read'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook' }] }] } }, null, 2),
  );
  fs.writeFileSync(path.join(env.homeDir, '.claude.json'), JSON.stringify({ mcpServers: { other: { command: 'npx', args: ['other'] } } }, null, 2));

  fs.mkdirSync(path.join(env.homeDir, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(env.homeDir, '.codex', 'config.toml'), 'model = "gpt-5"\n');

  fs.mkdirSync(path.join(env.homeDir, '.copilot'), { recursive: true });
  fs.writeFileSync(
    path.join(env.homeDir, '.copilot', 'mcp-config.json'),
    JSON.stringify({ mcpServers: { other: { command: 'node', args: ['other.js'] } } }),
  );

  const globalTargets: AgentId[] = ['antigravity', 'claude-code', 'cursor', 'codex', 'gemini-cli', 'opencode', 'windsurf', 'copilot'];
  for (const agent of globalTargets) {
    installer.installForAgent(agent, { ...env, scope: 'global' });
    // Second run must be idempotent
    installer.installForAgent(agent, { ...env, scope: 'global' });
    assert.strictEqual(installer.isAgentInstalled(agent, { ...env, scope: 'global' }), true, `${agent} should be installed`);
  }

  // Verify backups & user content preservation
  assert.ok(fs.existsSync(path.join(env.homeDir, '.claude', 'CLAUDE.md.nobleed.bak')));
  const claudeMd = fs.readFileSync(path.join(env.homeDir, '.claude', 'CLAUDE.md'), 'utf8');
  assert.ok(claudeMd.includes('# My Existing Claude Rules'));
  assert.strictEqual(claudeMd.match(/<!-- nobleed:start -->/g)?.length, 1);

  const claudeSettings = JSON.parse(fs.readFileSync(path.join(env.homeDir, '.claude', 'settings.json'), 'utf8'));
  assert.strictEqual(claudeSettings.hooks.PreToolUse.length, 2);

  const claudeJson = JSON.parse(fs.readFileSync(path.join(env.homeDir, '.claude.json'), 'utf8'));
  assert.ok(claudeJson.mcpServers.other);
  assert.ok(claudeJson.mcpServers.nobleed);

  const copilotMcp = JSON.parse(fs.readFileSync(path.join(env.homeDir, '.copilot', 'mcp-config.json'), 'utf8'));
  assert.ok(copilotMcp.mcpServers.other);
  assert.deepStrictEqual(copilotMcp.mcpServers.nobleed.args, [path.join(env.appRoot, 'dist', 'mcp-entry.js').replace(/\\/g, '/')]);

  const codexToml = fs.readFileSync(path.join(env.homeDir, '.codex', 'config.toml'), 'utf8');
  assert.ok(codexToml.includes('model = "gpt-5"'));
  assert.strictEqual(codexToml.match(/# nobleed:start/g)?.length, 1);

  // Antigravity plugin structure
  const agyDir = path.join(env.homeDir, '.gemini', 'config', 'plugins', 'nobleed');
  assert.ok(fs.existsSync(path.join(agyDir, 'plugin.json')));
  assert.ok(fs.existsSync(path.join(agyDir, 'mcp_config.json')));
  assert.ok(fs.existsSync(path.join(agyDir, 'hooks.json')));
  assert.ok(fs.existsSync(path.join(agyDir, 'rules', 'AGENTS.md')));
  assert.ok(fs.existsSync(path.join(agyDir, 'skills', 'nobleed', 'SKILL.md')));

  // Project-only targets
  for (const agent of ['copilot', 'universal', 'cline', 'roo'] as AgentId[]) {
    installer.installForAgent(agent, { ...env, scope: 'project' });
    assert.strictEqual(installer.isAgentInstalled(agent, { ...env, scope: 'project' }), true, `${agent} project should be installed`);
  }
  const vscodeMcp = JSON.parse(fs.readFileSync(path.join(env.projectDir, '.vscode', 'mcp.json'), 'utf8'));
  assert.strictEqual(vscodeMcp.servers.nobleed.type, 'stdio');
  const workspaceMcp = JSON.parse(fs.readFileSync(path.join(env.projectDir, '.mcp.json'), 'utf8'));
  assert.ok(workspaceMcp.mcpServers.other);
  assert.deepStrictEqual(workspaceMcp.mcpServers.nobleed.args, [path.join(env.appRoot, 'dist', 'mcp-entry.js').replace(/\\/g, '/')]);

  // Uninstall everything and verify clean removal while user content remains intact
  for (const agent of globalTargets) {
    installer.uninstallForAgent(agent, { ...env, scope: 'global' });
    assert.strictEqual(installer.isAgentInstalled(agent, { ...env, scope: 'global' }), false, `${agent} should be uninstalled`);
  }
  const copilotMcpAfter = JSON.parse(fs.readFileSync(path.join(env.homeDir, '.copilot', 'mcp-config.json'), 'utf8'));
  assert.ok(copilotMcpAfter.mcpServers.other);
  assert.strictEqual(copilotMcpAfter.mcpServers.nobleed, undefined);
  for (const agent of ['copilot', 'universal', 'cline', 'roo'] as AgentId[]) {
    installer.uninstallForAgent(agent, { ...env, scope: 'project' });
    assert.strictEqual(installer.isAgentInstalled(agent, { ...env, scope: 'project' }), false, `${agent} project should be uninstalled`);
  }
  const workspaceMcpAfter = JSON.parse(fs.readFileSync(path.join(env.projectDir, '.mcp.json'), 'utf8'));
  assert.ok(workspaceMcpAfter.mcpServers.other);
  assert.strictEqual(workspaceMcpAfter.mcpServers.nobleed, undefined);

  const claudeMdAfter = fs.readFileSync(path.join(env.homeDir, '.claude', 'CLAUDE.md'), 'utf8');
  assert.ok(claudeMdAfter.includes('# My Existing Claude Rules'));
  assert.ok(!claudeMdAfter.includes('nobleed:start'));

  const claudeJsonAfter = JSON.parse(fs.readFileSync(path.join(env.homeDir, '.claude.json'), 'utf8'));
  assert.ok(claudeJsonAfter.mcpServers.other);
  assert.strictEqual(claudeJsonAfter.mcpServers.nobleed, undefined);

  const codexTomlAfter = fs.readFileSync(path.join(env.homeDir, '.codex', 'config.toml'), 'utf8');
  assert.ok(codexTomlAfter.includes('model = "gpt-5"'));
  assert.ok(!codexTomlAfter.includes('nobleed:start'));
});

test('all global targets include Copilot CLI', () => {
  assert.ok(installer.resolveTargetList(['all'], { scope: 'global' }).includes('copilot'));
});

test('opencode preserves commented opencode.jsonc without rewriting it', () => {
  const env = makeEnv('jsonc');
  const ocDir = path.join(env.homeDir, '.config', 'opencode');
  fs.mkdirSync(ocDir, { recursive: true });
  const originalJsonc = '// User comment\n{\n  "model": "anthropic/claude-sonnet"\n}\n';
  fs.writeFileSync(path.join(ocDir, 'opencode.jsonc'), originalJsonc);

  const res = installer.installForAgent('opencode', { ...env, scope: 'global' });
  assert.ok(res.warnings.some((w) => w.includes('opencode.jsonc')));
  assert.strictEqual(fs.readFileSync(path.join(ocDir, 'opencode.jsonc'), 'utf8'), originalJsonc);
});
