export interface DeltaResult {
  changed: boolean;
  diff: string;
  changedLines: number;
}

/**
 * Compact unified-style line delta between two versions of a file.
 * Uses prefix/suffix trimming + bounded LCS on the changed middle so large files stay fast.
 */
export function computeLineDelta(
  prevText: string,
  nextText: string,
  contextLines = 2,
): DeltaResult {
  const a = prevText.replace(/\r\n/g, '\n').split('\n');
  const b = nextText.replace(/\r\n/g, '\n').split('\n');

  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++;

  if (prefix === a.length && prefix === b.length) {
    return { changed: false, diff: '', changedLines: 0 };
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  // For huge diffs (>800 changed lines in middle), emit a single bounded hunk
  type Op = { kind: 'eq' | 'del' | 'add'; aLine: number; bLine: number; text: string };
  const ops: Op[] = [];

  if (aMid.length * bMid.length <= 250_000) {
    const m = aMid.length;
    const n = bMid.length;
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (aMid[i] === bMid[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
        else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        ops.push({ kind: 'eq', aLine: prefix + i + 1, bLine: prefix + j + 1, text: bMid[j] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ kind: 'del', aLine: prefix + i + 1, bLine: prefix + j + 1, text: aMid[i] });
        i++;
      } else {
        ops.push({ kind: 'add', aLine: prefix + i + 1, bLine: prefix + j + 1, text: bMid[j] });
        j++;
      }
    }
    while (i < m) {
      ops.push({ kind: 'del', aLine: prefix + i + 1, bLine: prefix + j + 1, text: aMid[i] });
      i++;
    }
    while (j < n) {
      ops.push({ kind: 'add', aLine: prefix + i + 1, bLine: prefix + j + 1, text: bMid[j] });
      j++;
    }
  } else {
    for (let i = 0; i < aMid.length; i++) {
      ops.push({ kind: 'del', aLine: prefix + i + 1, bLine: prefix + 1, text: aMid[i] });
    }
    for (let j = 0; j < bMid.length; j++) {
      ops.push({ kind: 'add', aLine: prefix + aMid.length + 1, bLine: prefix + j + 1, text: bMid[j] });
    }
  }

  // Group non-eq ops into hunks with ±contextLines
  const changeIndices: number[] = [];
  for (let k = 0; k < ops.length; k++) {
    if (ops[k].kind !== 'eq') changeIndices.push(k);
  }
  const changedLines = changeIndices.length;
  if (!changedLines) return { changed: false, diff: '', changedLines: 0 };

  // Build full op stream with prefix/suffix context around boundaries
  const preCtxStart = Math.max(0, prefix - contextLines);
  const fullOps: Op[] = [];
  for (let idx = preCtxStart; idx < prefix; idx++) {
    fullOps.push({ kind: 'eq', aLine: idx + 1, bLine: idx + 1, text: a[idx] });
  }
  fullOps.push(...ops);
  const sufEnd = Math.min(suffix, contextLines);
  for (let s = 0; s < sufEnd; s++) {
    const aIdx = a.length - suffix + s;
    const bIdx = b.length - suffix + s;
    fullOps.push({ kind: 'eq', aLine: aIdx + 1, bLine: bIdx + 1, text: b[bIdx] });
  }

  const ranges: Array<[number, number]> = [];
  for (let k = 0; k < fullOps.length; k++) {
    if (fullOps[k].kind === 'eq') continue;
    const s = Math.max(0, k - contextLines);
    const e = Math.min(fullOps.length - 1, k + contextLines);
    if (ranges.length && s <= ranges[ranges.length - 1][1] + 1) {
      ranges[ranges.length - 1][1] = Math.max(ranges[ranges.length - 1][1], e);
    } else {
      ranges.push([s, e]);
    }
  }

  const out: string[] = [];
  for (const [s, e] of ranges) {
    const first = fullOps[s];
    let aCount = 0;
    let bCount = 0;
    for (let k = s; k <= e; k++) {
      if (fullOps[k].kind !== 'add') aCount++;
      if (fullOps[k].kind !== 'del') bCount++;
    }
    out.push(`@@ -${first.aLine},${aCount} +${first.bLine},${bCount} @@`);
    for (let k = s; k <= e; k++) {
      const op = fullOps[k];
      if (op.kind === 'eq') out.push(` ${op.bLine}|${op.text}`);
      else if (op.kind === 'del') out.push(`-${op.aLine}|${op.text}`);
      else out.push(`+${op.bLine}|${op.text}`);
    }
  }

  return { changed: true, diff: out.join('\n'), changedLines };
}

// ---------------------------------------------------------------------------
// JSON / NDJSON Schema Folding
// ---------------------------------------------------------------------------

function valueTypeTag(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return `arr[${v.length}]`;
  const t = typeof v;
  if (t === 'number') return 'num';
  if (t === 'string') return 'str';
  if (t === 'boolean') return 'bool';
  if (t === 'object') return 'obj';
  return t;
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function inferObjectSchema(objs: Record<string, unknown>[]): { schema: string; keyFreq: Map<string, number> } {
  const keyTypes = new Map<string, Set<string>>();
  const keyFreq = new Map<string, number>();
  for (const obj of objs) {
    for (const [k, v] of Object.entries(obj)) {
      keyFreq.set(k, (keyFreq.get(k) || 0) + 1);
      let s = keyTypes.get(k);
      if (!s) {
        s = new Set<string>();
        keyTypes.set(k, s);
      }
      s.add(valueTypeTag(v));
    }
  }
  const parts: string[] = [];
  for (const [k, types] of keyTypes.entries()) {
    const opt = (keyFreq.get(k) || 0) < objs.length ? '?' : '';
    parts.push(`${k}${opt}:${[...types].slice(0, 3).join('|')}`);
  }
  return { schema: `{${parts.join(', ')}}`, keyFreq };
}

const ANOMALY_KEY_RE = /^(?:err|error|errors|exception|failed|failure|fatal)$/i;
const ANOMALY_STATUS_RE = /^(?:err|error|fail|failed|fatal|denied|rejected|timeout)$/i;

function isOutlierObject(obj: Record<string, unknown>, commonKeys: Set<string>): boolean {
  for (const [k, v] of Object.entries(obj)) {
    if (ANOMALY_KEY_RE.test(k) && v !== null && v !== undefined && v !== false && v !== '' && !(Array.isArray(v) && v.length === 0)) {
      return true;
    }
    if (k === 'ok' && v === false) return true;
    if (k === 'status' && typeof v === 'string' && ANOMALY_STATUS_RE.test(v)) return true;
    if (!commonKeys.has(k)) return true;
  }
  return false;
}

function foldJsonNode(node: unknown, depth = 0): { value: unknown; folded: boolean } {
  if (depth > 8 || node === null || typeof node !== 'object') {
    return { value: node, folded: false };
  }

  if (Array.isArray(node)) {
    if (node.length >= 6) {
      const objs = node.filter(isPlainObj);
      if (objs.length / node.length >= 0.7) {
        const { schema, keyFreq } = inferObjectSchema(objs);
        const commonKeys = new Set<string>();
        for (const [k, c] of keyFreq.entries()) {
          if (c / objs.length >= 0.5) commonKeys.add(k);
        }
        const samples = node.slice(0, 2).map((el) => foldJsonNode(el, depth + 1).value);
        const outliers: Array<{ index: number; item: unknown }> = [];
        for (let i = 2; i < node.length; i++) {
          const item = node[i];
          if (isPlainObj(item) && isOutlierObject(item, commonKeys)) {
            outliers.push({ index: i, item: foldJsonNode(item, depth + 1).value });
            if (outliers.length >= 3) break;
          }
        }
        const summary: Record<string, unknown> = {
          _folded: `${node.length} items`,
          schema,
          samples,
        };
        if (outliers.length) summary.outliers = outliers;
        return { value: summary, folded: true };
      }
    }

    if (node.length >= 25) {
      return {
        value: [node[0], node[1], node[2], `... (+${node.length - 4} items omitted)`, node[node.length - 1]],
        folded: true,
      };
    }

    let anyFolded = false;
    const mapped = node.map((el) => {
      const r = foldJsonNode(el, depth + 1);
      if (r.folded) anyFolded = true;
      return r.value;
    });
    return { value: mapped, folded: anyFolded };
  }

  let anyFolded = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    const r = foldJsonNode(v, depth + 1);
    if (r.folded) anyFolded = true;
    out[k] = r.value;
  }
  return { value: out, folded: anyFolded };
}

/**
 * Fold large JSON or NDJSON outputs by collapsing homogeneous arrays into
 * inferred schema + first 2 samples + up to 3 anomaly/outlier records.
 * Returns null if input is not JSON/NDJSON or folding does not save >= 30%.
 */
export function foldJsonOutput(text: string): string | null {
  if (!text || text.length < 1200) return null;
  const trimmed = text.trim();
  let parsed: unknown;
  let isNdjson = false;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = undefined;
    }
  }

  if (parsed === undefined) {
    const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length >= 8 && lines[0].startsWith('{') && lines[lines.length - 1].endsWith('}')) {
      const arr: unknown[] = [];
      let ok = true;
      for (const l of lines) {
        try {
          arr.push(JSON.parse(l));
        } catch {
          ok = false;
          break;
        }
      }
      if (ok && arr.length >= 8) {
        parsed = arr;
        isNdjson = true;
      }
    }
  }

  if (parsed === undefined) return null;
  const { value, folded } = foldJsonNode(parsed, 0);
  if (!folded) return null;
  const out = JSON.stringify(value, null, 2);
  if (out.length >= text.length * 0.7) return null;
  return isNdjson ? `[NDJSON schema-folded]\n${out}` : out;
}

