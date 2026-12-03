#!/usr/bin/env node
import { processHookEvent } from './core/agent-hook.js';

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

async function main(): Promise<void> {
  const eventArg = process.argv[2] || '';
  const raw = await readStdin();
  let payload: Record<string, unknown> = {};
  if (raw && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch {}
  }
  const out = processHookEvent(eventArg, payload);
  process.stdout.write(JSON.stringify(out) + '\n');
}

main().catch(() => {
  process.stdout.write('{}\n');
  process.exitCode = 0;
});
