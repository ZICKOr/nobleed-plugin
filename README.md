# NoBleed — Universal AI Agent Token-Saver Plugin & Skill

![NoBleed — Stop the Token Bleed · Universal AI Agent Plugin](./assets/nobleed-banner.jpg)

Stop the token bleed across **any AI coding agent** (OpenCode, Antigravity, Claude Code, Cursor, Codex CLI, Gemini CLI, Windsurf, Cline, Roo Code, GitHub Copilot, MegaCode). NoBleed packages always-on terse-output rules, a 9-tool stdio MCP server, cross-agent lifecycle hooks, 13 RTK compression filters, cached zero-token project maps, zero-model cross-session repo facts, and an optional local compression proxy into one lightweight TypeScript plugin — zero UI bloat.

## Quick Install (Any AI Agent)

One-line PowerShell (Windows):
```powershell
irm https://raw.githubusercontent.com/ZICKOr/nobleed-plugin/main/scripts/install.ps1 | iex
```
Clones to `~/.nobleed/nobleed` (zip fallback if git is missing), builds, and installs into every detected agent. Re-running updates the copy. Requires Node.js v22.13+.

Manual:

```bash
npm install
npm run build

node dist/index.js agents                  # detect installed agents & status
node dist/index.js install opencode        # install into OpenCode (MCP + skill + AGENTS.md)
node dist/index.js install                 # auto-install on all detected agents (global, including Copilot CLI)
node dist/index.js install --project       # install into the current repo (.agents + AGENTS.md + .mcp.json)
node dist/index.js install claude-code cursor antigravity  # specific targets
node dist/index.js uninstall               # cleanly remove NoBleed entries (backups kept as *.nobleed.bak)
```

Supported targets: `antigravity`, `claude-code`, `cursor`, `codex`, `gemini-cli`, `opencode`, `windsurf`, `cline`, `roo`, `copilot`, `universal` (or `all`). Copilot CLI installs globally in `~/.copilot/mcp-config.json`; project scope also configures workspace `.mcp.json` and VS Code. Use `--dry-run` to preview changes without writing files.

### Direct Native Installs

- **OpenCode**: `node dist/index.js install opencode` (installs `~/.config/opencode/skills/nobleed/`, updates `~/.config/opencode/AGENTS.md`, and registers `mcp.nobleed` in `opencode.json` while preserving commented `opencode.jsonc`)
- **Antigravity (`agy`)**: `agy plugin install .` (uses `plugin.json`, `mcp_config.json`, `hooks.json`, `rules/AGENTS.md`, `skills/nobleed/`)
- **Claude Code**: install via `.claude-plugin/plugin.json` / `.claude-plugin/marketplace.json` (includes `.mcp.json`, `hooks/hooks.json` with noisy-command auto-wrap, `skills/nobleed/`)
- **Gemini CLI**: `gemini extensions link .` (uses `gemini-extension.json` + `rules/AGENTS.md`)
- **Cursor**: copy `.cursor/rules/nobleed.mdc` + `skills/nobleed/` (or run `node dist/index.js install cursor`)
- **MegaCode**: install the skill from the source folder (`skill_manage install C:\...\nobleed-plugin\skills\nobleed` → `~/.megacode/skills/nobleed/`), and optionally register `nobleed` in `~/.megacode/mcp.json` pointing at `dist/mcp-entry.js`
- **Codex / Windsurf / Cline / Roo / Copilot / Generic**: run `node dist/index.js install <agent>` or point your agent's skill loader at `skills/nobleed/SKILL.md`
- **Interactive menu**: run `node dist/index.js install` (or `nobleed install`) with no args to see a numbered list of detected agents, pick one or several (or `a` for all), then choose global/project scope and optional dry-run.

## How It Saves Maximum Tokens

| Layer | Mechanism | Typical Savings |
|-------|-----------|-----------------|
| **Output tokens** *(3–8× costlier)* | Always-on Caveman/Ponytail rules (`rules/AGENTS.md`) + auto-escalation (`caveman-lite` → `caveman-full` at 20k tok → `caveman-ultra` at 60k tok) | **40–65%** |
| **Repo exploration** | `SessionStart` hook & `nobleed_project_map` inject a cached ~400–600 tok map instead of 10–30 `ls`/`tree`/`find`/`README` calls | **5k–25k tok/session** |
| **File reading** | `nobleed_read` `mode: "outline"` (~90% smaller symbols+lines), **Delta Re-Reads** (diff-only when a previously read file changes), query filtering, and unchanged repeat-read deduplication | **70–98%** |
| **Shell & test output** | `nobleed_run` / `nobleed exec` / `PreToolUse` auto-wrap apply 13 RTK filters, **Test-Run Failure Delta** (`FIXED`/`STILL FAILING`/`NEW`), **JSON/NDJSON Schema Folding** (schema + samples + anomaly outliers), **Blob & Stack-Cascade Folding** (data URIs, SVG paths, vendor frames, TS cascades), and >16KB disk spill | **50–99%** |
| **Cross-session quirks** | **Repo Facts**: zero-model learning of `FAILED cmd → use fix` pairs from local execution history, persisted per project root, and injected into the next session's prompt so the agent avoids re-running known-bad commands. No LLM calls, no API cost. | **avoids retry bleed** |
| **Runaway loops** | Loop guard stops identical failing tool calls after 3 repeats in 60s | Prevents retry bleed |

