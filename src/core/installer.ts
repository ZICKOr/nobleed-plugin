import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as config from './config.js';
import { ensureDir } from './utils.js';

export type AgentId =
  | 'antigravity'
  | 'claude-code'
  | 'cursor'
  | 'codex'
  | 'gemini-cli'
  | 'opencode'
  | 'windsurf'
  | 'cline'
  | 'roo'
  | 'copilot'
  | 'universal';

export interface AgentTargetMeta {
  id: AgentId;
  label: string;
  supportsGlobal: boolean;
  supportsProject: boolean;
}

export const AGENT_TARGETS: AgentTargetMeta[] = [
  { id: 'antigravity', label: 'Antigravity (agy)', supportsGlobal: true, supportsProject: true },
  { id: 'claude-code', label: 'Claude Code', supportsGlobal: true, supportsProject: true },
  { id: 'cursor', label: 'Cursor', supportsGlobal: true, supportsProject: true },
  { id: 'codex', label: 'Codex CLI', supportsGlobal: true, supportsProject: true },
  { id: 'gemini-cli', label: 'Gemini CLI', supportsGlobal: true, supportsProject: true },
  { id: 'opencode', label: 'OpenCode', supportsGlobal: true, supportsProject: true },
  { id: 'windsurf', label: 'Windsurf', supportsGlobal: true, supportsProject: true },
  { id: 'cline', label: 'Cline', supportsGlobal: false, supportsProject: true },
  { id: 'roo', label: 'Roo Code', supportsGlobal: false, supportsProject: true },
  { id: 'copilot', label: 'GitHub Copilot', supportsGlobal: true, supportsProject: true },
  { id: 'universal', label: 'Universal (.agents + AGENTS.md + .mcp.json)', supportsGlobal: false, supportsProject: true },
];

export interface InstallOptions {
  homeDir?: string;
  projectDir?: string;
  appRoot?: string;
  scope?: 'global' | 'project';
  dryRun?: boolean;
  skipBuild?: boolean;
}

export interface AgentActionResult {
  agent: AgentId;
  scope: 'global' | 'project';
  ok: boolean;
  actions: string[];
  warnings: string[];
}

export interface AgentStatusRow {
  id: AgentId;
  label: string;
  detected: boolean;
  installed: boolean;
  scope: 'global' | 'project';
}

const START_MARKER = '<!-- nobleed:start -->';
const END_MARKER = '<!-- nobleed:end -->';
const TOML_START = '# nobleed:start';
const TOML_END = '# nobleed:end';

const FALLBACK_RULE = `# NoBleed — Always-On Token Reduction

- Output: Caveman/terse mode. Drop filler, hedging, pleasantries, and tool narration. Keep code, paths, commands, errors, URLs exact.
- Auto-Clarity: Drop terse style for security warnings, irreversible confirmations, or ambiguous multi-step sequences; resume after.
- Code discipline (Ponytail): Prefer stdlib/native features over new deps or boilerplate. Smallest working diff wins.
- Explore cheaply: Call \`nobleed_project_map\` once instead of \`ls\`/\`tree\`/\`find\`. Use \`nobleed_read\` with \`query\` or \`start_line\`/\`end_line\`.
- Compress commands: Run noisy shell commands via \`nobleed_run\` or \`nobleed exec\` to auto-apply RTK filters and >16KB disk spill.
- Recall & Handoff: Inspect spilled output with \`nobleed_recall\`. Use \`nobleed_checkpoint\` before context compaction.
- No loops: Never repeat an identical failing tool call 3+ times; change approach.
`;

const FALLBACK_SKILL = `---
name: nobleed
description: >-
  Always-on token reduction for AI coding agents via RTK compression filters,
  cached project maps, targeted file reads, terse caveman/ponytail responses,
  and >16KB spill recall. Use when optimizing token usage, running noisy shell
  commands, orienting on a codebase, or managing NoBleed proxy and stats.
---

# NoBleed Token Saver

Use NoBleed MCP tools (\`nobleed_project_map\`, \`nobleed_run\`, \`nobleed_read\`,
\`nobleed_compress\`, \`nobleed_recall\`, \`nobleed_stats\`, \`nobleed_search\`,
\`nobleed_checkpoint\`) or CLI (\`nobleed exec\`, \`nobleed pipe\`) to cut input
and output tokens by 40-80%.
`;

function defaultAppRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
}

function normPath(p: string): string {
  return path.resolve(p).replace(/\\/g, '/');
}

function ctx(opts: InstallOptions = {}) {
  const homeDir = path.resolve(opts.homeDir || os.homedir());
  const projectDir = path.resolve(opts.projectDir || process.cwd());
  const appRoot = path.resolve(opts.appRoot || defaultAppRoot());
  const scope: 'global' | 'project' = opts.scope || 'global';
  const dryRun = !!opts.dryRun;
  const mcpEntry = normPath(path.join(appRoot, 'dist', 'mcp-entry.js'));
  const hookEntry = normPath(path.join(appRoot, 'dist', 'hook-entry.js'));
  return { homeDir, projectDir, appRoot, scope, dryRun, mcpEntry, hookEntry };
}