// ---------------------------------------------------------------------------
// Blob / Base64 / SVG / Stack-Frame & Compiler Cascade Folding
// ---------------------------------------------------------------------------

const RE_DATA_URI = /data:([a-zA-Z0-9/+.-]+);base64,[A-Za-z0-9+/=]{120,}/g;
const RE_LONG_BLOB = /([A-Za-z0-9+/=]{240,})/g;
const RE_SVG_PATH = /(<path\b[^>]*\bd=")([^"]{200,})(")/g;
const RE_INTERNAL_FRAME =
  /^\s*(?:at\s+.*(?:\(node:internal\/|node_modules[\\/]|internal\/modules\/)|File\s+"[^"]*(?:site-packages|dist-packages)[^"]*")/;
const RE_TS_ERR = /^(.+?)\(\d+,\d+\):\s*error\s+(TS\d+):\s*(.+)$/;

export function foldBlobsAndCascades(text: string): { text: string; applied: string[] } {
  if (!text || text.length < 300) return { text, applied: [] };
  const applied: string[] = [];
  let cur = text;

  const afterDataUri = cur.replace(RE_DATA_URI, (m, mime) => `[data:${mime};base64 omitted (${m.length} chars)]`);
  if (afterDataUri.length < cur.length) {
    cur = afterDataUri;
    applied.push('data-uri');
  }

  const afterSvg = cur.replace(RE_SVG_PATH, (_m, p1, d, p3) => `${p1}[svg path omitted (${d.length} chars)]${p3}`);
  if (afterSvg.length < cur.length) {
    cur = afterSvg;
    applied.push('svg-path');
  }

  const afterBlob = cur.replace(RE_LONG_BLOB, (m) => `[blob omitted (${m.length} chars)]`);
  if (afterBlob.length < cur.length) {
    cur = afterBlob;
    applied.push('blob');
  }

  // Collapse consecutive internal/vendor stack frames + repeated TS error codes
  const lines = cur.split('\n');
  const out: string[] = [];
  let internalStreak = 0;
  let collapsedInternal = false;

  const tsGroups = new Map<string, { firstLine: string; files: Set<string>; count: number }>();
  for (const l of lines) {
    const m = RE_TS_ERR.exec(l.trim());
    if (m) {
      const code = m[2];
      const msg = m[3].replace(/'[^']+'/g, "'…'");
      const sig = `${code}:${msg}`;
      const g = tsGroups.get(sig) || { firstLine: l, files: new Set<string>(), count: 0 };
      g.count++;
      g.files.add(m[1].trim());
      tsGroups.set(sig, g);
    }
  }
  const emittedTsSigs = new Set<string>();
  let collapsedTs = false;

  const flushInternal = () => {
    if (internalStreak > 1) {
      out.push(`    ... (+${internalStreak} internal/vendor frames omitted)`);
      collapsedInternal = true;
    } else if (internalStreak === 1) {
      // keep single frame as-is via previous push
    }
    internalStreak = 0;
  };

  let lastSingleInternal = '';
  for (const l of lines) {
    if (RE_INTERNAL_FRAME.test(l)) {
      if (internalStreak === 0) lastSingleInternal = l;
      internalStreak++;
      continue;
    }
    if (internalStreak === 1) {
      out.push(lastSingleInternal);
      internalStreak = 0;
    } else if (internalStreak > 1) {
      flushInternal();
    }

    const m = RE_TS_ERR.exec(l.trim());
    if (m) {
      const sig = `${m[2]}:${m[3].replace(/'[^']+'/g, "'…'")}`;
      const g = tsGroups.get(sig);
      if (g && g.count >= 4) {
        if (!emittedTsSigs.has(sig)) {
          emittedTsSigs.add(sig);
          out.push(g.firstLine);
          const sampleFiles = [...g.files].slice(0, 5).join(', ');
          const extra = g.files.size > 5 ? `, +${g.files.size - 5} more` : '';
          out.push(`  ... (+${g.count - 1} similar ${m[2]} errors across ${g.files.size} file(s): ${sampleFiles}${extra})`);
          collapsedTs = true;
        }
        continue;
      }
    }

    out.push(l);
  }
  if (internalStreak === 1) out.push(lastSingleInternal);
  else if (internalStreak > 1) flushInternal();

  if (collapsedInternal) applied.push('stack-frames');
  if (collapsedTs) applied.push('ts-cascade');

  const joined = out.join('\n');
  return joined.length < text.length ? { text: joined, applied } : { text, applied: [] };
}

// ---------------------------------------------------------------------------
// Test-Run Failure Delta (Diff-Only Repeated Test Runs)
// ---------------------------------------------------------------------------

interface TestRunSnapshot {
  failures: Map<string, string>;
  exitCode: number | null;
}

const _testRunCache = new Map<string, TestRunSnapshot>();

export function resetNovelCaches(): void {
  _testRunCache.clear();
}

const RE_TEST_CMD = /\b(?:npm\s+(?:run\s+)?test|pnpm\s+test|yarn\s+test|vitest|jest|mocha|pytest|cargo\s+test|go\s+test|node\s+.*--test)\b/i;

export function extractTestFailures(output: string): Map<string, string> {
  const failures = new Map<string, string>();
  const lines = output.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    let name: string | null = null;

    let m = /^[✖✕×●]\s+(.+?)(?:\s+\(\d+(?:\.\d+)?ms\))?$/.exec(l);
    if (m) name = m[1].trim();
    else if ((m = /^FAILED\s+(\S+)/.exec(l))) name = m[1].trim();
    else if ((m = /^test\s+(\S+)\s+\.\.\.\s+FAILED/.exec(l))) name = m[1].trim();
    else if ((m = /^---\s+FAIL:\s+(\S+)/.exec(l))) name = m[1].trim();

    if (name && !/^failing tests:?$/i.test(name)) {
      const snipLines: string[] = [];
      for (let k = i + 1; k < Math.min(lines.length, i + 4); k++) {
        const rawLine = lines[k];
        const s = rawLine.trim();
        if (!s) continue;
        if (!/^\s/.test(rawLine) || /^(?:[✔✓✖✕×●]\s+|FAILED\s+|---\s+FAIL:|test\s+\S+\s+\.\.\.\s+(?:FAILED|ok))/.test(s)) break;
        snipLines.push(s);
      }
      const snippet = snipLines.join(' | ').slice(0, 160);
      if (!failures.has(name) || (!failures.get(name) && snippet)) {
        failures.set(name, snippet);
      }
    }
  }
  return failures;
}

export function computeTestFailureDelta(
  cacheKey: string,
  command: string,
  output: string,
  exitCode: number | null,
): string | null {
  if (!RE_TEST_CMD.test(command)) return null;
  const currFailures = extractTestFailures(output);
  const prev = _testRunCache.get(cacheKey);
  _testRunCache.set(cacheKey, { failures: currFailures, exitCode });
  if (_testRunCache.size > 64) {
    const first = _testRunCache.keys().next();
    if (!first.done) _testRunCache.delete(first.value);
  }

  if (!prev || prev.failures.size === 0) return null;

  const fixed: string[] = [];
  const stillSame: string[] = [];
  const stillChanged: Array<[string, string]> = [];
  const newlyFailed: Array<[string, string]> = [];

  for (const [name, prevErr] of prev.failures.entries()) {
    if (!currFailures.has(name)) {
      fixed.push(name);
    } else {
      const currErr = currFailures.get(name) || '';
      if (currErr === prevErr) stillSame.push(name);
      else stillChanged.push([name, currErr]);
    }
  }
  for (const [name, currErr] of currFailures.entries()) {
    if (!prev.failures.has(name)) newlyFailed.push([name, currErr]);
  }

  if (output.length < 300 && currFailures.size > 0) return null;

  const summaryParts: string[] = [];
  if (fixed.length) summaryParts.push(`FIXED (${fixed.length}): ${fixed.slice(0, 8).join(', ')}`);
  if (stillSame.length) summaryParts.push(`STILL FAILING (${stillSame.length}, unchanged): ${stillSame.slice(0, 8).join(', ')}`);
  if (stillChanged.length) summaryParts.push(`CHANGED (${stillChanged.length}): ${stillChanged.map(([n]) => n).slice(0, 6).join(', ')}`);
  if (newlyFailed.length) summaryParts.push(`NEW (${newlyFailed.length}): ${newlyFailed.map(([n]) => n).slice(0, 6).join(', ')}`);
  if (!summaryParts.length) return null;

  const lines: string[] = [`[Test Delta] ${summaryParts.join(' | ')}`];
  for (const [name, err] of [...newlyFailed, ...stillChanged].slice(0, 6)) {
    if (err) lines.push(`  ${name}: ${err}`);
  }
  const res = lines.join('\n');
  return res.length < output.length ? res : null;
}