## MCP Tools (`nobleed mcp` / `nobleed-mcp`)

| Tool | Purpose |
|------|---------|
| `nobleed_project_map` | Cached repo orientation brief (`lite`/`standard`/`full`) — replaces `ls`/`tree`/`find` |
| `nobleed_run` | Run shell command with RTK filters, test-failure delta, JSON schema folding, blob/stack folding, and >16KB spill |
| `nobleed_read` | Targeted file read with `mode: "outline"`, delta re-reads on modified files, `query`, `start_line`/`end_line`, head/tail truncation, and unchanged repeat-read dedup (`force: true` bypasses cache) |
| `nobleed_compress` | Compress raw text/JSON/logs with `auto`, `json`, `blobs`, or named RTK filter |
| `nobleed_recall` | Bounded slice/query inspection of spilled >16KB outputs |
| `nobleed_stats` | Live token savings ledger, proxy stats, style level, and daily budget |
| `nobleed_filter_stats` | Per-filter RTK savings: calls, bytes saved, % of total |
| `nobleed_search` | Search compression history, touched files, and matching lines in full spilled outputs |
| `nobleed_checkpoint` | Structured compact Markdown checkpoint for session handoff/compaction |

## CLI & Optional Compression Proxy

```bash
nobleed exec -- git diff                   # run command + RTK compress + preserve exit code
git log -n 30 | nobleed pipe               # compress any stdin stream
nobleed mcp                                # start stdio MCP server (or `nobleed-mcp`)
nobleed overview                           # view token savings summary
nobleed filters                            # per-filter RTK savings: calls, bytes saved, % of total
nobleed search "needle"                    # search history and full spilled outputs
nobleed setup                              # optional: start local HTTP compression proxy (:8199)
nobleed facts status                      # show learned repo facts (FAILED cmd → use fix)
nobleed facts level                       # show whether fact injection is active (NOBLEED_FACTS)
nobleed facts clear / prune               # reset / trim the fact store
```

### Environment Kill Switches

- `NOBLEED_HOOKS=off` — disable all lifecycle hooks
- `NOBLEED_AUTO_WRAP=off` — disable Claude Code `PreToolUse` noisy-command auto-wrapping
- `NOBLEED_PROJECT_MAP=off` — disable `SessionStart` project map injection
- `NOBLEED_GUARD=off` — disable repeated-tool-call loop guard (`NOBLEED_GUARD_REPEAT=3`)
- `NOBLEED_OUTPUT_STYLE=off` — disable proxy terse-output prompt injection
- `NOBLEED_FACTS` — repo-facts prompt injection (**on by default**; set `NOBLEED_FACTS=off` to stop injecting learned facts into the next session)

## Repository Layout

```text
├── plugin.json                    # Antigravity native plugin manifest
├── mcp_config.json                # Antigravity MCP server config
├── hooks.json                     # Antigravity lifecycle hooks
├── .claude-plugin/                # Claude Code plugin & marketplace manifests
├── .mcp.json                      # Claude Code / generic MCP config
├── hooks/hooks.json               # Claude Code / Gemini CLI hooks
├── gemini-extension.json          # Gemini CLI extension manifest
├── .cursor/rules/nobleed.mdc      # Cursor always-on rule
├── rules/AGENTS.md                # Universal always-on token-reduction rule
├── skills/nobleed/                # Universal Agent Skill (SKILL.md + references)
├── src/                           # Core TypeScript engine (MCP, hooks, installer, RTK, proxy)
└── tests/                         # Full Node test suite
```

## Development

```bash
npm run build       # Compile dist/ (index.js, mcp-entry.js, hook-entry.js)
npm run typecheck   # Strict TypeScript check
npm test            # Run full test suite
npm run verify      # Encoding check + typecheck + tests
```

Requires Node.js v22.13+. SQLite uses optional `better-sqlite3` or built-in `node:sqlite`.

## License

MIT