function readAlwaysRule(appRoot: string): string {
  const fp = path.join(appRoot, 'rules', 'AGENTS.md');
  try {
    if (fs.existsSync(fp)) return fs.readFileSync(fp, 'utf8').trimEnd() + '\n';
  } catch {}
  return FALLBACK_RULE;
}

function backupOnce(filePath: string, dryRun: boolean): void {
  if (dryRun) return;
  try {
    if (fs.existsSync(filePath)) {
      const bak = `${filePath}.nobleed.bak`;
      if (!fs.existsSync(bak)) fs.copyFileSync(filePath, bak);
    }
  } catch {}
}

function writeTextFile(filePath: string, content: string, dryRun: boolean, actions: string[], label?: string): void {
  actions.push(`${dryRun ? '[dry-run] write' : 'write'} ${label || filePath}`);
  if (dryRun) return;
  backupOnce(filePath, dryRun);
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content, 'utf8');
}

function removeFileIfExists(filePath: string, dryRun: boolean, actions: string[], label?: string): void {
  if (!fs.existsSync(filePath)) return;
  actions.push(`${dryRun ? '[dry-run] remove' : 'remove'} ${label || filePath}`);
  if (dryRun) return;
  try {
    fs.rmSync(filePath, { force: true });
  } catch {}
}

function removeDirIfExists(dirPath: string, dryRun: boolean, actions: string[], label?: string): void {
  if (!fs.existsSync(dirPath)) return;
  actions.push(`${dryRun ? '[dry-run] remove' : 'remove'} ${label || dirPath}`);
  if (dryRun) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {}
}

function copyDirRecursive(src: string, dest: string, dryRun: boolean): void {
  if (dryRun) return;
  ensureDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d, dryRun);
    else fs.copyFileSync(s, d);
  }
}

function installSkillDir(appRoot: string, destSkillDir: string, dryRun: boolean, actions: string[]): void {
  const srcSkillDir = path.join(appRoot, 'skills', 'nobleed');
  actions.push(`${dryRun ? '[dry-run] install skill' : 'install skill'} ${destSkillDir}`);
  if (dryRun) return;
  if (fs.existsSync(srcSkillDir)) {
    copyDirRecursive(srcSkillDir, destSkillDir, dryRun);
  } else {
    ensureDir(destSkillDir);
    fs.writeFileSync(path.join(destSkillDir, 'SKILL.md'), FALLBACK_SKILL, 'utf8');
  }
}

function hasDelimitedBlock(filePath: string, start = START_MARKER, end = END_MARKER): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    const raw = fs.readFileSync(filePath, 'utf8');
    return raw.includes(start) && raw.includes(end);
  } catch {
    return false;
  }
}

function upsertDelimitedBlock(
  filePath: string,
  body: string,
  dryRun: boolean,
  actions: string[],
  start = START_MARKER,
  end = END_MARKER,
): void {
  const block = `${start}\n${body.trimEnd()}\n${end}`;
  const exists = fs.existsSync(filePath);
  const current = exists ? fs.readFileSync(filePath, 'utf8') : '';
  const re = new RegExp(`${escapeRegex(start)}[\\s\\S]*?${escapeRegex(end)}`, 'm');
  let next: string;
  if (re.test(current)) {
    next = current.replace(re, block).trimEnd() + '\n';
  } else if (current.trim()) {
    next = `${current.trimEnd()}\n\n${block}\n`;
  } else {
    next = `${block}\n`;
  }
  actions.push(`${dryRun ? '[dry-run] update rules' : 'update rules'} ${filePath}`);
  if (dryRun) return;
  if (exists) backupOnce(filePath, dryRun);
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, next, 'utf8');
}

function removeDelimitedBlock(
  filePath: string,
  dryRun: boolean,
  actions: string[],
  start = START_MARKER,
  end = END_MARKER,
): void {
  if (!fs.existsSync(filePath)) return;
  const current = fs.readFileSync(filePath, 'utf8');
  const re = new RegExp(`\\n?${escapeRegex(start)}[\\s\\S]*?${escapeRegex(end)}\\n?`, 'm');
  if (!re.test(current)) return;
  const next = current.replace(re, '\n').replace(/\n{3,}/g, '\n\n').trim();
  actions.push(`${dryRun ? '[dry-run] clean rules' : 'clean rules'} ${filePath}`);
  if (dryRun) return;
  backupOnce(filePath, dryRun);
  if (!next) {
    fs.rmSync(filePath, { force: true });
  } else {
    fs.writeFileSync(filePath, next + '\n', 'utf8');
  }
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readJsonObj(filePath: string): { ok: boolean; data: Record<string, any> } {
  if (!fs.existsSync(filePath)) return { ok: true, data: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ok: true, data: parsed as Record<string, any> };
    }
    return { ok: false, data: {} };
  } catch {
    return { ok: false, data: {} };
  }
}

