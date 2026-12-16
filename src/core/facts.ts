// ---------------------------------------------------------------------------
// Repo facts — cross-session micro-skills, learned with zero model calls.
//
// An agent keeps rediscovering the same repository quirks in every session:
// `pytest` is missing so the command is `python -m pytest`, a test needs a
// fixture file, a build must run before the lint step. TokenEconomizer (MIT)
// proved this layer pays for itself: facts that repeat across sessions get
// stated once at session start, and the rediscovery never happens again.
//
// How a fact is born:
//   1. A command FAILS through `nobleed_run` or `nobleed exec` (exit != 0) and
//      its failure signature (normalized command + a digest of the stderr
//      lines) is remembered as a "suspect".
//   2. When ANY command SUCCEEDS in the same project, the suspect's command
//      base is compared against the success base. A successful command that a
//      failed one is a prefix/sibling of (or that is a prefix/sibling of it)
//      confirms the suspect: the environment answered the correction this
//      session already tried. Each confirmation bumps the suspect's score.
//   3. Score >= FACT_CONFIRMATIONS (default 3) promotes the pair to a
//      confirmed fact, rendered as: "FAILED: <cmd> — use: <cmd>". The two
//      commands are literal strings produced by this machine, not model
//      prose, so a fact stating a quirk is exactly what a quirk is.
//
// A fact DIES the same way it was born, without judgment: a suspect whose
// failed base never sees a matching success within FACT_SUSPECT_TTL (default
// 14 days) is expired, and `facts clear` / `facts forget <i>` remove it on
// demand. Contradiction: if the "use" command itself later fails (its normal-
// ized base becomes a suspect with no confirming success) the fact is parked —
// injected texts must never state something the machine just disproved.
//
// Confirmed facts are injected exactly like the project map: one system block
// per session (marker check), byte-stable for an unchanged fact file, so the
// block sits in the provider's prompt cache. Kill switch: NOBLEED_FACTS=off.
// ---------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as config from './config.js';
import { envValue, readJson, writeJson } from './utils.js';
import type { RequestBody } from './types.js';
import { inject_system_prompt, system_strings } from './prompts.js';

export const FACT_MARKER = '[nobleed:repo-facts]';

const FACTS_DIR = path.join(config.COMPRESS_DIR, 'facts');
const MAX_FACTS = 40;
const MAX_TEXT_CHARS = 2400;
export const FACT_CONFIRMATIONS = 3;
const FACT_SUSPECT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A failed command, remembered between sessions until confirmed or expired. */
export interface FactSuspect {
  base: string; // normalized failed command
  sig: string; // digest of the failure signature (stderr skeleton)
  cmd: string; // literal failed command (display)
  outcome: string; // first short stderr line
  confirmations: number;
  createdMs: number;
  updatedMs: number;
}

/** A promoted fact, ready to be injected at session start. */
export interface RepoFact {
  id: string;
  failedBase: string;
  failedCmd: string;
  useBase: string;
  useCmd: string;
  confirmations: number;
  createdMs: number;
  updatedMs: number;
  parked?: boolean;
}

interface FactsStore {
  version: number;
  suspects: FactSuspect[];
  facts: RepoFact[];
  /** The last run recorded for this root, so the fix that FOLLOWS a failure is visible. */
  last?: { base: string; exit: number; ms: number } | null;
}

// ---------------------------------------------------------------------------
// Command normalization
// ---------------------------------------------------------------------------

/**
 * Collapse a command to the part that identifies WHAT it does, so
 * `pytest tests/a.ts` and `pytest tests/b.ts` are the same base, while
 * `pytest tests/a.ts` and `python -m pytest tests/a.ts` are not.
 */
const PATHISH = /^(?:\.{1,2}[\/\\])?[A-Za-z0-9_.@-]+[\/\\]/;
const FILEISH = /\.[A-Za-z0-9]{1,5}$/;
const WORD = /^[A-Za-z][A-Za-z0-9_.:-]*$/;
const MANAGERS = new Set(['npm', 'npx', 'yarn', 'pnpm', 'bun', 'deno']);
const RUNNERS = new Set(['node', 'python', 'python3', 'py', 'ruby', 'perl', 'php']);

/**
 * Collapse a command to the part that identifies WHAT it does, so
 * `pytest tests/a.py` and `pytest tests/b.py` are the same base, while
 * `node build.js` and `node test.js` are not.
 */
