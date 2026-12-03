import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as config from './config.js';
import * as projectmap from './projectmap.js';
import * as prompts from './prompts.js';
import { sha256Hex, readJson, writeJson, ensureDir, envValue } from './utils.js';

export type HookDialect = 'antigravity' | 'claude';

interface HookCallRecord {
  key: string;
  name: string;
  ts: number;
}

interface SessionHookState {
  calls: HookCallRecord[];
  escalatedLevel: number;
  pendingLoopWarning?: string;
}

const OFF_VALUES = new Set(['off', 'none', 'false', 'no', '0', 'disabled']);
const GUARD_WINDOW_MS = 60_000;
const STATE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function isOff(val: string | undefined): boolean {
  if (!val) return false;
  return OFF_VALUES.has(val.trim().toLowerCase());
}

export function detectHookDialect(payload: Record<string, unknown>): HookDialect {
  if (
    'hookEventName' in payload ||
    'conversationId' in payload ||
    'workspacePaths' in payload ||
    'toolCall' in payload
  ) {
    return 'antigravity';
  }
  return 'claude';
}

function normalizeEvent(eventArg: string, payload: Record<string, unknown>): string {
  const raw =
    (eventArg || '').trim() ||
    String(payload.hookEventName || payload.hook_event_name || '').trim();
  const compact = raw.toLowerCase().replace(/[-_\s]/g, '');
  if (compact === 'sessionstart') return 'session-start';
  if (compact === 'pretool' || compact === 'pretooluse') return 'pre-tool';
  if (compact === 'posttool' || compact === 'posttooluse') return 'post-tool';
  if (compact === 'preinvocation') return 'pre-invocation';
  if (compact === 'postinvocation') return 'post-invocation';
  if (compact === 'stop') return 'stop';
  return raw.toLowerCase();
}

function resolveStateDir(override?: string): string {
  if (override && override.trim()) return override;
  if (process.env.PLUGIN_DATA && process.env.PLUGIN_DATA.trim()) {
    return path.join(process.env.PLUGIN_DATA, 'hook-state');
  }
  return path.join(config.COMPRESS_DIR, 'hook-state');
}

function sessionKey(payload: Record<string, unknown>): string {
  const raw = String(payload.conversationId || payload.session_id || 'default');
  return raw.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 120) || 'default';
}

function statePath(stateDir: string, payload: Record<string, unknown>): string {
  return path.join(stateDir, `${sessionKey(payload)}.json`);
}

function loadState(file: string): SessionHookState {
  const data = readJson<SessionHookState>(file, null);
  if (!data || typeof data !== 'object') {
    return { calls: [], escalatedLevel: 0 };
  }
  return {
    calls: Array.isArray(data.calls) ? data.calls : [],
    escalatedLevel: typeof data.escalatedLevel === 'number' ? data.escalatedLevel : 0,
    pendingLoopWarning: typeof data.pendingLoopWarning === 'string' ? data.pendingLoopWarning : undefined,
  };
}

function saveState(file: string, state: SessionHookState): void {
  try {
    ensureDir(path.dirname(file));
    writeJson(file, state);
  } catch {}
}

