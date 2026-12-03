# NoBleed MCP Tools & CLI Reference

## MCP Tools (`nobleed mcp` / `nobleed-mcp`)

| Tool | Purpose | Key Args |
|------|---------|----------|
| `nobleed_project_map` | Cached repo brief (stack, tree, entries, commands) | `dir?`, `level?` (`lite\|standard\|full`) |
| `nobleed_run` | Run shell command + RTK + test-delta + JSON/blob folding + >16KB spill | `command`, `cwd?`, `timeout_ms?`, `anchors?`, `force?` |
| `nobleed_read` | Targeted file read (`outline`, delta re-reads, query, range, head/tail) | `path`, `mode?`, `start_line?`, `end_line?`, `query?`, `max_lines?`, `force?` |
| `nobleed_compress` | Compress raw text/JSON/logs (`auto`, `json`, `blobs`, RTK filters) | `text`, `filter?`, `anchors?` |
| `nobleed_recall` | Inspect spilled >16KB output by ID/path | `id`, `start_line?`, `end_line?`, `query?`, `max_lines?` |
| `nobleed_stats` | Ledger, proxy, index, style, and budget summary | none |
| `nobleed_search` | Search compression ledger & proxy history | `query`, `limit?` |
| `nobleed_checkpoint` | Format compact Markdown handoff checkpoint | `primary_request?`, `files?`, `errors?`, `next_step?`, ... |

## CLI Subcommands

- `nobleed install [agents...|all] [--project [dir]] [--dry-run]` — install skill, rules, MCP, and hooks onto AI agents.
- `nobleed uninstall [agents...|all] [--project [dir]] [--dry-run]` — remove NoBleed cleanly.
- `nobleed agents [--project [dir]]` — list detected agents and install status.
- `nobleed exec [--cwd DIR] [--timeout MS] [--] <command...>` — run command with RTK compression and preserve exit code.
- `nobleed pipe` — compress stdin via RTK filters to stdout.
- `nobleed mcp` — run stdio MCP server.
- `nobleed hook <event>` — run lifecycle hook (`session-start`, `pre-tool`, `post-tool`, `pre-invocation`, `stop`).
- `nobleed recall <id|path> [--head N]` / `nobleed recall --list` — view or list spilled outputs.
- `nobleed map [build|show|on|off]` — manage cached project maps.
