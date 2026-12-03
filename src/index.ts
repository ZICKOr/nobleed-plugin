#!/usr/bin/env node
import { runCommand } from './cli/commands.js';

async function main() {
  const argv = process.argv.slice(2);
  const code = await runCommand(argv.length ? argv : ['help']);
  if (code !== 0) process.exitCode = code;
}

main().catch((e) => {
  console.error(String((e as Error).message || e));
  process.exitCode = 1;
});