function stableStringify(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val !== 'object') return String(val);
  if (Array.isArray(val)) return '[' + val.map(stableStringify).join(',') + ']';
  const keys = Object.keys(val as Record<string, unknown>).sort();
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${stableStringify((val as Record<string, unknown>)[k])}`).join(',') + '}';
}

function extractToolInfo(payload: Record<string, unknown>): { name: string; args: unknown } {
  const tc = payload.toolCall as Record<string, unknown> | undefined;
  if (tc && typeof tc === 'object') {
    return {
      name: typeof tc.name === 'string' ? tc.name : '',
      args: tc.args ?? {},
    };
  }
  return {
    name: typeof payload.tool_name === 'string' ? payload.tool_name : '',
    args: payload.tool_input ?? {},
  };
}

function toolKey(name: string, args: unknown): string {
  return sha256Hex(`${name}:${stableStringify(args)}`).slice(0, 24);
}

function repeatThreshold(): number {
  const n = Number(envValue('GUARD_REPEAT'));
  return Number.isFinite(n) && n >= 2 ? Math.floor(n) : 3;
}

function cleanupOldStateFiles(stateDir: string, maxAgeMs = STATE_MAX_AGE_MS): void {
  try {
    if (!fs.existsSync(stateDir)) return;
    const now = Date.now();
    for (const f of fs.readdirSync(stateDir)) {
      if (!f.endsWith('.json')) continue;
      const fp = path.join(stateDir, f);
      try {
        const st = fs.statSync(fp);
        if (now - st.mtimeMs > maxAgeMs) fs.unlinkSync(fp);
      } catch {}
    }
  } catch {}
}

const NOISY_CMD_RE =
  /^(?:git\s+(?:diff|log|status)\b|npm\s+(?:test|run\s+(?:test|build|verify|lint|typecheck))\b|pnpm\s+(?:test|build|lint)\b|yarn\s+(?:test|build|lint)\b|pytest\b|cargo\s+(?:test|check|build|clippy)\b|go\s+test\b|(?:npx\s+)?(?:jest|vitest|tsc|eslint)\b|rg\b|grep\b|find\b|tree\b|ls\s+-[a-z]*l)/i;

const UNSAFE_SHELL_META_RE = /[|><;&`\r\n]|\$\(/;

function maybeAutoWrapCommand(
  toolName: string,
  args: unknown,
): Record<string, unknown> | null {
  if (isOff(envValue('AUTO_WRAP'))) return null;
  if (!/^(?:bash|shell|execute_command)$/i.test(toolName)) return null;
  if (!args || typeof args !== 'object') return null;
  const input = args as Record<string, unknown>;
  const cmd = typeof input.command === 'string' ? input.command.trim() : '';
  if (!cmd || cmd.includes('nobleed') || UNSAFE_SHELL_META_RE.test(cmd)) return null;
  if (!NOISY_CMD_RE.test(cmd)) return null;
  const cliEntry = path
    .resolve(path.dirname(fileURLToPath(import.meta.url)), '../index.js')
    .replace(/\\/g, '/');
  return {
    ...input,
    command: `node "${cliEntry}" exec -- ${cmd}`,
  };
}

export function processHookEvent(
  eventArg: string,
  payload: Record<string, unknown> = {},
  opts?: { stateDir?: string },
): Record<string, unknown> {
  if (isOff(envValue('HOOKS'))) return {};

  const dialect = detectHookDialect(payload);
  const event = normalizeEvent(eventArg, payload);
  const sDir = resolveStateDir(opts?.stateDir);
  const sFile = statePath(sDir, payload);

  if (event === 'session-start') {
    if (isOff(envValue('PROJECT_MAP'))) return {};
    const wsPaths = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
    const dir =
      (typeof payload.cwd === 'string' && payload.cwd.trim()) ||
      (typeof wsPaths[0] === 'string' && wsPaths[0].trim()) ||
      '';
    if (!dir || !fs.existsSync(dir)) return {};
    const level = projectmap.resolveMapLevel(envValue('HOOK_MAP_LEVEL') || 'lite');
    if (level === 'off') return {};
    const map = projectmap.buildProjectMap({ root: dir, level });
    if (!map || !map.text) return {};
    if (dialect === 'antigravity') {
      return { injectSteps: [{ systemMessage: { systemMessage: map.text } }] };
    }
    return {
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: map.text,
      },
    };
  }

  if (event === 'pre-tool') {
    if (isOff(envValue('GUARD'))) return {};
    const { name, args } = extractToolInfo(payload);
    if (!name) return {};
    const state = loadState(sFile);
    const now = Date.now();
    state.calls = state.calls.filter((c) => now - c.ts < GUARD_WINDOW_MS);
    const key = toolKey(name, args);
    const repeatCount = state.calls.filter((c) => c.key === key).length + 1;
    state.calls.push({ key, name, ts: now });
    if (state.calls.length > 100) state.calls = state.calls.slice(-100);
    saveState(sFile, state);

    const threshold = repeatThreshold();
    if (repeatCount >= threshold) {
      const reason = `[NoBleed] Repeated call to ${name} (${repeatCount}x in 60s). Change approach or arguments to avoid wasting tokens.`;
      if (dialect === 'antigravity') {
        return { decision: 'deny', reason };
      }
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: reason,
        },
      };
    }

    if (dialect === 'claude') {
      const wrapped = maybeAutoWrapCommand(name, args);
      if (wrapped) {
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            updatedInput: wrapped,
          },
        };
      }
    }
    return {};
  }

  if (event === 'post-tool') {
    const { name, args } = extractToolInfo(payload);
    if (!isOff(envValue('GUARD')) && name) {
      const state = loadState(sFile);
      const now = Date.now();
      state.calls = state.calls.filter((c) => now - c.ts < GUARD_WINDOW_MS);
      const key = toolKey(name, args);
      state.calls.push({ key, name, ts: now });
      if (state.calls.length > 100) state.calls = state.calls.slice(-100);
      const count = state.calls.filter((c) => c.key === key).length;
      const threshold = repeatThreshold();
      if (count >= threshold) {
        state.pendingLoopWarning = `[NoBleed] Loop detected: ${name} ran ${count}x with identical args in 60s. Switch approach instead of repeating.`;
      }
      saveState(sFile, state);
    }

    if (dialect === 'antigravity') return {};

    const resp = payload.tool_response;
    if (typeof resp === 'string' && resp.length > 8192 && !name.startsWith('nobleed_')) {
      const approxTok = Math.round(resp.length / 4);
      return {
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: `[NoBleed: oversized tool output (~${approxTok} tok). Prefer nobleed_run/nobleed_read/nobleed_recall to save 40-80% tokens.]`,
        },
      };
    }
    return {};
  }

  if (event === 'pre-invocation') {
    const state = loadState(sFile);
    const notices: string[] = [];
    let dirty = false;

    if (state.pendingLoopWarning) {
      notices.push(state.pendingLoopWarning);
      delete state.pendingLoopWarning;
      dirty = true;
    }

    if (!isOff(envValue('OUTPUT_STYLE')) && !isOff(envValue('OUTPUT_STYLE_ESCALATE'))) {
      let estTok = 0;
      const tPath = typeof payload.transcriptPath === 'string' ? payload.transcriptPath : '';
      if (tPath && fs.existsSync(tPath)) {
        try {
          estTok = Math.round(fs.statSync(tPath).size / 4);
        } catch {}
      }
      if (!estTok) {
        const inv = Number(payload.invocationNum || 0);
        if (Number.isFinite(inv) && inv > 0) estTok = inv * 2500;
      }

      if (estTok > 0) {
        const thresholds = prompts.resolveEscalateAt(envValue('OUTPUT_STYLE_ESCALATE_AT'));
        const t1 = thresholds[0] ?? 20_000;
        const t2 = thresholds[1] ?? 60_000;
        if (estTok >= t2 && state.escalatedLevel < 2) {
          state.escalatedLevel = 2;
          dirty = true;
          notices.push(
            `[NoBleed] Long context (~${estTok} tok): escalate to caveman-ultra (telegraphic, zero fluff) and use nobleed_checkpoint to compact state.`,
          );
        } else if (estTok >= t1 && state.escalatedLevel < 1) {
          state.escalatedLevel = 1;
          dirty = true;
          notices.push(
            `[NoBleed] Growing context (~${estTok} tok): escalate to caveman-full (drop articles/filler, fragments OK, keep code/paths exact).`,
          );
        }
      }
    }

    if (dirty) saveState(sFile, state);
    if (!notices.length) return {};
    return {
      injectSteps: notices.map((msg) => ({ systemMessage: { systemMessage: msg } })),
    };
  }

  if (event === 'stop') {
    cleanupOldStateFiles(sDir);
    return {};
  }

  return {};
}