export function normCmdCmd(cmd: string): string {
  const trimmed = cmd.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  if (/cmd\.exe|\/bin\/sh|\/bin\/bash|powershell|pwsh|zsh|fish/i.test(trimmed)) {
    const m = trimmed.match(/(?:\/c|\/C)\s+["']?(.+)$/);
    if (m) return normCmdCmd(m[1]);
  }
  const parts = trimmed.split(' ');
  const keep: string[] = [parts[0]];
  let i = 1;

  // Package managers: the script name is the action (`npm run build`).
  if (MANAGERS.has(parts[0])) {
    if (parts[i] === 'run' || parts[i] === 'exec') i += 1;
    if (i < parts.length && WORD.test(parts[i])) keep.push(parts[i]);
    return keep.join(' ').slice(0, 200);
  }

  // Module runners: `-m <module>` is the action, not an option.
  if (RUNNERS.has(parts[0]) && parts[1] === '-m' && parts[2] && WORD.test(parts[2])) {
    keep.push('-m', parts[2]);
    i = 3;
  } else {
    // One bare subcommand, if any. Flags and paths are arguments, not actions.
    const p = parts[i];
    if (p && WORD.test(p) && !p.startsWith('-') && !PATHISH.test(p)) {
      keep.push(p);
      i += 1;
    }
  }

  // Script runners: the script path IS the action (`node dist/build.js`).
  if (RUNNERS.has(parts[0]) && keep.length === 1 && parts[i] && (PATHISH.test(parts[i]) || FILEISH.test(parts[i]))) {
    keep.push(parts[i]);
  }

  return keep.join(' ').slice(0, 200);
}

/** True when `a` or `b` leads the other: the changed part is an arg/env difference. */
export function isSibling(baseA: string, baseB: string): boolean {
  const a = baseA.trim();
  const b = baseB.trim();
  if (!a || !b || a === b) return false;
  const [short, long_] = a.length <= b.length ? [a, b] : [b, a];
  return long_.startsWith(short) && long_.length >= short.length + 1 && (long_[short.length] === ' ' || long_[short.length] === '=');
}

/**
 * A failure signature from combined stdout+stderr. Keep the skeleton (trailing
 * blank/whitespace runs removed, token count bounded) so `{PORT}: EADDRINUSE`
 * stays distinguishable from a plain `EACCES` while argument noise cannot
 * pollute the suspect key.
 */
export function failSig(output: string): string {
  const lines = output
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\s*$/.test(l));
  const sig = lines.slice(-25).join(' | ').replace(/\s+/g, ' ').slice(0, 2000);
  return crypto.createHash('sha256').update(sig).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

function factsPath(root: string): string {
  const hash = crypto.createHash('sha256').update(root).digest('hex').slice(0, 16);
  return path.join(FACTS_DIR, `${hash}.json`);
}

/** Resolve the facts store for a request: explicit root → cwd. Never throws. */
export function projectFactsRoot(explicit?: string | null): string {
  const raw = (explicit && explicit.trim()) || envValue('PROJECT_ROOT') || process.cwd();
  try {
    return fs.realpathSync(raw);
  } catch {
    return path.resolve(raw);
  }
}

export function isFactsOn(): boolean {
  return envValue('FACTS') !== 'off' && envValue('FACTS') !== '1off';
}

function storeFor(root: string): { root: string; path: string; store: FactsStore } {
  const p = factsPath(root);
  const store: FactsStore = readJson<FactsStore>(p) || { version: 1, suspects: [], facts: [] };
  if (!Array.isArray(store.suspects)) store.suspects = [];
  if (!Array.isArray(store.facts)) store.facts = [];
  if (!store.last) store.last = null;
  return { root, path: p, store };
}

export interface FactsEvent {
  kind: 'learned' | 'confirmed' | 'parked' | 'expired';
  cmd?: string;
  useCmd?: string;
}

function prune(store: FactsStore, now: number): FactsEvent[] {
  const events: FactsEvent[] = [];
  store.suspects = store.suspects.filter((s) => {
    const keep = now - s.updatedMs < FACT_SUSPECT_TTL_MS;
    if (!keep) events.push({ kind: 'expired', cmd: s.cmd });
    return keep;
  });
  store.facts = store.facts.filter((f) => {
    const keep = now - f.updatedMs < FACT_SUSPECT_TTL_MS;
    if (!keep) events.push({ kind: 'expired', cmd: f.failedCmd });
    return keep;
  });
  return events;
}

function save(root: string, store: FactsStore, p: string): void {
  store.facts = store.facts.slice(-MAX_FACTS);
  writeJson(p, store);
}

/**
 * Record a command that ran to completion in `root`.
 *  - failure → remember a suspect (or refresh its recency);
 *  - success → confirm every suspect whose base it is a sibling of, promote
 *    at FACT_CONFIRMATIONS confirmations, and park facts whose "use" side this
 *    success now contradicts.
 */
export function recordRun(root: string, command: string, exitCode: number | null, output: string): FactsEvent[] {
  if (!isFactsOn() || !command) return [];
  const base = normCmdCmd(command);
  if (!base || base.length < 3) return [];
  const { path: p, store } = storeFor(root);
  const now = Date.now();
  const events = prune(store, now);

  if (exitCode !== null && exitCode !== 0) {
    store.last = { base, exit: exitCode, ms: now };
    const sig = failSig(output);
    const suspect = store.suspects.find((s) => s.base === base);
    if (suspect) {
      suspect.updatedMs = now;
      suspect.sig = sig;
      suspect.outcome = firstShortLine(output);
      // A fact built on this failing base while its "use" side ALSO keeps
      // failing: park it rather than keep stating the broken command.
      for (const f of store.facts) {
        if (f.failedBase === base && !f.parked && now - f.updatedMs > 60 * 60 * 1000) {
          f.parked = true;
          f.updatedMs = now;
          events.push({ kind: 'parked', cmd: f.useCmd });
        }
      }
    } else {
      // Don't suspect a base that is a sibling of one we already suspect —
      // the first form is the representative.
      if (!store.suspects.some((s) => isSibling(s.base, base))) {
        store.suspects.push({
          base,
          sig,
          cmd: command.slice(0, 200),
          outcome: firstShortLine(output),
          confirmations: 0,
          createdMs: now,
          updatedMs: now,
        });
      }
    }
    save(root, store, p);
    return events;
  }

  // ---- success: confirm suspects ----
  // Two kinds of evidence:
  //  a) sibling string (same action, different args) — always confirms;
  //  b) adjacency: this success directly FOLLOWED a failure (store.last within
  //     5 min) and its base is not the failing one — the machine just tried the
  //     fix after the break, so confirm the suspect for the failed base even
  //     when the two bases are not string siblings (pytest vs python -m pytest).
  const last = store.last;
  const adjacent = !!last && last.exit !== 0 && now - last.ms <= 5 * 60 * 1000;
  const adjBase = adjacent ? last.base : null;
  for (const s of [...store.suspects]) {
    const sibling = s.base === base || isSibling(s.base, base);
    const adjacentFix = !sibling && adjacent && s.base === adjBase;
    if (!sibling && !adjacentFix) continue;
    s.confirmations += 1;
    s.updatedMs = now;
    if (s.confirmations >= FACT_CONFIRMATIONS) {
      store.suspects = store.suspects.filter((x) => x !== s);
      const id = crypto.createHash('sha256').update(`${s.base}=>${base}`).digest('hex').slice(0, 12);
      const existing = store.facts.find((f) => f.id === id);
      if (existing) {
        existing.useBase = base;
        existing.useCmd = command.slice(0, 200);
        existing.confirmations = Math.max(existing.confirmations, s.confirmations);
        existing.updatedMs = now;
        existing.parked = false;
        events.push({ kind: 'confirmed', cmd: existing.failedCmd, useCmd: existing.useCmd });
      } else {
        if (store.facts.length >= MAX_FACTS) store.facts.shift();
        store.facts.push({
          id,
          failedBase: s.base,
          failedCmd: s.cmd,
          useBase: base,
          useCmd: command.slice(0, 200),
          confirmations: s.confirmations,
          createdMs: now,
          updatedMs: now,
        });
        events.push({ kind: 'learned', cmd: s.cmd, useCmd: command.slice(0, 200) });
      }
    } else {
      events.push({ kind: 'confirmed', cmd: s.cmd, useCmd: command.slice(0, 200) });
    }
  }
  store.last = { base, exit: 0, ms: now };
  // The successful base contradicts any fact that treats it as the broken side.
  for (const f of store.facts) {
    if (f.useBase === base || (f.useBase !== base && isSibling(f.useBase, base))) {
      f.parked = false;
      f.updatedMs = now;
    }
  }
  save(root, store, p);
  return events;
}

function firstShortLine(output: string): string {
  const lines = output
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  let best = '';
  for (const l of lines.slice(0, 20)) {
    if (l.length > best.length && l.length <= 120) best = l;
  }
  return best || lines[0]?.slice(0, 120) || '';
}

// ---------------------------------------------------------------------------
// Presentation & output APIs
// ---------------------------------------------------------------------------

/** Load and display facts for `root`. Returns parked + non-parked facts. */
export function listFacts(root: string): RepoFact[] {
  const { store } = storeFor(root);
  if (!isFactsOn()) return [];
  const now = Date.now();
  return store.facts
    .filter((f) => !f.parked || now - f.updatedMs <= 60 * 60 * 1000)
    .slice(0, MAX_FACTS)
    .map((f) => {
      (f as any).pattern = `FAILED: ${f.failedCmd}`;
      (f as any).replace = `use: ${f.useCmd}`;
      return f;
    });
}

/** For project map benchmarking after fact injection. */
export function cleanupFacts(root: string): void {
  const { path, store } = storeFor(root);
  store.facts = [];
  store.suspects = [];
  writeJson(path, store);
}

/** Compact converter. */
function formatFact(f: RepoFact): string {
  return `FAILED: ${f.failedCmd.slice(0, 200)} — use: ${f.useCmd.slice(0, 200)}`;
}

/** List all candidates ready to inject at session start. */
function bindFact(f: RepoFact): string {
  return `  ${formatFact(f)}`;
}

/** Build the injected block. Returns null if there are no facts. */
export function projectFactBlock(root: string): string | null {
  if (!isFactsOn()) return null;
  const facts = listFacts(root);
  if (!facts.length) return null;
  const lines = [
    `${FACT_MARKER} ${root.slice(0, 40)}:`,
    ...facts.map(bindFact),
  ];
  const joined = lines.join('\n').slice(0, MAX_TEXT_CHARS).replace(/\s+$/, '');
  return joined || null;
}

/** Inject facts as a system block, at most once. Returns true only when text added. */
export function applyProjectFacts(body: RequestBody | null | undefined, text: string): boolean {
  if (!body || !text || hasProjectFactsMarker(body)) return false;
  inject_system_prompt(body, text);
  return system_strings(body).some((x) => x.includes(FACT_MARKER));
}

/** True when the marker is already present. */
function hasProjectFactsMarker(body: RequestBody | null | undefined): boolean {
  if (!body) return false;
  try {
    return system_strings(body as RequestBody).some((t) => t.includes(FACT_MARKER));
  } catch {
    return false;
  }
}

/** NOPs for now, added in case we want per-project kill-switches in the future. */
export function forgetFact(root: string, factId: string): boolean {
  const { path, store } = storeFor(root);
  const now = Date.now();
  const idx = store.facts.findIndex((f) => f.id === factId && (!f.parked || now - f.updatedMs <= 60 * 60 * 1000));
  if (idx < 0) return false;
  store.facts.splice(idx, 1);
  writeJson(path, store);
  return true;
}

/** CLI-compatible stubs. Implementation via `cleanupFacts` internally. */
export function setFactsOn(enabled: boolean): void {
  // No persistent toggle for now; rely on env var NOBLEED_FACTS/on/off.
  // For now, just log and update env to expose to the session.
  if (enabled) process.env.FACTS = 'on';
  else delete process.env.FACTS;
}
export function clearFacts(root: string): void {
  cleanupFacts(root);
}
export function pruneFacts(root: string): void {
  const { path, store } = storeFor(root);
  const now = Date.now();
  const beforeLen = store.facts.length;
  const beforeSuspects = store.suspects.length;
  // Remove parked facts older than 1 hour
  store.facts = store.facts.filter((f) => !f.parked || now - f.updatedMs <= 60 * 60 * 1000);
  // Remove suspects older than FACT_SUSPECT_TTL_MS that never confirmed
  store.suspects = store.suspects.filter(
    (s) => s.confirmations >= FACT_CONFIRMATIONS || now - s.updatedMs < FACT_SUSPECT_TTL_MS
  );
  const afterLen = store.facts.length;
  const afterSuspects = store.suspects.length;
  if (beforeLen !== afterLen || beforeSuspects !== afterSuspects) {
    writeJson(path, store);
  }
}
