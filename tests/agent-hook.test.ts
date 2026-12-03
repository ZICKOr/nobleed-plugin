import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { test, after } from 'node:test';

const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-hook-home-'));
const TMP_PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-hook-proj-'));
const STATE_DIR = path.join(TMP_HOME, 'hook-state');
process.env.NOBLEED_HOME = TMP_HOME;

fs.writeFileSync(path.join(TMP_PROJ, 'package.json'), JSON.stringify({ name: 'hook-proj', version: '1.0.0' }));
fs.mkdirSync(path.join(TMP_PROJ, 'src'), { recursive: true });
fs.writeFileSync(path.join(TMP_PROJ, 'src', 'app.ts'), 'export const x = 1;\n');

const hook = await import('../src/core/agent-hook.js');

after(() => {
  delete process.env.NOBLEED_HOOKS;
  try { fs.rmSync(TMP_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
  try { fs.rmSync(TMP_PROJ, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
});

test('SessionStart injects project map for Antigravity and Claude Code dialects', () => {
  const agyOut = hook.processHookEvent(
    'session-start',
    { conversationId: 'conv-1', workspacePaths: [TMP_PROJ], hookEventName: 'SessionStart' },
    { stateDir: STATE_DIR },
  ) as any;
  assert.ok(Array.isArray(agyOut.injectSteps));
  assert.ok(agyOut.injectSteps[0].systemMessage.systemMessage.includes('hook-proj'));

  const ccOut = hook.processHookEvent(
    'session-start',
    { session_id: 'sess-1', cwd: TMP_PROJ, hook_event_name: 'SessionStart' },
    { stateDir: STATE_DIR },
  ) as any;
  assert.strictEqual(ccOut.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.ok(ccOut.hookSpecificOutput.additionalContext.includes('hook-proj'));
});

test('PreToolUse blocks on 3rd identical call and stays empty before threshold', () => {
  const payload = { session_id: 'loop-cc', tool_name: 'Bash', tool_input: { command: 'ls' } };
  assert.deepStrictEqual(hook.processHookEvent('pre-tool', payload, { stateDir: STATE_DIR }), {});
  assert.deepStrictEqual(hook.processHookEvent('pre-tool', payload, { stateDir: STATE_DIR }), {});
  const third = hook.processHookEvent('pre-tool', payload, { stateDir: STATE_DIR }) as any;
  assert.strictEqual(third.hookSpecificOutput.permissionDecision, 'deny');

  const agyPayload = { conversationId: 'loop-agy-pre', toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } };
  assert.deepStrictEqual(hook.processHookEvent('pre-tool', agyPayload, { stateDir: STATE_DIR }), {});
  assert.deepStrictEqual(hook.processHookEvent('pre-tool', agyPayload, { stateDir: STATE_DIR }), {});
  const agyThird = hook.processHookEvent('pre-tool', agyPayload, { stateDir: STATE_DIR }) as any;
  assert.strictEqual(agyThird.decision, 'deny');
});

test('PreToolUse auto-wraps noisy single Bash commands in Claude Code without bypassing permissions', () => {
  const res = hook.processHookEvent(
    'pre-tool',
    { session_id: 'wrap-1', tool_name: 'Bash', tool_input: { command: 'git diff' } },
    { stateDir: STATE_DIR },
  ) as any;
  assert.strictEqual(res.hookSpecificOutput.permissionDecision, undefined);
  assert.ok(res.hookSpecificOutput.updatedInput.command.includes('exec -- git diff'));

  // Piped or compound commands are left untouched
  const piped = hook.processHookEvent(
    'pre-tool',
    { session_id: 'wrap-2', tool_name: 'Bash', tool_input: { command: 'git diff | head -n 5' } },
    { stateDir: STATE_DIR },
  );
  assert.deepStrictEqual(piped, {});
});

test('PostToolUse + PreInvocation delivers Antigravity loop warning once and oversized Claude hint', () => {
  const agyTool = {
    conversationId: 'conv-post',
    toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } },
  };
  assert.deepStrictEqual(hook.processHookEvent('post-tool', agyTool, { stateDir: STATE_DIR }), {});
  assert.deepStrictEqual(hook.processHookEvent('post-tool', agyTool, { stateDir: STATE_DIR }), {});
  assert.deepStrictEqual(hook.processHookEvent('post-tool', agyTool, { stateDir: STATE_DIR }), {});

  const pre1 = hook.processHookEvent('pre-invocation', { conversationId: 'conv-post', invocationNum: 1 }, { stateDir: STATE_DIR }) as any;
  assert.ok(pre1.injectSteps[0].systemMessage.systemMessage.includes('Loop detected'));
  const pre2 = hook.processHookEvent('pre-invocation', { conversationId: 'conv-post', invocationNum: 2 }, { stateDir: STATE_DIR }) as any;
  assert.deepStrictEqual(pre2, {});

  const ccBig = hook.processHookEvent(
    'post-tool',
    { session_id: 'cc-big', tool_name: 'Bash', tool_response: 'x'.repeat(9000) },
    { stateDir: STATE_DIR },
  ) as any;
  assert.ok(ccBig.hookSpecificOutput.additionalContext.includes('oversized tool output'));

  const ccNobleed = hook.processHookEvent(
    'post-tool',
    { session_id: 'cc-big', tool_name: 'nobleed_run', tool_response: 'x'.repeat(9000) },
    { stateDir: STATE_DIR },
  );
  assert.deepStrictEqual(ccNobleed, {});
});

test('PreInvocation escalates style at 20k and 60k tokens once per level', () => {
  const tFile = path.join(TMP_HOME, 'transcript.jsonl');
  fs.writeFileSync(tFile, 'a'.repeat(22_000 * 4));
  const e1 = hook.processHookEvent(
    'pre-invocation',
    { conversationId: 'conv-esc', transcriptPath: tFile },
    { stateDir: STATE_DIR },
  ) as any;
  assert.ok(e1.injectSteps[0].systemMessage.systemMessage.includes('caveman-full'));

  const e1Repeat = hook.processHookEvent(
    'pre-invocation',
    { conversationId: 'conv-esc', transcriptPath: tFile },
    { stateDir: STATE_DIR },
  );
  assert.deepStrictEqual(e1Repeat, {});

  fs.writeFileSync(tFile, 'a'.repeat(65_000 * 4));
  const e2 = hook.processHookEvent(
    'pre-invocation',
    { conversationId: 'conv-esc', transcriptPath: tFile },
    { stateDir: STATE_DIR },
  ) as any;
  assert.ok(e2.injectSteps[0].systemMessage.systemMessage.includes('caveman-ultra'));
});

test('Stop cleans stale state files and NOBLEED_HOOKS=off disables hooks', () => {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const stale = path.join(STATE_DIR, 'stale-session.json');
  fs.writeFileSync(stale, '{}');
  const old = new Date(Date.now() - 30 * 60 * 60 * 1000);
  fs.utimesSync(stale, old, old);

  const stopRes = hook.processHookEvent('stop', { conversationId: 'any' }, { stateDir: STATE_DIR });
  assert.deepStrictEqual(stopRes, {});
  assert.strictEqual(fs.existsSync(stale), false);

  process.env.NOBLEED_HOOKS = 'off';
  const disabled = hook.processHookEvent('session-start', { conversationId: 'c', workspacePaths: [TMP_PROJ] }, { stateDir: STATE_DIR });
  assert.deepStrictEqual(disabled, {});
  delete process.env.NOBLEED_HOOKS;
});
