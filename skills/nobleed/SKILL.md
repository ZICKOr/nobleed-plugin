---
name: nobleed
description: >-
  Reduces input and output tokens across AI coding agents using RTK
  compression filters, cached project maps, targeted file reads, >16KB spill
  recall, terse caveman/ponytail output discipline, zero-model cross-session
  repo facts, and the local NoBleed proxy. Use when starting work in a
  repository, running noisy shell commands, reading large files, compacting
  long sessions, or installing NoBleed on an agent.
---

# NoBleed Token Saver

Always minimize token bleed without losing technical precision.

## Core Workflow

1. **Orient once**: Call `nobleed_project_map` (or `nobleed map build`) instead of running `ls`, `tree`, `find`, or reading manifests one by one.
2. **Read surgically**: Call `nobleed_read` with `mode: "outline"` first on large/unfamiliar files (~90% smaller), then fetch only the needed `start_line`/`end_line` or `query` slice. Unchanged repeat reads are deduplicated automatically.
3. **Compress noisy commands**: Execute builds, tests, `git diff`, `git log`, and searches through `nobleed_run` (MCP) or `nobleed exec <cmd>` / `<cmd> | nobleed pipe` (CLI). Outputs >16KB spill to disk automatically.
4. **Recall spilled output**: Use `nobleed_recall` with `query` or `start_line`/`end_line` (or `nobleed recall <id>`) to inspect only the needed slice.
5. **Reply tersely**: Drop pleasantries, hedging, and tool narration. Escalate to full sentences only for security warnings, destructive confirmations, or ambiguous multi-step procedures.
6. **Compact cleanly**: Use `nobleed_checkpoint` before session compaction or handoff, and check savings via `nobleed_stats` or `nobleed_search`.

## References

- MCP tool schemas and CLI subcommands: [tools-and-cli.md](./references/tools-and-cli.md)
- RTK filters, Caveman/Ponytail escalation, and HTTP proxy: [compression-and-proxy.md](./references/compression-and-proxy.md)