function writeJsonObj(filePath: string, obj: Record<string, any>, dryRun: boolean, actions: string[], label?: string): void {
  actions.push(`${dryRun ? '[dry-run] update json' : 'update json'} ${label || filePath}`);
  if (dryRun) return;
  backupOnce(filePath, dryRun);
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function mergeMcpKey(
  filePath: string,
  containerKey: string,
  entryName: string,
  entryVal: Record<string, unknown>,
  dryRun: boolean,
  actions: string[],
  warnings: string[],
): void {
  const { ok, data } = readJsonObj(filePath);
  if (!ok) {
    warnings.push(`Could not parse JSON in ${filePath}; skipped MCP merge.`);
    return;
  }
  const container =
    data[containerKey] && typeof data[containerKey] === 'object' && !Array.isArray(data[containerKey])
      ? { ...data[containerKey] }
      : {};
  container[entryName] = entryVal;
  data[containerKey] = container;
  writeJsonObj(filePath, data, dryRun, actions);
}

function removeMcpKey(
  filePath: string,
  containerKey: string,
  entryName: string,
  dryRun: boolean,
  actions: string[],
): void {
  if (!fs.existsSync(filePath)) return;
  const { ok, data } = readJsonObj(filePath);
  if (!ok) return;
  const container = data[containerKey];
  if (!container || typeof container !== 'object' || !(entryName in container)) return;
  delete container[entryName];
  writeJsonObj(filePath, data, dryRun, actions);
}

function isNobleedHookGroup(group: any): boolean {
  if (!group || typeof group !== 'object') return false;
  if (!Array.isArray(group.hooks)) return false;
  return group.hooks.some(
    (h: any) => h && typeof h.command === 'string' && (h.command.includes('hook-entry.js') || h.command.includes('nobleed')),
  );
}

function mergeClaudeHooks(filePath: string, hookEntry: string, dryRun: boolean, actions: string[], warnings: string[]): void {
  const { ok, data } = readJsonObj(filePath);
  if (!ok) {
    warnings.push(`Could not parse JSON in ${filePath}; skipped hooks merge.`);
    return;
  }
  const hooks = data.hooks && typeof data.hooks === 'object' && !Array.isArray(data.hooks) ? { ...data.hooks } : {};

  const specs: Array<[string, string, string]> = [
    ['SessionStart', '', `node "${hookEntry}" session-start`],
    ['PreToolUse', '*', `node "${hookEntry}" pre-tool`],
    ['PostToolUse', '*', `node "${hookEntry}" post-tool`],
  ];

  for (const [ev, matcher, cmd] of specs) {
    const existing = Array.isArray(hooks[ev]) ? hooks[ev].filter((g: any) => !isNobleedHookGroup(g)) : [];
    existing.push({
      matcher,
      hooks: [{ type: 'command', command: cmd, timeout: 10 }],
    });
    hooks[ev] = existing;
  }
  data.hooks = hooks;
  writeJsonObj(filePath, data, dryRun, actions);
}

function removeClaudeHooks(filePath: string, dryRun: boolean, actions: string[]): void {
  if (!fs.existsSync(filePath)) return;
  const { ok, data } = readJsonObj(filePath);
  if (!ok || !data.hooks || typeof data.hooks !== 'object') return;
  let changed = false;
  for (const ev of ['SessionStart', 'PreToolUse', 'PostToolUse']) {
    if (!Array.isArray(data.hooks[ev])) continue;
    const filtered = data.hooks[ev].filter((g: any) => !isNobleedHookGroup(g));
    if (filtered.length !== data.hooks[ev].length) {
      changed = true;
      if (filtered.length) data.hooks[ev] = filtered;
      else delete data.hooks[ev];
    }
  }
  if (!changed) return;
  if (!Object.keys(data.hooks).length) delete data.hooks;
  writeJsonObj(filePath, data, dryRun, actions);
}

function buildCursorRuleContent(ruleBody: string): string {
  return `---\ndescription: NoBleed always-on token reduction (caveman output, targeted reads, RTK compression)\nalwaysApply: true\n---\n\n${ruleBody.trimEnd()}\n`;
}

export function detectAgents(opts: InstallOptions = {}): Record<AgentId, boolean> {
  const c = ctx(opts);
  const exists = (p: string) => fs.existsSync(p);
  return {
    antigravity: exists(path.join(c.homeDir, '.gemini')),
    'claude-code': exists(path.join(c.homeDir, '.claude')) || exists(path.join(c.homeDir, '.claude.json')),
    cursor: exists(path.join(c.homeDir, '.cursor')) || exists(path.join(c.projectDir, '.cursor')),
    codex: exists(path.join(c.homeDir, '.codex')),
    'gemini-cli': exists(path.join(c.homeDir, '.gemini', 'settings.json')) || exists(path.join(c.homeDir, '.gemini', 'GEMINI.md')),
    opencode: exists(path.join(c.homeDir, '.config', 'opencode')) || exists(path.join(c.projectDir, '.opencode')),
    windsurf: exists(path.join(c.homeDir, '.codeium', 'windsurf')) || exists(path.join(c.projectDir, '.windsurf')),
    cline: exists(path.join(c.projectDir, '.clinerules')) || exists(path.join(c.homeDir, '.cline')),
    roo: exists(path.join(c.projectDir, '.roo')) || exists(path.join(c.homeDir, '.roo')),
    copilot:
      exists(path.join(c.homeDir, '.copilot')) ||
      exists(path.join(c.projectDir, '.github')) ||
      exists(path.join(c.projectDir, '.vscode')),
    universal: exists(path.join(c.projectDir, '.agents')) || exists(path.join(c.projectDir, 'AGENTS.md')),
  };
}

export function isAgentInstalled(agent: AgentId, opts: InstallOptions = {}): boolean {
  const c = ctx(opts);
  const isProj = c.scope === 'project';
  switch (agent) {
    case 'antigravity': {
      const dir = isProj
        ? path.join(c.projectDir, '.agents', 'plugins', 'nobleed')
        : path.join(c.homeDir, '.gemini', 'config', 'plugins', 'nobleed');
      return fs.existsSync(path.join(dir, 'plugin.json'));
    }
    case 'claude-code': {
      const skill = isProj
        ? path.join(c.projectDir, '.claude', 'skills', 'nobleed')
        : path.join(c.homeDir, '.claude', 'skills', 'nobleed');
      const rules = isProj ? path.join(c.projectDir, 'CLAUDE.md') : path.join(c.homeDir, '.claude', 'CLAUDE.md');
      return fs.existsSync(skill) || hasDelimitedBlock(rules);
    }
    case 'cursor': {
      const base = isProj ? path.join(c.projectDir, '.cursor') : path.join(c.homeDir, '.cursor');
      return fs.existsSync(path.join(base, 'rules', 'nobleed.mdc')) || fs.existsSync(path.join(base, 'skills', 'nobleed'));
    }
    case 'codex': {
      const skill = isProj
        ? path.join(c.projectDir, '.agents', 'skills', 'nobleed')
        : path.join(c.homeDir, '.codex', 'skills', 'nobleed');
      const rules = isProj ? path.join(c.projectDir, 'AGENTS.md') : path.join(c.homeDir, '.codex', 'AGENTS.md');
      return fs.existsSync(skill) || hasDelimitedBlock(rules);
    }
    case 'gemini-cli': {
      const skill = isProj
        ? path.join(c.projectDir, '.gemini', 'skills', 'nobleed')
        : path.join(c.homeDir, '.gemini', 'skills', 'nobleed');
      const rules = isProj ? path.join(c.projectDir, 'GEMINI.md') : path.join(c.homeDir, '.gemini', 'GEMINI.md');
      return fs.existsSync(skill) || hasDelimitedBlock(rules);
    }
    case 'opencode': {
      const skill = isProj
        ? path.join(c.projectDir, '.opencode', 'skills', 'nobleed')
        : path.join(c.homeDir, '.config', 'opencode', 'skills', 'nobleed');
      const rules = isProj
        ? path.join(c.projectDir, 'AGENTS.md')
        : path.join(c.homeDir, '.config', 'opencode', 'AGENTS.md');
      return fs.existsSync(skill) || hasDelimitedBlock(rules);
    }
    case 'windsurf': {
      if (isProj) return fs.existsSync(path.join(c.projectDir, '.windsurf', 'rules', 'nobleed.md'));
      const gRules = path.join(c.homeDir, '.codeium', 'windsurf', 'memories', 'global_rules.md');
      const gMcp = path.join(c.homeDir, '.codeium', 'windsurf', 'mcp_config.json');
      const mcp = readJsonObj(gMcp);
      return hasDelimitedBlock(gRules) || !!(mcp.ok && mcp.data.mcpServers?.nobleed);
    }
    case 'cline':
      return fs.existsSync(path.join(c.projectDir, '.clinerules', 'nobleed.md'));
    case 'roo':
      return fs.existsSync(path.join(c.projectDir, '.roo', 'rules', 'nobleed.md'));
    case 'copilot': {
      if (!isProj) {
        const mcp = readJsonObj(path.join(c.homeDir, '.copilot', 'mcp-config.json'));
        return mcp.ok && !!mcp.data.mcpServers?.nobleed;
      }
      const instr = path.join(c.projectDir, '.github', 'copilot-instructions.md');
      const mcp = readJsonObj(path.join(c.projectDir, '.vscode', 'mcp.json'));
      const workspaceMcp = readJsonObj(path.join(c.projectDir, '.mcp.json'));
      return (
        hasDelimitedBlock(instr) ||
        !!(mcp.ok && mcp.data.servers?.nobleed) ||
        !!(workspaceMcp.ok && workspaceMcp.data.mcpServers?.nobleed)
      );
    }
    case 'universal':
      return (
        fs.existsSync(path.join(c.projectDir, '.agents', 'skills', 'nobleed')) ||
        hasDelimitedBlock(path.join(c.projectDir, 'AGENTS.md'))
      );
  }
}

export function listAgentStatus(opts: InstallOptions = {}): AgentStatusRow[] {
  const detected = detectAgents(opts);
  const scope = opts.scope || 'global';
  return AGENT_TARGETS.map((meta) => {
    const effectiveScope: 'global' | 'project' =
      scope === 'global' && !meta.supportsGlobal ? 'project' : scope;
    return {
      id: meta.id,
      label: meta.label,
      detected: detected[meta.id],
      installed: isAgentInstalled(meta.id, { ...opts, scope: effectiveScope }),
      scope: effectiveScope,
    };
  });
}

export function installForAgent(agent: AgentId, opts: InstallOptions = {}): AgentActionResult {
  const c = ctx(opts);
  const meta = AGENT_TARGETS.find((m) => m.id === agent);
  const effectiveScope: 'global' | 'project' =
    c.scope === 'global' && meta && !meta.supportsGlobal ? 'project' : c.scope;
  const actions: string[] = [];
  const warnings: string[] = [];
  const ruleText = readAlwaysRule(c.appRoot);

  switch (agent) {
    case 'antigravity': {
      const pluginDir =
        effectiveScope === 'project'
          ? path.join(c.projectDir, '.agents', 'plugins', 'nobleed')
          : path.join(c.homeDir, '.gemini', 'config', 'plugins', 'nobleed');

      writeTextFile(
        path.join(pluginDir, 'plugin.json'),
        JSON.stringify(
          {
            name: 'nobleed',
            version: config.TS_VERSION,
            description: 'Always-on token reduction: RTK compression, project map, caveman/ponytail rules, spill recall, and loop guard.',
            license: 'MIT',
          },
          null,
          2,
        ) + '\n',
        c.dryRun,
        actions,
      );
      writeTextFile(
        path.join(pluginDir, 'mcp_config.json'),
        JSON.stringify(
          {
            mcpServers: {
              nobleed: {
                command: 'node',
                args: [c.mcpEntry],
              },
            },
          },
          null,
          2,
        ) + '\n',
        c.dryRun,
        actions,
      );
      writeTextFile(
        path.join(pluginDir, 'hooks.json'),
        JSON.stringify(
          {
            'nobleed-token-saver': {
              SessionStart: [{ type: 'command', command: `node "${c.hookEntry}" session-start`, timeout: 10 }],
              PostToolUse: [
                {
                  matcher: '*',
                  hooks: [{ type: 'command', command: `node "${c.hookEntry}" post-tool`, timeout: 5 }],
                },
              ],
              PreInvocation: [{ type: 'command', command: `node "${c.hookEntry}" pre-invocation`, timeout: 5 }],
              Stop: [{ type: 'command', command: `node "${c.hookEntry}" stop`, timeout: 5 }],
            },
          },
          null,
          2,
        ) + '\n',
        c.dryRun,
        actions,
      );
      writeTextFile(path.join(pluginDir, 'rules', 'AGENTS.md'), ruleText, c.dryRun, actions);
      installSkillDir(c.appRoot, path.join(pluginDir, 'skills', 'nobleed'), c.dryRun, actions);
      break;
    }

    case 'claude-code': {
      const isProj = effectiveScope === 'project';
      const skillDir = isProj
        ? path.join(c.projectDir, '.claude', 'skills', 'nobleed')
        : path.join(c.homeDir, '.claude', 'skills', 'nobleed');
      const mcpFile = isProj ? path.join(c.projectDir, '.mcp.json') : path.join(c.homeDir, '.claude.json');
      const settingsFile = isProj
        ? path.join(c.projectDir, '.claude', 'settings.json')
        : path.join(c.homeDir, '.claude', 'settings.json');
      const rulesFile = isProj ? path.join(c.projectDir, 'CLAUDE.md') : path.join(c.homeDir, '.claude', 'CLAUDE.md');

      installSkillDir(c.appRoot, skillDir, c.dryRun, actions);
      mergeMcpKey(mcpFile, 'mcpServers', 'nobleed', { command: 'node', args: [c.mcpEntry] }, c.dryRun, actions, warnings);
      mergeClaudeHooks(settingsFile, c.hookEntry, c.dryRun, actions, warnings);
      upsertDelimitedBlock(rulesFile, ruleText, c.dryRun, actions);
      break;
    }

    case 'cursor': {
      const base = effectiveScope === 'project' ? path.join(c.projectDir, '.cursor') : path.join(c.homeDir, '.cursor');
      writeTextFile(path.join(base, 'rules', 'nobleed.mdc'), buildCursorRuleContent(ruleText), c.dryRun, actions);
      installSkillDir(c.appRoot, path.join(base, 'skills', 'nobleed'), c.dryRun, actions);
      mergeMcpKey(
        path.join(base, 'mcp.json'),
        'mcpServers',
        'nobleed',
        { command: 'node', args: [c.mcpEntry] },
        c.dryRun,
        actions,
        warnings,
      );
      break;
    }

    case 'codex': {
      const isProj = effectiveScope === 'project';
      const skillDir = isProj
        ? path.join(c.projectDir, '.agents', 'skills', 'nobleed')
        : path.join(c.homeDir, '.codex', 'skills', 'nobleed');
      const rulesFile = isProj ? path.join(c.projectDir, 'AGENTS.md') : path.join(c.homeDir, '.codex', 'AGENTS.md');

      installSkillDir(c.appRoot, skillDir, c.dryRun, actions);
      upsertDelimitedBlock(rulesFile, ruleText, c.dryRun, actions);
      if (!isProj) {
        const tomlFile = path.join(c.homeDir, '.codex', 'config.toml');
        const tomlBlock = `[mcp_servers.nobleed]\ncommand = "node"\nargs = ["${c.mcpEntry}"]`;
        upsertDelimitedBlock(tomlFile, tomlBlock, c.dryRun, actions, TOML_START, TOML_END);
      }
      break;
    }

    case 'gemini-cli': {
      const isProj = effectiveScope === 'project';
      const skillDir = isProj
        ? path.join(c.projectDir, '.gemini', 'skills', 'nobleed')
        : path.join(c.homeDir, '.gemini', 'skills', 'nobleed');
      const settingsFile = isProj
        ? path.join(c.projectDir, '.gemini', 'settings.json')
        : path.join(c.homeDir, '.gemini', 'settings.json');
      const rulesFile = isProj ? path.join(c.projectDir, 'GEMINI.md') : path.join(c.homeDir, '.gemini', 'GEMINI.md');

      installSkillDir(c.appRoot, skillDir, c.dryRun, actions);
      mergeMcpKey(settingsFile, 'mcpServers', 'nobleed', { command: 'node', args: [c.mcpEntry] }, c.dryRun, actions, warnings);
      upsertDelimitedBlock(rulesFile, ruleText, c.dryRun, actions);
      break;
    }

    case 'opencode': {
      const isProj = effectiveScope === 'project';
      const skillDir = isProj
        ? path.join(c.projectDir, '.opencode', 'skills', 'nobleed')
        : path.join(c.homeDir, '.config', 'opencode', 'skills', 'nobleed');
      const rulesFile = isProj
        ? path.join(c.projectDir, 'AGENTS.md')
        : path.join(c.homeDir, '.config', 'opencode', 'AGENTS.md');
      const jsonFile = isProj
        ? path.join(c.projectDir, 'opencode.json')
        : path.join(c.homeDir, '.config', 'opencode', 'opencode.json');
      const jsoncFile = isProj
        ? path.join(c.projectDir, 'opencode.jsonc')
        : path.join(c.homeDir, '.config', 'opencode', 'opencode.jsonc');

      installSkillDir(c.appRoot, skillDir, c.dryRun, actions);
      upsertDelimitedBlock(rulesFile, ruleText, c.dryRun, actions);

      if (fs.existsSync(jsonFile) || !fs.existsSync(jsoncFile)) {
        mergeMcpKey(
          jsonFile,
          'mcp',
          'nobleed',
          { type: 'local', command: ['node', c.mcpEntry], enabled: true },
          c.dryRun,
          actions,
          warnings,
        );
      } else {
        warnings.push(`Preserved commented ${jsoncFile} (add mcp.nobleed manually or use opencode.json).`);
      }
      break;
    }

    case 'windsurf': {
      if (effectiveScope === 'project') {
        writeTextFile(path.join(c.projectDir, '.windsurf', 'rules', 'nobleed.md'), ruleText, c.dryRun, actions);
      } else {
        upsertDelimitedBlock(
          path.join(c.homeDir, '.codeium', 'windsurf', 'memories', 'global_rules.md'),
          ruleText,
          c.dryRun,
          actions,
        );
        mergeMcpKey(
          path.join(c.homeDir, '.codeium', 'windsurf', 'mcp_config.json'),
          'mcpServers',
          'nobleed',
          { command: 'node', args: [c.mcpEntry] },
          c.dryRun,
          actions,
          warnings,
        );
      }
      break;
    }

    case 'cline': {
      writeTextFile(path.join(c.projectDir, '.clinerules', 'nobleed.md'), ruleText, c.dryRun, actions);
      installSkillDir(c.appRoot, path.join(c.projectDir, '.agents', 'skills', 'nobleed'), c.dryRun, actions);
      break;
    }

    case 'roo': {
      writeTextFile(path.join(c.projectDir, '.roo', 'rules', 'nobleed.md'), ruleText, c.dryRun, actions);
      installSkillDir(c.appRoot, path.join(c.projectDir, '.agents', 'skills', 'nobleed'), c.dryRun, actions);
      break;
    }

    case 'copilot': {
      if (effectiveScope === 'global') {
        mergeMcpKey(
          path.join(c.homeDir, '.copilot', 'mcp-config.json'),
          'mcpServers',
          'nobleed',
          { command: 'node', args: [c.mcpEntry] },
          c.dryRun,
          actions,
          warnings,
        );
        break;
      }
      upsertDelimitedBlock(path.join(c.projectDir, '.github', 'copilot-instructions.md'), ruleText, c.dryRun, actions);
      mergeMcpKey(
        path.join(c.projectDir, '.vscode', 'mcp.json'),
        'servers',
        'nobleed',
        { type: 'stdio', command: 'node', args: [c.mcpEntry] },
        c.dryRun,
        actions,
        warnings,
      );
      mergeMcpKey(
        path.join(c.projectDir, '.mcp.json'),
        'mcpServers',
        'nobleed',
        { command: 'node', args: [c.mcpEntry] },
        c.dryRun,
        actions,
        warnings,
      );
      break;
    }

    case 'universal': {
      installSkillDir(c.appRoot, path.join(c.projectDir, '.agents', 'skills', 'nobleed'), c.dryRun, actions);
      upsertDelimitedBlock(path.join(c.projectDir, 'AGENTS.md'), ruleText, c.dryRun, actions);
      mergeMcpKey(
        path.join(c.projectDir, '.mcp.json'),
        'mcpServers',
        'nobleed',
        { command: 'node', args: [c.mcpEntry] },
        c.dryRun,
        actions,
        warnings,
      );
      break;
    }
  }

  return { agent, scope: effectiveScope, ok: true, actions, warnings };
}

export function uninstallForAgent(agent: AgentId, opts: InstallOptions = {}): AgentActionResult {
  const c = ctx(opts);
  const meta = AGENT_TARGETS.find((m) => m.id === agent);
  const effectiveScope: 'global' | 'project' =
    c.scope === 'global' && meta && !meta.supportsGlobal ? 'project' : c.scope;
  const actions: string[] = [];
  const warnings: string[] = [];

  switch (agent) {
    case 'antigravity': {
      const pluginDir =
        effectiveScope === 'project'
          ? path.join(c.projectDir, '.agents', 'plugins', 'nobleed')
          : path.join(c.homeDir, '.gemini', 'config', 'plugins', 'nobleed');
      removeDirIfExists(pluginDir, c.dryRun, actions);
      break;
    }
    case 'claude-code': {
      const isProj = effectiveScope === 'project';
      removeDirIfExists(
        isProj ? path.join(c.projectDir, '.claude', 'skills', 'nobleed') : path.join(c.homeDir, '.claude', 'skills', 'nobleed'),
        c.dryRun,
        actions,
      );
      removeMcpKey(
        isProj ? path.join(c.projectDir, '.mcp.json') : path.join(c.homeDir, '.claude.json'),
        'mcpServers',
        'nobleed',
        c.dryRun,
        actions,
      );
      removeClaudeHooks(
        isProj ? path.join(c.projectDir, '.claude', 'settings.json') : path.join(c.homeDir, '.claude', 'settings.json'),
        c.dryRun,
        actions,
      );
      removeDelimitedBlock(
        isProj ? path.join(c.projectDir, 'CLAUDE.md') : path.join(c.homeDir, '.claude', 'CLAUDE.md'),
        c.dryRun,
        actions,
      );
      break;
    }
    case 'cursor': {
      const base = effectiveScope === 'project' ? path.join(c.projectDir, '.cursor') : path.join(c.homeDir, '.cursor');
      removeFileIfExists(path.join(base, 'rules', 'nobleed.mdc'), c.dryRun, actions);
      removeDirIfExists(path.join(base, 'skills', 'nobleed'), c.dryRun, actions);
      removeMcpKey(path.join(base, 'mcp.json'), 'mcpServers', 'nobleed', c.dryRun, actions);
      break;
    }
    case 'codex': {
      const isProj = effectiveScope === 'project';
      removeDirIfExists(
        isProj ? path.join(c.projectDir, '.agents', 'skills', 'nobleed') : path.join(c.homeDir, '.codex', 'skills', 'nobleed'),
        c.dryRun,
        actions,
      );
      removeDelimitedBlock(
        isProj ? path.join(c.projectDir, 'AGENTS.md') : path.join(c.homeDir, '.codex', 'AGENTS.md'),
        c.dryRun,
        actions,
      );
      if (!isProj) {
        removeDelimitedBlock(path.join(c.homeDir, '.codex', 'config.toml'), c.dryRun, actions, TOML_START, TOML_END);
      }
      break;
    }
    case 'gemini-cli': {
      const isProj = effectiveScope === 'project';
      removeDirIfExists(
        isProj ? path.join(c.projectDir, '.gemini', 'skills', 'nobleed') : path.join(c.homeDir, '.gemini', 'skills', 'nobleed'),
        c.dryRun,
        actions,
      );
      removeMcpKey(
        isProj ? path.join(c.projectDir, '.gemini', 'settings.json') : path.join(c.homeDir, '.gemini', 'settings.json'),
        'mcpServers',
        'nobleed',
        c.dryRun,
        actions,
      );
      removeDelimitedBlock(
        isProj ? path.join(c.projectDir, 'GEMINI.md') : path.join(c.homeDir, '.gemini', 'GEMINI.md'),
        c.dryRun,
        actions,
      );
      break;
    }
    case 'opencode': {
      const isProj = effectiveScope === 'project';
      removeDirIfExists(
        isProj ? path.join(c.projectDir, '.opencode', 'skills', 'nobleed') : path.join(c.homeDir, '.config', 'opencode', 'skills', 'nobleed'),
        c.dryRun,
        actions,
      );
      removeDelimitedBlock(
        isProj ? path.join(c.projectDir, 'AGENTS.md') : path.join(c.homeDir, '.config', 'opencode', 'AGENTS.md'),
        c.dryRun,
        actions,
      );
      removeMcpKey(
        isProj ? path.join(c.projectDir, 'opencode.json') : path.join(c.homeDir, '.config', 'opencode', 'opencode.json'),
        'mcp',
        'nobleed',
        c.dryRun,
        actions,
      );
      break;
    }
    case 'windsurf': {
      if (effectiveScope === 'project') {
        removeFileIfExists(path.join(c.projectDir, '.windsurf', 'rules', 'nobleed.md'), c.dryRun, actions);
      } else {
        removeDelimitedBlock(path.join(c.homeDir, '.codeium', 'windsurf', 'memories', 'global_rules.md'), c.dryRun, actions);
        removeMcpKey(path.join(c.homeDir, '.codeium', 'windsurf', 'mcp_config.json'), 'mcpServers', 'nobleed', c.dryRun, actions);
      }
      break;
    }
    case 'cline': {
      removeFileIfExists(path.join(c.projectDir, '.clinerules', 'nobleed.md'), c.dryRun, actions);
      removeDirIfExists(path.join(c.projectDir, '.agents', 'skills', 'nobleed'), c.dryRun, actions);
      break;
    }
    case 'roo': {
      removeFileIfExists(path.join(c.projectDir, '.roo', 'rules', 'nobleed.md'), c.dryRun, actions);
      removeDirIfExists(path.join(c.projectDir, '.agents', 'skills', 'nobleed'), c.dryRun, actions);
      break;
    }
    case 'copilot': {
      if (effectiveScope === 'global') {
        removeMcpKey(path.join(c.homeDir, '.copilot', 'mcp-config.json'), 'mcpServers', 'nobleed', c.dryRun, actions);
        break;
      }
      removeDelimitedBlock(path.join(c.projectDir, '.github', 'copilot-instructions.md'), c.dryRun, actions);
      removeMcpKey(path.join(c.projectDir, '.vscode', 'mcp.json'), 'servers', 'nobleed', c.dryRun, actions);
      removeMcpKey(path.join(c.projectDir, '.mcp.json'), 'mcpServers', 'nobleed', c.dryRun, actions);
      break;
    }
    case 'universal': {
      removeDirIfExists(path.join(c.projectDir, '.agents', 'skills', 'nobleed'), c.dryRun, actions);
      removeDelimitedBlock(path.join(c.projectDir, 'AGENTS.md'), c.dryRun, actions);
      removeMcpKey(path.join(c.projectDir, '.mcp.json'), 'mcpServers', 'nobleed', c.dryRun, actions);
      break;
    }
  }

  return { agent, scope: effectiveScope, ok: true, actions, warnings };
}

export function resolveTargetList(names: string[], opts: InstallOptions = {}): AgentId[] {
  const valid = new Set(AGENT_TARGETS.map((t) => t.id));
  const cleaned = names.map((n) => n.trim().toLowerCase()).filter(Boolean);
  if (cleaned.includes('all')) {
    return AGENT_TARGETS.filter((t) => (opts.scope === 'project' ? t.supportsProject : t.supportsGlobal)).map((t) => t.id);
  }
  if (cleaned.length) {
    const out: AgentId[] = [];
    for (const n of cleaned) {
      if (!valid.has(n as AgentId)) throw new Error(`Unknown agent target: ${n}`);
      if (!out.includes(n as AgentId)) out.push(n as AgentId);
    }
    return out;
  }
  const detected = detectAgents(opts);
  const matched = AGENT_TARGETS.filter(
    (t) => detected[t.id] && (opts.scope === 'project' ? t.supportsProject : t.supportsGlobal),
  ).map((t) => t.id);
  if (matched.length) return matched;
  return opts.scope === 'project' ? ['universal'] : ['antigravity', 'claude-code', 'codex'];
}

export function installAgents(names: string[] = [], opts: InstallOptions = {}): AgentActionResult[] {
  const targets = resolveTargetList(names, opts);
  return targets.map((t) => installForAgent(t, opts));
}

export function uninstallAgents(names: string[] = [], opts: InstallOptions = {}): AgentActionResult[] {
  const targets = names.length
    ? resolveTargetList(names, opts)
    : AGENT_TARGETS.filter((t) => isAgentInstalled(t.id, opts)).map((t) => t.id);
  return targets.map((t) => uninstallForAgent(t, opts));
}
