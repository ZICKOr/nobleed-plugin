import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import * as config from './config.js';
import * as rtk from './filters/rtk.js';
import * as spill from './spill.js';
import * as tokens from './tokens.js';
import * as projectmap from './projectmap.js';
import * as insights from './insights.js';
import * as indexDb from './index.js';
import * as prompts from './prompts.js';
import * as budget from './budget.js';
import * as proxy from './proxy.js';
import * as novel from './novel-compress.js';
import * as facts from './facts.js';
import { nowIso, readJson, writeJson, clamp } from './utils.js';
import type { CompressStats, FilterFn, LedgerEntry } from './types.js';

export const MCP_PROTOCOL_VERSION = '2024-11-05';
const MAX_LEDGER_ENTRIES = 2000;

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'nobleed_project_map',
    description: 'Cached repo map (stack, layout, entry points, commands). Run once instead of ls/tree/find.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Project root (default cwd)' },
        level: { type: 'string', enum: ['lite', 'standard', 'full'], description: 'Detail level' },
      },
    },
  },
  {
    name: 'nobleed_run',
    description: 'Run shell command with RTK filters, test-failure delta, JSON schema folding, blob folding, and >16KB spill.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute' },
        cwd: { type: 'string', description: 'Working directory' },
        timeout_ms: { type: 'number', description: 'Timeout in ms (default 60000)' },
        anchors: { type: 'array', items: { type: 'string' }, description: 'Keywords/paths to preserve' },
        force: { type: 'boolean', description: 'Bypass test-failure delta cache' },
      },
      required: ['command'],
    },
  },
  {
    name: 'nobleed_read',
    description: 'Read file with outline mode, delta re-reads, query matching, line range, or head/tail truncation.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path' },
        start_line: { type: 'number', description: '1-based start line' },
        end_line: { type: 'number', description: '1-based end line' },
        query: { type: 'string', description: 'Filter lines by keyword or regex' },
        mode: { type: 'string', enum: ['full', 'outline'], description: 'outline = symbols + line numbers only' },
        max_lines: { type: 'number', description: 'Max lines to return (default 180)' },
        force: { type: 'boolean', description: 'Bypass unchanged/delta cache and return full slice' },
      },
      required: ['path'],
    },
  },
  {
    name: 'nobleed_compress',
    description: 'Compress raw text/JSON/logs using RTK filters, JSON schema folding, and blob/cascade folding.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text to compress' },
        filter: {
          type: 'string',
          enum: ['auto', 'json', 'blobs', 'git_diff', 'git_status', 'git_log', 'grep', 'find', 'ls', 'tree', 'build', 'dedup', 'truncate'],
          description: 'Filter (default auto)',
        },
        anchors: { type: 'array', items: { type: 'string' }, description: 'Keywords to preserve' },
      },
      required: ['text'],
    },
  },
  {
    name: 'nobleed_recall',
    description: 'Inspect spilled >16KB tool output by ID or file path, bounded by range/query.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Spill ID or path' },
        start_line: { type: 'number', description: '1-based start line' },
        end_line: { type: 'number', description: '1-based end line' },
        query: { type: 'string', description: 'Filter lines by keyword or regex' },
        max_lines: { type: 'number', description: 'Max lines to return (default 200)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'nobleed_stats',
    description: 'Show token savings, proxy stats, daily budget, and active output style.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'nobleed_search',
    description: 'Search NoBleed history and matching lines in full spilled outputs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        limit: { type: 'number', description: 'Max results (default 15)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'nobleed_checkpoint',
    description: 'Format a compact Markdown handoff/compaction checkpoint.',
    inputSchema: {
      type: 'object',
      properties: {
        primary_request: { type: 'string' },
        concepts: { type: 'array', items: { type: 'string' } },
        files: { type: 'array', items: { type: 'string' } },
        errors: { type: 'array', items: { type: 'string' } },
        pending_jobs: { type: 'array', items: { type: 'string' } },
        current_work: { type: 'string' },
        next_step: { type: 'string' },
        critical_context: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'nobleed_filter_stats',
    description: 'Show per-RTK-filter bytes saved and call counts (which filter is doing the work).',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

export function recordLedgerSaving(
  kind: string,
  description: string,
  rawTokens: number,
  savedTokens: number,
): void {
  try {
    const raw = Math.max(0, Math.round(rawTokens));
    const saved = Math.max(0, Math.round(savedTokens));
    const compressed = Math.max(0, raw - saved);
    const pct = raw > 0 ? Math.round((saved / raw) * 1000) / 10 : 0;
    const existing = readJson<LedgerEntry[]>(config.LEDGER_PATH, []);
    const list = Array.isArray(existing) ? existing : [];
    list.push({
      timestamp: nowIso(),
      kind,
      description,
      raw_tokens: raw,
      compressed_tokens: compressed,
      saved_tokens: saved,
      compression_pct: pct,
    });
    const trimmed = list.length > MAX_LEDGER_ENTRIES ? list.slice(-MAX_LEDGER_ENTRIES) : list;
    writeJson(config.LEDGER_PATH, trimmed);
  } catch {
    // Best-effort telemetry; never fail tool calls.
  }
}

function pctSaved(raw: number, saved: number): string {
  if (raw <= 0 || saved <= 0) return '0%';
  return `${Math.round((saved / raw) * 100)}%`;
}

function latestSpillFile(): string | null {
  try {
    const dir = spill.DEFAULT_SPILL_CONFIG.spillDir;
    if (!fs.existsSync(dir)) return null;
    let best: { file: string; mtime: number } | null = null;
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith('spill-') || !name.endsWith('.txt')) continue;
      const fp = path.join(dir, name);
      const st = fs.statSync(fp);
      if (!best || st.mtimeMs > best.mtime) best = { file: fp, mtime: st.mtimeMs };
    }
    return best ? best.file : null;
  } catch {
    return null;
  }
}

function sliceLinesWithQuery(
  rawText: string,
  opts: { startLine?: number; endLine?: number; query?: string; maxLines: number },
): { body: string; summary: string } {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const total = lines.length;
  const maxLines = clamp(Math.floor(opts.maxLines), 10, 2000);
  const padWidth = String(total).length;
  const fmtLine = (idx0: number): string => `${String(idx0 + 1).padStart(padWidth)}|${lines[idx0]}`;

  if (opts.query && opts.query.trim()) {
    const q = opts.query.trim();
    const qLower = q.toLowerCase();
    const hitIndices: number[] = [];
    for (let i = 0; i < total; i++) {
      if (lines[i].toLowerCase().includes(qLower)) hitIndices.push(i);
    }
    if (!hitIndices.length) {
      try {
        const re = new RegExp(q, 'i');
        for (let i = 0; i < total; i++) {
          if (re.test(lines[i])) hitIndices.push(i);
        }
      } catch {}
    }
    if (!hitIndices.length) {
      return {
        body: `No matches for "${q}" (${total} lines total).`,
        summary: `query="${q}" 0 matches / ${total} lines`,
      };
    }

    const ranges: Array<[number, number]> = [];
    for (const idx of hitIndices) {
      const s = Math.max(0, idx - 2);
      const e = Math.min(total - 1, idx + 2);
      if (ranges.length && s <= ranges[ranges.length - 1][1] + 1) {
        ranges[ranges.length - 1][1] = Math.max(ranges[ranges.length - 1][1], e);
      } else {
        ranges.push([s, e]);
      }
    }

    const out: string[] = [];
    let truncated = false;
    for (let r = 0; r < ranges.length; r++) {
      const [s, e] = ranges[r];
      if (r > 0) out.push('---');
      for (let i = s; i <= e; i++) {
        if (out.length >= maxLines) {
          truncated = true;
          break;
        }
        out.push(fmtLine(i));
      }
      if (truncated) break;
    }
    if (truncated) out.push(`... (output capped at ${maxLines} lines; refine query or pass start_line/end_line)`);
    return {
      body: out.join('\n'),
      summary: `query="${q}" ${hitIndices.length} match(es) / ${total} lines`,
    };
  }

  if (opts.startLine !== undefined || opts.endLine !== undefined) {
    const start1 = clamp(Math.floor(opts.startLine ?? 1), 1, Math.max(1, total));
    const requestedEnd1 = opts.endLine !== undefined ? Math.floor(opts.endLine) : start1 + maxLines - 1;
    const cappedEnd1 = Math.min(total, Math.max(start1, requestedEnd1), start1 + maxLines - 1);
    const out: string[] = [];
    for (let i = start1 - 1; i < cappedEnd1; i++) out.push(fmtLine(i));
    if (requestedEnd1 > cappedEnd1 && cappedEnd1 < total) {
      out.push(`... (capped at ${maxLines} lines; next start_line=${cappedEnd1 + 1})`);
    }
    return {
      body: out.join('\n'),
      summary: `lines ${start1}-${cappedEnd1} of ${total}`,
    };
  }

  if (total > maxLines) {
    const headCount = Math.max(1, Math.floor(maxLines * 0.67));
    const tailCount = Math.max(1, maxLines - headCount);
    const omitted = total - headCount - tailCount;
    const out: string[] = [];
    for (let i = 0; i < headCount; i++) out.push(fmtLine(i));
    out.push(`... (+${omitted} lines omitted; pass start_line/end_line or query to inspect) ...`);
    for (let i = total - tailCount; i < total; i++) out.push(fmtLine(i));
    return {
      body: out.join('\n'),
      summary: `head+tail ${headCount}+${tailCount} of ${total} lines`,
    };
  }

  return {
    body: lines.map((_, i) => fmtLine(i)).join('\n'),
    summary: `all ${total} lines`,
  };
}

const NAMED_FILTERS: Record<string, FilterFn> = {
  git_diff: (t) => rtk.git_diff(t),
  git_status: (t) => rtk.git_status(t),
  git_log: (t) => rtk.git_log(t),
  grep: (t) => rtk.grep(t),
  find: (t) => rtk.find(t),
  ls: (t) => rtk.ls(t),
  tree: (t) => rtk.tree(t),
  build: (t) => rtk.build_output(t),
  dedup: (t) => rtk.dedup_log(t),
  truncate: (t) => rtk.smart_truncate(t),
};

const _readCache = new Map<string, { mtimeMs: number; size: number; tokens: number; text?: string }>();

export function resetMcpCaches(): void {
  _readCache.clear();
  novel.resetNovelCaches();
}

const OUTLINE_RE =
  /^\s*(?:export\s+(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const|let)|(?:async\s+)?function\s+\w+|class\s+\w+|interface\s+\w+|type\s+\w+\s*=|def\s+\w+|async\s+def\s+\w+|fn\s+\w+|pub\s+(?:fn|struct|enum|trait|impl)\s+|impl(?:\s*<[^>]+>)?\s+\w+|func\s+\w+)/;

function extractOutline(rawText: string, maxLines: number): { body: string; summary: string } {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const total = lines.length;
  const padWidth = String(total).length;
  const hits: string[] = [];
  for (let i = 0; i < total; i++) {
    if (OUTLINE_RE.test(lines[i])) {
      hits.push(`${String(i + 1).padStart(padWidth)}|${lines[i].trimEnd()}`);
      if (hits.length >= maxLines) break;
    }
  }
  if (!hits.length) {
    return sliceLinesWithQuery(rawText, { maxLines: Math.min(maxLines, 60) });
  }
  return {
    body: hits.join('\n'),
    summary: `outline ${hits.length} symbols / ${total} lines`,
  };
}

function toolResult(text: string, isError = false) {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

async function execTool(name: string, args: Record<string, any>) {
  switch (name) {
    case 'nobleed_project_map': {
      const dir = typeof args.dir === 'string' && args.dir.trim() ? args.dir.trim() : process.cwd();
      const level = projectmap.resolveMapLevel(args.level);
      const map = projectmap.buildProjectMap({ root: dir, level: level === 'off' ? 'standard' : level });
      if (!map) return toolResult(`No project found at ${dir}`, true);
      return toolResult(
        `${map.text}\n[nobleed: map=${map.level} | ${map.files} files | ~${map.tokens} tok | cached=${map.cached}]`,
      );
    }

    case 'nobleed_run': {
      const command = typeof args.command === 'string' ? args.command.trim() : '';
      if (!command) return toolResult('Missing required argument: command', true);
      const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : process.cwd();
      const timeoutMs = typeof args.timeout_ms === 'number' && args.timeout_ms > 0 ? args.timeout_ms : 60_000;
      const anchors = Array.isArray(args.anchors) ? args.anchors.map(String) : [];

      const res = spawnSync(command, {
        shell: true,
        cwd,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        encoding: 'utf8',
      });

      const stdout = typeof res.stdout === 'string' ? res.stdout : '';
      const stderr = typeof res.stderr === 'string' ? res.stderr : '';
      let combined = stdout && stderr ? `${stdout.replace(/\n$/, '')}\n${stderr}` : stdout || stderr;
      if (!combined && res.error) combined = res.error.message;

      const rawTok = tokens.count_tokens(combined);
      const exitLabel = res.status !== null ? String(res.status) : res.signal || 'err';
      const force = args.force === true;

      let compressed: string;
      const filterTags: string[] = [];
      let spilled = false;

      const testDelta = !force ? novel.computeTestFailureDelta(`${cwd}|${command}`, command, combined, res.status) : null;
      if (testDelta) {
        compressed = testDelta;
        filterTags.push('test-delta');
      } else {
        const blobbed = novel.foldBlobsAndCascades(combined);
        let stage = blobbed.text;
        filterTags.push(...blobbed.applied);

        const jsonFolded = novel.foldJsonOutput(stage);
        if (jsonFolded) {
          compressed = jsonFolded;
          filterTags.push('json-schema');
        } else {
          const stats: CompressStats = { bytesBefore: 0, bytesAfter: 0, hits: [] };
          compressed = rtk.compress_text(stage, stats, anchors);
          for (const h of stats.hits) filterTags.push(h.filter);
          spilled = stats.hits.some((h) => h.filter === 'spill');
        }
      }

      const outTok = tokens.count_tokens(compressed);
      const savedTok = Math.max(0, rawTok - outTok);
      recordLedgerSaving('mcp_run', command.slice(0, 80), rawTok, savedTok);

      // Repo facts: record the outcome so a failed command this session already
      // fixed becomes a cross-session fact. Local heuristics only, no model call.
      let factNote = '';
      try {
        for (const ev of facts.recordRun(cwd, command, res.status ?? (res.error ? 1 : 0), combined)) {
          if (ev.kind === 'learned') factNote = `\n[nobleed:facts learned: FAILED ${ev.cmd} -> use: ${ev.useCmd}]`;
          else if (ev.kind === 'confirmed') factNote = `\n[nobleed:facts confirming: ${ev.cmd} (${facts.FACT_CONFIRMATIONS} successes needed)]`;
          else if (ev.kind === 'parked') factNote = `\n[nobleed:facts parked (the fix itself failed): ${ev.useCmd}]`;
        }
      } catch {}

      const filters = filterTags.length ? [...new Set(filterTags)].join(',') : 'none';
      const spillPath = spilled ? latestSpillFile() : null;
      const spillHint = spillPath ? ` | spill=${path.basename(spillPath)}` : '';
      const footer = `[nobleed: exit=${exitLabel} | ${rawTok} -> ${outTok} tok (saved ${pctSaved(rawTok, savedTok)}) | filters=${filters}${spillHint}]`;
      const body = compressed ? `${compressed.replace(/\n+$/, '')}\n${footer}${factNote}` : footer + factNote;
      return toolResult(body);
    }

    case 'nobleed_read': {
      const filePath = typeof args.path === 'string' ? args.path.trim() : '';
      if (!filePath) return toolResult('Missing required argument: path', true);
      const resolved = path.resolve(filePath);
      let st: fs.Stats;
      try {
        st = fs.statSync(resolved);
      } catch {
        return toolResult(`File not found: ${filePath}`, true);
      }
      if (st.isDirectory()) return toolResult(`Path is a directory: ${filePath}`, true);
      const buf = fs.readFileSync(resolved);
      if (buf.includes(0)) return toolResult(`Binary file skipped: ${filePath} (${buf.length} bytes)`, true);
      const rawText = buf.toString('utf8');
      const mode = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : 'full';
      const maxLines = typeof args.max_lines === 'number' ? args.max_lines : 180;
      const force = args.force === true;
      const cacheKey = `${resolved}|${args.start_line ?? ''}|${args.end_line ?? ''}|${args.query ?? ''}|${mode}|${maxLines}`;
      const cached = _readCache.get(cacheKey);
      if (!force && cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size && cached.tokens > 120) {
        recordLedgerSaving('mcp_read_cache', filePath.slice(0, 80), cached.tokens, Math.max(0, cached.tokens - 20));
        return toolResult(`[nobleed: unchanged since last read (${st.size}B, ~${cached.tokens} tok); reuse previous output or pass force=true]`);
      }

      const { body, summary } =
        mode === 'outline'
          ? extractOutline(rawText, clamp(Math.floor(maxLines), 10, 2000))
          : sliceLinesWithQuery(rawText, {
              startLine: typeof args.start_line === 'number' ? args.start_line : undefined,
              endLine: typeof args.end_line === 'number' ? args.end_line : undefined,
              query: typeof args.query === 'string' ? args.query : undefined,
              maxLines,
            });

      const rawTok = tokens.count_tokens(rawText);
      const snapshotText = rawText.length <= 512 * 1024 ? rawText : undefined;

      // Delta re-read: when a previously read file changed, return only the unified diff if smaller
      if (!force && mode === 'full' && !args.query && cached?.text && cached.text !== rawText) {
        const delta = novel.computeLineDelta(cached.text, rawText, 2);
        if (delta.changed && delta.diff && delta.diff.length < body.length * 0.65) {
          const deltaTok = tokens.count_tokens(delta.diff);
          const savedTok = Math.max(0, rawTok - deltaTok);
          _readCache.set(cacheKey, { mtimeMs: st.mtimeMs, size: st.size, tokens: tokens.count_tokens(body), text: snapshotText });
          recordLedgerSaving('mcp_read_delta', filePath.slice(0, 80), rawTok, savedTok);
          return toolResult(
            `${delta.diff}\n[nobleed: delta since last read (${delta.changedLines} lines changed) | ${rawTok} -> ${deltaTok} tok (saved ${pctSaved(rawTok, savedTok)}) — pass force=true for full]`,
          );
        }
      }

      const outTok = tokens.count_tokens(body);
      const savedTok = Math.max(0, rawTok - outTok);
      _readCache.set(cacheKey, { mtimeMs: st.mtimeMs, size: st.size, tokens: outTok, text: snapshotText });
      if (_readCache.size > 128) {
        const first = _readCache.keys().next();
        if (!first.done) _readCache.delete(first.value);
      }
      if (savedTok > 0) {
        recordLedgerSaving('mcp_read', filePath.slice(0, 80), rawTok, savedTok);
      }
      const footer = `[nobleed: ${summary} | ${rawTok} -> ${outTok} tok (saved ${pctSaved(rawTok, savedTok)})]`;
      return toolResult(`${body}\n${footer}`);
    }

    case 'nobleed_compress': {
      const text = typeof args.text === 'string' ? args.text : '';
      if (!text) return toolResult('Missing required argument: text', true);
      const filterName = typeof args.filter === 'string' && args.filter.trim() ? args.filter.trim() : 'auto';
      const anchors = Array.isArray(args.anchors) ? args.anchors.map(String) : [];
      let out = text;
      let applied = filterName;

      if (filterName === 'auto') {
        const tags: string[] = [];
        const blobbed = novel.foldBlobsAndCascades(text);
        let stage = blobbed.text;
        tags.push(...blobbed.applied);
        const jsonFolded = novel.foldJsonOutput(stage);
        if (jsonFolded) {
          out = jsonFolded;
          tags.push('json-schema');
        } else {
          const stats: CompressStats = { bytesBefore: 0, bytesAfter: 0, hits: [] };
          out = rtk.compress_text(stage, stats, anchors);
          for (const h of stats.hits) tags.push(h.filter);
        }
        applied = tags.length ? [...new Set(tags)].join(',') : 'none';
      } else if (filterName === 'json') {
        out = novel.foldJsonOutput(text) ?? text;
        applied = out.length < text.length ? 'json-schema' : 'none';
      } else if (filterName === 'blobs') {
        const r = novel.foldBlobsAndCascades(text);
        out = r.text;
        applied = r.applied.length ? r.applied.join(',') : 'none';
      } else {
        const fn = NAMED_FILTERS[filterName];
        if (!fn) return toolResult(`Unknown filter: ${filterName}`, true);
        out = rtk.safe_apply(fn, text);
        const cap = rtk.get_filter_caps().spillThreshold;
        if (out.length > cap) {
          const sp = spill.spillIfNeeded(out, { ...spill.DEFAULT_SPILL_CONFIG, thresholdChars: cap });
          if (sp.spilled) out = sp.content;
        }
      }

      const rawTok = tokens.count_tokens(text);
      const outTok = tokens.count_tokens(out);
      const savedTok = Math.max(0, rawTok - outTok);
      recordLedgerSaving('mcp_compress', applied, rawTok, savedTok);
      return toolResult(`${out}\n[nobleed: filter=${applied} | ${rawTok} -> ${outTok} tok (saved ${pctSaved(rawTok, savedTok)})]`);
    }

    case 'nobleed_recall': {
      const id = typeof args.id === 'string' ? args.id.trim() : '';
      if (!id) return toolResult('Missing required argument: id', true);
      const fp = spill.resolveSpillFile(id);
      if (!fp) return toolResult(`Spill not found: ${id}`, true);
      const content = spill.readSpill(fp);
      if (content === null) return toolResult(`Could not read spill file: ${fp}`, true);
      const { body, summary } = sliceLinesWithQuery(content, {
        startLine: typeof args.start_line === 'number' ? args.start_line : undefined,
        endLine: typeof args.end_line === 'number' ? args.end_line : undefined,
        query: typeof args.query === 'string' ? args.query : undefined,
        maxLines: typeof args.max_lines === 'number' ? args.max_lines : 200,
      });
      return toolResult(`${body}\n[nobleed: recall ${path.basename(fp)} | ${summary}]`);
    }

    case 'nobleed_stats': {
      const u = insights.usageSummary();
      const idx = indexDb.proxyStats();
      const bs = budget.getBudgetStatus();
      const style = proxy.outputStyle().label;
      const lines = [
        `Ledger: ${u.ledger.entries} entries, ${u.ledger.saved_tokens} tok saved (raw ${u.ledger.raw_tokens})`,
        `Proxy : ${u.proxy.requests} reqs, ${u.proxy.saved_tokens} tok / ${u.proxy.saved_bytes}B saved, frost ${u.proxy.frost_saved}`,
        idx ? `Index : ${idx.total_requests} reqs, ${idx.total_saved} tok saved` : 'Index : unavailable',
        `Style : ${style}`,
        `Budget: $${bs.spentUSD.toFixed(4)}/$${bs.policy.daily_budget_usd.toFixed(2)}, ${bs.spentTokens}/${bs.policy.free_daily_token_limit} tok today`,
      ];
      return toolResult(lines.join('\n'));
    }

    case 'nobleed_search': {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) return toolResult('Missing required argument: query', true);
      const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.floor(args.limit) : 15;
      const results = await insights.searchQuery(query, limit);
      if (!results.length) return toolResult(`No matches for "${query}".`);
      const lines = results.map((r) => {
        const desc = r.description || r.path || '-';
        const saved = r.saved_tokens ?? 0;
        return `[${r.source}] ${r.kind || '-'} | ${desc} | saved=${saved} tok`;
      });
      return toolResult(lines.join('\n'));
    }

    case 'nobleed_checkpoint': {
      const text = prompts.format_compaction_checkpoint({
        primaryRequest: typeof args.primary_request === 'string' ? args.primary_request : undefined,
        concepts: Array.isArray(args.concepts) ? args.concepts.map(String) : undefined,
        files: Array.isArray(args.files) ? args.files.map(String) : undefined,
        errors: Array.isArray(args.errors) ? args.errors.map(String) : undefined,
        pendingJobs: Array.isArray(args.pending_jobs) ? args.pending_jobs.map(String) : undefined,
        currentWork: typeof args.current_work === 'string' ? args.current_work : undefined,
        nextStep: typeof args.next_step === 'string' ? args.next_step : undefined,
        criticalContext: Array.isArray(args.critical_context) ? args.critical_context.map(String) : undefined,
      });
      return toolResult(text);
    }

    case 'nobleed_filter_stats': {
      const entries = rtk.getFilterStats();
      if (!entries.length) return toolResult('No filter savings recorded yet.');
      const total = entries.reduce((sum, e) => sum + e.saved_bytes, 0);
      const lines = entries.map((e) => {
        const pct = total > 0 ? Number(((e.saved_bytes / total) * 100).toFixed(1)) : 0;
        return `${e.filter}: calls=${e.calls} saved=${e.saved_bytes}B (${pct}% of ${total}B total)`;
      });
      return toolResult(lines.join('\n'));
    }

    default:
      return toolResult(`Unknown tool: ${name}`, true);
  }
}

export async function handleMcpRequest(req: any): Promise<Record<string, unknown> | null> {
  if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: req?.id ?? null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  const isNotification = req.id === undefined;

  if (req.method === 'notifications/initialized' || req.method.startsWith('notifications/')) {
    return null;
  }

  if (req.method === 'initialize') {
    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'nobleed', version: config.TS_VERSION },
      },
    };
  }

  if (req.method === 'ping') {
    if (isNotification) return null;
    return { jsonrpc: '2.0', id: req.id, result: {} };
  }

  if (req.method === 'tools/list') {
    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id: req.id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (req.method === 'tools/call') {
    const params = req.params && typeof req.params === 'object' ? req.params : {};
    const toolName = typeof params.name === 'string' ? params.name : '';
    const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    try {
      const result = await execTool(toolName, args);
      if (isNotification) return null;
      return { jsonrpc: '2.0', id: req.id, result };
    } catch (e) {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: toolResult(`Tool error: ${(e as Error).message || String(e)}`, true),
      };
    }
  }

  if (isNotification) return null;
  return {
    jsonrpc: '2.0',
    id: req.id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}

export function runMcpStdioServer(): void {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let req: any;
      try {
        req = JSON.parse(trimmed);
      } catch {
        process.stdout.write(
          JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n',
        );
        return;
      }
      try {
        const res = await handleMcpRequest(req);
        if (res !== null) {
          process.stdout.write(JSON.stringify(res) + '\n');
        }
      } catch (e) {
        process.stderr.write(`[nobleed-mcp] error: ${(e as Error).message || String(e)}\n`);
        if (req?.id !== undefined) {
          process.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: req.id,
              error: { code: -32603, message: 'Internal error' },
            }) + '\n',
          );
        }
      }
    });
  });

  rl.on('close', () => {
    chain.finally(() => process.exit(0));
  });
}
