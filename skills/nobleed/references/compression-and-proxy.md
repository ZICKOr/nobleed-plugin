# Compression, Styles, and Local Proxy

## RTK Auto-Detected Filters

`nobleed_run`, `nobleed_compress`, `nobleed exec`, and the HTTP proxy auto-detect and compress:
- `git diff`, `git status`, `git log`
- `grep`, `find`, `ls -la`, `tree`, numbered file reads
- build/compiler/test logs, duplicate lines, ANSI escape sequences
- anchor-aware middle pruning (`>8KB`) and disk spill (`>16KB`)

## Output Style Escalation (Caveman / Ponytail)

- **Caveman**: `caveman-lite` (default) -> `caveman-full` (at 20k tokens) -> `caveman-ultra` (at 60k tokens); Wenyan variants stay in Wenyan.
- **Ponytail**: `ponytail-lite` -> `ponytail-full` -> `ponytail-ultra` (std-lib first, minimal diff).
- Override via env: `NOBLEED_OUTPUT_STYLE=off`, `NOBLEED_OUTPUT_STYLE_ESCALATE=off`, `NOBLEED_OUTPUT_STYLE_ESCALATE_AT=20000,60000`.

## Hook Kill Switches

- `NOBLEED_HOOKS=off` — disable all lifecycle hooks.
- `NOBLEED_PROJECT_MAP=off` — disable SessionStart project map injection.
- `NOBLEED_GUARD=off` — disable repeated-tool-call loop guard (`NOBLEED_GUARD_REPEAT=3`).

## Local HTTP Proxy (Optional API-Layer Compression)

For full request/response compression, model routing, and quota tracking:
```bash
nobleed setup
nobleed proxy status
```
