// Published copy of scripts/off-catalog-import.ts from Slop Check's private repository.
// The whole file, unchanged.
// Generated, not edited by hand. Comments may mention planning notes that aren't published.

/**
 * OFF catalogue importer (plans/c4-importer.md §5; step 4g).
 *
 *   npm run catalog:import -- [--mode auto|full|delta|check] [--dry-run] [--source <file>]
 *                             [--max-bytes <n>] [--delta-file <name>] [--snapshot <out>] [--tmp-dir <dir>]
 *                             [--max-age-days <n>]
 *
 * - auto (default): planRun → full, deltas or noop. full: forced. delta: deltas
 *   only; exits 2 if planRun says full, so the workflow can switch.
 * - --dry-run: download, parse, map, count, spool and report. Opens NO database
 *   connection and never reads CATALOG_DB_URL.
 * - --source: a local .jsonl / .jsonl.gz (full) or one delta .json.gz instead of
 *   downloading. --max-bytes: a range sample of the full export (dry run only).
 * - --snapshot <out>: AU, US, GB and FR rows to a gzip JSONL file (C6). No DB.
 *   Written only after a whole, clean download (one full retry).
 * - Staleness (c5-workflow.md §4.2): after a DB run's own work succeeds, it
 *   reads the state and exits 1 (`catalog_stale`) if the last ok import is
 *   over --max-age-days old (default 3). `--mode check` does only that: the
 *   watchdog (off-catalog-watchdog.yml, --max-age-days 2).
 *
 * The full export is streamed (never on disk): kept rows go to a spool file,
 * newest per code wins, and nothing reaches the database until the stream has
 * ended cleanly (one retry from the start). Deltas are downloaded and applied
 * one file at a time, oldest first. Every OFF request carries the
 * SlopCheck-catalog User-Agent with OFF_CONTACT; one request at a time.
 *
 * Secrets: only CATALOG_DB_URL, only in DB modes, never printed (offCatalogDb).
 */

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, mkdtempSync, openSync, closeSync, renameSync, rmSync, statSync, statfsSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { constants as zc, createGunzip, createGzip } from 'node:zlib';

import { OFF_CONTACT } from '../supabase/functions/_shared/offContact.ts';
import { CATALOG_COUNTRIES, OFF_DELTA_INDEX_URL, OFF_FULL_EXPORT_URL } from '../supabase/functions/_shared/offCatalogConfig.ts';
import {
  catalogPrefilter,
  DedupeIndex,
  encodeCopyRow,
  FieldContract,
  LineSplitter,
  mapRecord,
  MAX_LINE_BYTES,
  parseDeltaIndex,
  parseLine,
  planRun,
  RunTally,
  type CatalogRow,
  type ImportState,
  type MapContext,
  type RunPlan,
} from './offCatalogCore.ts';
import * as realDb from './offCatalogDb.ts';
import { checkCatalogDbUrl, redact, type Sql } from './offCatalogDb.ts';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const UA = `SlopCheck-catalog/1.0 (${OFF_CONTACT})`;
export const DELTA_BASE_URL = OFF_DELTA_INDEX_URL.replace(/index\.txt$/, '');
/** §5.2 guards: over either → aborted_size (a country-scale decision, not something to stream past). */
export const MAX_KEPT_ROWS = 250_000;
export const MAX_SPOOL_BYTES = 2 * 1024 ** 3;
/** The free-disk check before the full stream needs 2 × this. Taken as the spool's hard cap: the most it can reach. */
export const SPOOL_ESTIMATE_BYTES = MAX_SPOOL_BYTES;
export const FULL_ATTEMPTS = 2;
export const DOWNLOAD_ATTEMPTS = 3;
export const RETRY_DELAY_MS = 30_000;
/**
 * off-catalog.yml's timeout-minutes (c5-workflow.md §3.0 item 4); a test keeps
 * the two equal. Breakdown, from C5a run 1 (T = 9.7 min per attempt):
 * 2 attempts (19.5) + runner variance, another 2 × T (19.5) + the allowance
 * below (22) + setup (3) = 64 → 70.
 */
export const FULL_JOB_TIMEOUT_MIN = 70;
/** DB work a dry run can't measure (minutes), checked against C5c's real run. */
export const DB_ALLOWANCE_MIN = { copy: 10, swap: 2, postSwapDeltas: 10 } as const;
export const SETUP_MIN = 3;
/** The variance margin: each attempt is budgeted at this × the measured time. */
export const VARIANCE_FACTOR = 2;
/** A DB run fails when the last ok import is older than this (§4.2). The watchdog passes 2. */
export const STALE_AFTER_DAYS = 3;
/** catalogue plan §5.2. */
export const SNAPSHOT_COUNTRIES = ['en:australia', 'en:united-states', 'en:united-kingdom', 'en:france'] as const;
/** Free disk a snapshot needs: about twice the largest size expected (0.6–0.9 GB). */
export const SNAPSHOT_DISK_BYTES = 2 * 1024 ** 3;
const MB = 1024 * 1024;
const PROGRESS_MS = 30_000;

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

export interface Options {
  mode: 'auto' | 'full' | 'delta' | 'check';
  dryRun: boolean;
  snapshot: string | null;
  source: string | null;
  maxBytes: number | null;
  deltaFile: string | null;
  tmpDir: string | null;
  maxAgeDays: number;
}

export function parseArgs(argv: string[]): { ok: true; opts: Options } | { ok: false; error: string } {
  const o: Options = { mode: 'auto', dryRun: false, snapshot: null, source: null, maxBytes: null, deltaFile: null, tmpDir: null, maxAgeDays: STALE_AFTER_DAYS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      return v;
    };
    try {
      if (a === '--dry-run') o.dryRun = true;
      else if (a === '--mode') {
        const m = val();
        if (m !== 'auto' && m !== 'full' && m !== 'delta' && m !== 'check') return { ok: false, error: `unknown mode ${m}` };
        o.mode = m;
      } else if (a === '--snapshot') o.snapshot = val();
      else if (a === '--source') o.source = val();
      else if (a === '--delta-file') o.deltaFile = val();
      else if (a === '--tmp-dir') o.tmpDir = val();
      else if (a === '--max-age-days') {
        const v = val();
        if (!/^\d+$/.test(v) || Number(v) <= 0) return { ok: false, error: '--max-age-days needs a positive integer' };
        o.maxAgeDays = Number(v);
      } else if (a === '--max-bytes') {
        const v = val();
        if (!/^\d+$/.test(v) || Number(v) <= 0) return { ok: false, error: '--max-bytes needs a positive integer' };
        o.maxBytes = Number(v);
      } else return { ok: false, error: `unknown argument ${a}` };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
  if (o.maxBytes !== null && !o.dryRun && !o.snapshot) return { ok: false, error: '--max-bytes is for --dry-run or --snapshot only' };
  if (o.mode === 'check' && (o.dryRun || o.snapshot || o.source)) return { ok: false, error: '--mode check reads the DB state only' };
  return { ok: true, opts: o };
}

// ---------------------------------------------------------------------------
// Dependencies (injected in tests)
// ---------------------------------------------------------------------------

export interface DbApi {
  connect(url: string): Sql;
  importState: typeof realDb.importState;
  begin: typeof realDb.begin;
  copyBatches: typeof realDb.copyBatches;
  swapFull: typeof realDb.swapFull;
  applyDelta: typeof realDb.applyDelta;
  abort: typeof realDb.abort;
}

export interface Deps {
  fetch: typeof fetch;
  /** Only CATALOG_DB_URL is ever read, and only in DB modes. */
  env: Record<string, string | undefined>;
  db: DbApi;
  log: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  freeBytes: (dir: string) => number;
  /** Tests only: the D5 first-load floor (default MIN_FIRST_LOAD_ROWS). Never set by the CLI. */
  minFirstLoad?: number;
  tmpRoot?: string;
}

export function defaultDeps(): Deps {
  return {
    fetch: globalThis.fetch,
    env: { CATALOG_DB_URL: process.env.CATALOG_DB_URL },
    db: { ...realDb, connect: (url) => realDb.connectCatalogDb(url) },
    log: (s) => console.log(s),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => new Date(),
    freeBytes: (dir) => {
      const s = statfsSync(dir);
      return Number(s.bavail) * Number(s.bsize);
    },
  };
}

// ---------------------------------------------------------------------------
// Measurement
// ---------------------------------------------------------------------------

class Meter {
  peakDisk = 0;
  disk(bytes: number) {
    if (bytes > this.peakDisk) this.peakDisk = bytes;
  }
}
const peakRssMB = () => Math.round(process.resourceUsage().maxRSS / 1024);
const mbps = (bytes: number, sec: number) => (sec > 0 ? Math.round((bytes / MB / sec) * 100) / 100 : null);

// ---------------------------------------------------------------------------
// Full export: stream → spool
// ---------------------------------------------------------------------------

export interface FullScan {
  tally: RunTally;
  contract: FieldContract;
  winners: DedupeIndex<{ offset: number; length: number }>;
  linesRead: number;
  overlong: number;
  bytesIn: number;
  longestLine: number;
  spoolBytes: number;
  sizeExceeded: string | null;
  lastLineOk: boolean;
  streamError: string | null;
}

/**
 * Decompressed bytes → spool. The first 1,000 lines are parsed for the field
 * contract; then only lines passing the raw-byte prefilter are parsed and
 * mapped. Kept rows are appended to the spool as encoded COPY lines; memory
 * holds only the newest-wins index. `partial` (a range sample) drops the cut
 * last line. Never throws: a source error comes back in streamError.
 */
export async function scanFull(
  source: AsyncIterable<Buffer>,
  opts: { spoolPath: string; ctx: MapContext; maxLineBytes?: number; maxKept?: number; maxSpool?: number; partial?: boolean; progress?: (s: string) => void },
): Promise<FullScan> {
  const sp = new LineSplitter(opts.maxLineBytes ?? MAX_LINE_BYTES);
  const tally = new RunTally();
  const contract = new FieldContract();
  const winners = new DedupeIndex<{ offset: number; length: number }>();
  const pre = catalogPrefilter(opts.ctx.countries ?? CATALOG_COUNTRIES);
  const maxKept = opts.maxKept ?? MAX_KEPT_ROWS;
  const maxSpool = opts.maxSpool ?? MAX_SPOOL_BYTES;
  const fd = openSync(opts.spoolPath, 'w');
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let spoolBytes = 0;
  const flush = () => {
    if (pendingBytes) writeSync(fd, Buffer.concat(pending, pendingBytes));
    pending = [];
    pendingBytes = 0;
  };
  let lines = 0;
  let bytesIn = 0;
  let longest = 0;
  let lastLine: Buffer | null = null;
  let sizeExceeded: string | null = null;
  let streamError: string | null = null;
  let lastProgress = performance.now();

  const handle = (line: Buffer) => {
    lines++;
    if (line.length > longest) longest = line.length;
    lastLine = line;
    let parsed: ReturnType<typeof parseLine> | null = null;
    if (!contract.done) {
      parsed = parseLine(line);
      if (parsed.ok) contract.observe(parsed.value);
    }
    if (!pre(line)) return;
    parsed ??= parseLine(line);
    if (!parsed.ok) {
      tally.unparseable();
      return;
    }
    const r = mapRecord(parsed.value, opts.ctx);
    tally.observe(r);
    if (r.kind !== 'keep') return;
    const enc = Buffer.from(encodeCopyRow(r.row, 'full'));
    winners.offer(r.row.code, parsed.value.last_modified_t, { offset: spoolBytes, length: enc.length });
    pending.push(enc);
    pendingBytes += enc.length;
    spoolBytes += enc.length;
    if (pendingBytes > MB) flush();
    if (winners.size > maxKept) sizeExceeded = `kept rows ${winners.size} > ${maxKept}`;
    else if (spoolBytes > maxSpool) sizeExceeded = `spool ${spoolBytes} bytes > ${maxSpool}`;
  };

  try {
    outer: for await (const chunk of source) {
      bytesIn += chunk.length;
      for (const l of sp.push(chunk)) {
        handle(l);
        if (sizeExceeded) break outer;
      }
      if (opts.progress && performance.now() - lastProgress > PROGRESS_MS) {
        lastProgress = performance.now();
        opts.progress(`… ${(bytesIn / MB).toFixed(0)} MB decompressed, ${lines} lines, ${tally.summary().kept} AU kept, spool ${(spoolBytes / MB).toFixed(1)} MB, rss ${peakRssMB()} MB`);
      }
    }
    if (!sizeExceeded && !opts.partial) for (const l of sp.end()) handle(l);
  } catch (e) {
    streamError = (e as Error).message;
  } finally {
    flush();
    closeSync(fd);
  }
  tally.unparseable(sp.overlong);
  const last = lastLine as Buffer | null;
  return {
    tally,
    contract,
    winners,
    linesRead: lines + sp.overlong,
    overlong: sp.overlong,
    bytesIn,
    longestLine: longest,
    spoolBytes,
    sizeExceeded,
    lastLineOk: last === null ? true : parseLine(last).ok,
    streamError,
  };
}

/** The winning lines back from the spool, in spool order, as COPY lines. */
export async function* readSpoolWinners(path: string, winners: DedupeIndex<{ offset: number; length: number }>): AsyncGenerator<string> {
  const want = new Set<number>();
  for (const [, r] of winners.winners()) want.add(r.offset);
  const sp = new LineSplitter(Number.MAX_SAFE_INTEGER);
  let pos = 0;
  for await (const chunk of createReadStream(path)) {
    for (const l of sp.push(chunk as Buffer)) {
      if (want.has(pos)) yield l.toString('utf8') + '\n';
      pos += l.length + 1;
    }
  }
  for (const l of sp.end()) if (want.has(pos)) yield l.toString('utf8') + '\n';
}

interface FullStream {
  ok: boolean;
  reason: string | null;
  scan: FullScan | null;
  sourceFile: string;
  exportTime: Date | null;
  fileBytes: number | null;
  bytesReceived: number;
  range: boolean;
  wallSec: number;
  cpuSec: number;
}

/** Counts bytes through an async iterable. */
async function* counted(src: AsyncIterable<Uint8Array>, c: { n: number }): AsyncGenerator<Buffer> {
  for await (const chunk of src) {
    c.n += chunk.length;
    yield Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
}

/** gunzip as an async iterable of Buffers; errors (e.g. a truncated stream) surface in the iteration. */
function gunzipIter(src: AsyncIterable<Buffer>, partial: boolean): AsyncIterable<Buffer> {
  const gun = createGunzip(partial ? { finishFlush: zc.Z_SYNC_FLUSH } : {});
  const input = Readable.from(src);
  input.on('error', (e) => gun.destroy(e));
  input.pipe(gun);
  return gun as AsyncIterable<Buffer>;
}

interface OpenFull {
  ok: boolean;
  reason: string | null;
  iter: AsyncIterable<Buffer> | null;
  sourceFile: string;
  exportTime: Date | null;
  fileBytes: number | null;
  expected: number | null;
  received: { n: number };
  range: boolean;
}

/** The full export (or a local source), decompressed, with its metadata. One request. */
async function openFull(o: Options, deps: Deps): Promise<OpenFull> {
  const c = { n: 0 };
  const range = o.maxBytes !== null;
  if (o.source) {
    const st = statSync(o.source);
    const raw = counted(createReadStream(o.source, range ? { end: o.maxBytes! - 1 } : {}) as AsyncIterable<Buffer>, c);
    return { ok: true, reason: null, iter: o.source.endsWith('.gz') ? gunzipIter(raw, range) : raw, sourceFile: basename(o.source), exportTime: st.mtime, fileBytes: st.size, expected: range ? null : st.size, received: c, range };
  }
  const headers: Record<string, string> = { 'User-Agent': UA };
  if (range) headers.Range = `bytes=0-${o.maxBytes! - 1}`;
  const r = await deps.fetch(OFF_FULL_EXPORT_URL, { headers, redirect: 'follow' });
  const sourceFile = basename(new URL(OFF_FULL_EXPORT_URL).pathname);
  if (!r.ok || !r.body) return { ok: false, reason: `HTTP ${r.status}`, iter: null, sourceFile, exportTime: null, fileBytes: null, expected: null, received: c, range };
  const lm = r.headers.get('last-modified');
  const cl = r.headers.get('content-length');
  const expected = cl === null ? null : Number(cl);
  const total = /\/(\d+)$/.exec(r.headers.get('content-range') ?? '');
  return {
    ok: true,
    reason: null,
    iter: gunzipIter(counted(r.body as unknown as AsyncIterable<Uint8Array>, c), range),
    sourceFile,
    exportTime: lm ? new Date(lm) : null,
    fileBytes: total ? Number(total[1]) : expected,
    expected,
    received: c,
    range,
  };
}

async function streamFull(o: Options, deps: Deps, spoolPath: string): Promise<FullStream> {
  const t0 = performance.now();
  const cpu0 = process.cpuUsage();
  const f = await openFull(o, deps);
  if (!f.ok || !f.iter) return { ok: false, reason: f.reason, scan: null, sourceFile: f.sourceFile, exportTime: null, fileBytes: null, bytesReceived: 0, range: f.range, wallSec: 0, cpuSec: 0 };
  const ctx: MapContext = { mode: 'full', source: `full:${f.sourceFile}@${f.exportTime?.toISOString().slice(0, 10) ?? 'unknown'}`, nowSec: deps.now().getTime() / 1000 };
  const scan = await scanFull(f.iter, { spoolPath, ctx, partial: f.range, progress: deps.log });
  const wallSec = (performance.now() - t0) / 1000;
  const cu = process.cpuUsage(cpu0);
  const got = f.received.n;
  let reason: string | null = null;
  if (scan.sizeExceeded) reason = scan.sizeExceeded;
  else if (scan.streamError) reason = scan.streamError;
  else if (!f.range && f.expected === null) reason = 'no content-length';
  else if (!f.range && got !== f.expected) reason = `bytes ${got} ≠ content-length ${f.expected}`;
  else if (!f.range && !scan.lastLineOk) reason = 'last line does not parse';
  return { ok: reason === null, reason, scan, sourceFile: f.sourceFile, exportTime: f.exportTime, fileBytes: f.fileBytes, bytesReceived: got, range: f.range, wallSec, cpuSec: (cu.user + cu.system) / 1e6 };
}

function diskOk(deps: Deps, dir: string, need: number, what: string): string | null {
  const free = deps.freeBytes(dir);
  return free < need ? `free disk ${free} bytes < ${what} ${need} bytes in ${dir}` : null;
}

// ---------------------------------------------------------------------------
// Deltas: download → verify → rows
// ---------------------------------------------------------------------------

async function fetchText(deps: Deps, url: string): Promise<string> {
  let last = '';
  for (let a = 1; a <= DOWNLOAD_ATTEMPTS; a++) {
    try {
      const r = await deps.fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.text();
    } catch (e) {
      last = (e as Error).message;
      if (a < DOWNLOAD_ATTEMPTS) await deps.sleep(RETRY_DELAY_MS);
    }
  }
  deps.log(`index: fetch failed after ${DOWNLOAD_ATTEMPTS} attempts (${last}); treating it as empty`);
  return '';
}

async function verifyGzip(path: string): Promise<number> {
  let n = 0;
  for await (const chunk of gunzipIter(createReadStream(path) as AsyncIterable<Buffer>, false)) n += chunk.length;
  return n;
}

type Download = { ok: true; path: string; bytes: number; sec: number } | { ok: false; reason: string };

/** One delta file to `dir`, streamed; size = Content-Length and a clean gunzip, else retried (3 × 30 s). */
async function downloadDelta(name: string, deps: Deps, dir: string, meter: Meter): Promise<Download> {
  const path = join(dir, name);
  let last = '';
  for (let a = 1; a <= DOWNLOAD_ATTEMPTS; a++) {
    const t0 = performance.now();
    try {
      const r = await deps.fetch(DELTA_BASE_URL + name, { headers: { 'User-Agent': UA }, redirect: 'follow' });
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      const cl = r.headers.get('content-length');
      if (cl === null) throw new Error('no content-length');
      const expected = Number(cl);
      const low = diskOk(deps, dir, 2 * expected, '2 × file size');
      if (low) return { ok: false, reason: low };
      const c = { n: 0 };
      await pipeline(Readable.from(counted(r.body as unknown as AsyncIterable<Uint8Array>, c)), createWriteStream(path));
      meter.disk(c.n);
      if (c.n !== expected) throw new Error(`bytes ${c.n} ≠ content-length ${expected}`);
      await verifyGzip(path).catch((e: Error) => {
        throw new Error(`gzip: ${e.message}`);
      });
      return { ok: true, path, bytes: c.n, sec: (performance.now() - t0) / 1000 };
    } catch (e) {
      last = (e as Error).message;
      rmSync(path, { force: true });
      deps.log(`delta ${name}: attempt ${a} failed: ${redact(last)}`);
      if (a < DOWNLOAD_ATTEMPTS) await deps.sleep(RETRY_DELAY_MS);
    }
  }
  return { ok: false, reason: `download failed after ${DOWNLOAD_ATTEMPTS} attempts: ${last}` };
}

interface DeltaStats {
  lines: number;
  unparseable: number;
  bytes: number;
  loadBytes: number;
}

/** Every line of one delta file → keep rows and tombstones (counted in `tally` and `stats`). */
async function* deltaRows(path: string, ctx: MapContext, tally: RunTally, stats: DeltaStats): AsyncGenerator<CatalogRow> {
  const sp = new LineSplitter(MAX_LINE_BYTES);
  const one = (line: Buffer): CatalogRow | null => {
    stats.lines++;
    const p = parseLine(line);
    if (!p.ok) {
      tally.unparseable();
      stats.unparseable++;
      return null;
    }
    const r = mapRecord(p.value, ctx);
    tally.observe(r);
    if (r.kind === 'keep' || r.kind === 'tombstone') {
      stats.loadBytes += Buffer.byteLength(encodeCopyRow(r.row, 'delta'));
      return r.row;
    }
    return null;
  };
  for await (const chunk of gunzipIter(createReadStream(path) as AsyncIterable<Buffer>, false)) {
    stats.bytes += chunk.length;
    for (const l of sp.push(chunk)) {
      const row = one(l);
      if (row) yield row;
    }
  }
  for (const l of sp.end()) {
    const row = one(l);
    if (row) yield row;
  }
  stats.lines += sp.overlong;
  stats.unparseable += sp.overlong;
  tally.unparseable(sp.overlong);
}

const deltaCtx = (name: string, deps: Deps): MapContext => ({ mode: 'delta', source: `delta:${name}`, deltaFile: name, nowSec: deps.now().getTime() / 1000 });

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

/** Where this measurement ran, read at runtime (replaces C4's hardcoded "Mac-measured" label). */
export function host(env: Record<string, string | undefined> = process.env) {
  return {
    runner: env.GITHUB_ACTIONS === 'true' ? 'github-actions' : 'local',
    cpus: availableParallelism(),
    memMB: Math.round(totalmem() / MB),
    node: process.version,
  };
}

const r1 = (x: number) => Math.round(x * 10) / 10;

/** The full job's budget against FULL_JOB_TIMEOUT_MIN, from one measured (or scaled) attempt. */
export function budget(oneAttemptMin: number) {
  const allowanceMin = DB_ALLOWANCE_MIN.copy + DB_ALLOWANCE_MIN.swap + DB_ALLOWANCE_MIN.postSwapDeltas;
  const neededMin = FULL_ATTEMPTS * VARIANCE_FACTOR * oneAttemptMin + allowanceMin + SETUP_MIN;
  return {
    limitMin: FULL_JOB_TIMEOUT_MIN,
    attemptsMin: r1(FULL_ATTEMPTS * oneAttemptMin),
    varianceMarginMin: r1(FULL_ATTEMPTS * (VARIANCE_FACTOR - 1) * oneAttemptMin),
    allowanceMin: { ...DB_ALLOWANCE_MIN, total: allowanceMin },
    setupMin: SETUP_MIN,
    neededMin: r1(neededMin),
    headroomMin: r1(FULL_JOB_TIMEOUT_MIN - neededMin),
    fits: neededMin <= FULL_JOB_TIMEOUT_MIN,
  };
}

function projection(s: FullStream) {
  if (!s.scan || !s.fileBytes || s.bytesReceived === 0) return null;
  const scale = s.fileBytes / s.bytesReceived;
  const oneMin = (s.wallSec * scale) / 60;
  const cpuOneMin = (s.cpuSec * scale) / 60;
  return {
    scaledFrom: s.range ? `${s.bytesReceived} of ${s.fileBytes} bytes` : 'the whole file',
    oneAttemptMin: r1(oneMin),
    cpuBoundOneAttemptMin: r1(cpuOneMin),
    twoAttemptsMin: r1(2 * oneMin),
    budget: budget(oneMin),
  };
}

function fullReport(o: Options, s: FullStream, meter: Meter, rowsToWrite: number | null, deps: Deps, dir: string) {
  const scan = s.scan!;
  return {
    mode: 'full',
    dryRun: o.dryRun,
    source: o.source ? 'local file' : OFF_FULL_EXPORT_URL,
    sourceFile: s.sourceFile,
    exportTime: s.exportTime?.toISOString() ?? null,
    fileBytes: s.fileBytes,
    bytesReceived: s.bytesReceived,
    range: s.range,
    cleanEnd: s.ok && !s.range,
    cleanReason: s.range ? 'range sample: not a whole file' : s.reason,
    linesRead: scan.linesRead,
    longestLine: scan.longestLine,
    summary: scan.tally.summary(),
    rowsToWrite,
    duplicates: scan.winners.duplicates,
    contract: scan.contract.verdict(),
    sizeExceeded: scan.sizeExceeded,
    spoolBytes: scan.spoolBytes,
    peakDiskBytes: meter.peakDisk,
    peakRssMB: peakRssMB(),
    freeDiskBytes: deps.freeBytes(dir),
    throughput: {
      wallSec: Math.round(s.wallSec * 10) / 10,
      cpuSec: Math.round(s.cpuSec * 10) / 10,
      downloadMBps: o.source ? null : mbps(s.bytesReceived, s.wallSec),
      decompressedMB: Math.round(scan.bytesIn / MB),
      decompressedMBps: mbps(scan.bytesIn, s.wallSec),
      cpuBoundDecompressedMBps: mbps(scan.bytesIn, s.cpuSec),
      linesPerSec: s.wallSec > 0 ? Math.round(scan.linesRead / s.wallSec) : null,
    },
    host: host(),
    projection: projection(s),
  };
}

const emit = (deps: Deps, r: unknown) => deps.log('REPORT ' + JSON.stringify(r));

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

async function dryRunFull(o: Options, deps: Deps, work: string, meter: Meter): Promise<number> {
  const low = diskOk(deps, work, 2 * SPOOL_ESTIMATE_BYTES, '2 × spool estimate');
  if (low) {
    deps.log(`stop: ${low}`);
    return 1;
  }
  const spool = join(work, 'spool.copy');
  const s = await streamFull(o, deps, spool);
  meter.disk(s.scan?.spoolBytes ?? 0);
  if (!s.scan) {
    deps.log(`dry run: ${s.reason}`);
    return 1;
  }
  let n = 0;
  for await (const _ of readSpoolWinners(spool, s.scan.winners)) n++;
  emit(deps, fullReport(o, s, meter, n, deps, work));
  return 0;
}

async function dryRunDelta(o: Options, deps: Deps, work: string, meter: Meter): Promise<number> {
  let name: string;
  let path: string;
  let bytes: number;
  let dlSec: number | null = null;
  if (o.source) {
    name = basename(o.source);
    path = o.source;
    bytes = statSync(path).size;
  } else {
    const { files } = parseDeltaIndex(await fetchText(deps, OFF_DELTA_INDEX_URL));
    const f = o.deltaFile ? files.find((x) => x.name === o.deltaFile) : files.at(-1);
    if (!f) {
      deps.log('dry run: no such delta file in the index');
      return 1;
    }
    name = f.name;
    const d = await downloadDelta(name, deps, work, meter);
    if (!d.ok) {
      deps.log(`dry run: delta ${name}: ${d.reason}`);
      return 1;
    }
    path = d.path;
    bytes = d.bytes;
    dlSec = d.sec;
  }
  const tally = new RunTally();
  const stats: DeltaStats = { lines: 0, unparseable: 0, bytes: 0, loadBytes: 0 };
  const t0 = performance.now();
  let rows = 0;
  for await (const _ of deltaRows(path, deltaCtx(name, deps), tally, stats)) rows++;
  const sec = (performance.now() - t0) / 1000;
  emit(deps, {
    mode: 'delta',
    dryRun: true,
    deltaFile: name,
    fileBytes: bytes,
    linesRead: stats.lines,
    unparseable: stats.unparseable,
    rowsToLoad: rows,
    loadBytesEstimate: stats.loadBytes,
    loadCapBytes: 64 * MB,
    summary: tally.summary(),
    peakDiskBytes: meter.peakDisk,
    peakRssMB: peakRssMB(),
    throughput: {
      downloadMBps: dlSec === null ? null : mbps(bytes, dlSec),
      gunzipParseMBps: mbps(stats.bytes, sec),
      decompressedMB: Math.round(stats.bytes / MB),
      linesPerSec: sec > 0 ? Math.round(stats.lines / sec) : null,
    },
    host: host(),
  });
  return 0;
}

interface SnapshotAttempt {
  error: string | null;
  sourceFile: string;
  exportTime: Date | null;
  contentLength: number | null;
  bytesReceived: number;
  range: boolean;
  rows: number;
  jsonlBytes: number;
  duplicates: number;
  countries: Record<string, { rows: number; bytes: number }>;
  summary: ReturnType<RunTally['summary']>;
}

/** One pass over the export → a gzip JSONL file at `path`. Never throws: a failure comes back in `error`. */
async function snapshotAttempt(o: Options, deps: Deps, path: string): Promise<SnapshotAttempt> {
  const tally = new RunTally();
  const countries = Object.fromEntries(SNAPSHOT_COUNTRIES.map((c) => [c, { rows: 0, bytes: 0 }]));
  const a: SnapshotAttempt = { error: null, sourceFile: '', exportTime: null, contentLength: null, bytesReceived: 0, range: false, rows: 0, jsonlBytes: 0, duplicates: 0, countries, summary: tally.summary() };
  let f: OpenFull;
  try {
    f = await openFull(o, deps);
  } catch (e) {
    return { ...a, error: (e as Error).message };
  }
  Object.assign(a, { sourceFile: f.sourceFile, exportTime: f.exportTime, contentLength: f.expected, range: f.range });
  if (!f.ok || !f.iter) return { ...a, error: f.reason ?? 'no body' };

  const ctx: MapContext = { mode: 'full', source: `snapshot:${f.sourceFile}@${f.exportTime?.toISOString().slice(0, 10) ?? 'unknown'}`, nowSec: deps.now().getTime() / 1000, countries: SNAPSHOT_COUNTRIES };
  const pre = catalogPrefilter(SNAPSHOT_COUNTRIES);
  const sp = new LineSplitter(MAX_LINE_BYTES);
  const seen = new Set<string>();
  const gz = createGzip();
  const done = pipeline(gz, createWriteStream(path));
  done.catch(() => {}); // reported below; a write error must not go unhandled while the stream is read
  let lastLine: Buffer | null = null;
  let lastProgress = performance.now();
  const take = async (l: Buffer) => {
    lastLine = l;
    if (!pre(l)) return;
    const p = parseLine(l);
    if (!p.ok) return tally.unparseable();
    const r = mapRecord(p.value, ctx);
    tally.observe(r);
    if (r.kind !== 'keep') return;
    const line = JSON.stringify(r.row) + '\n';
    const bytes = Buffer.byteLength(line);
    a.rows++;
    a.jsonlBytes += bytes;
    if (seen.has(r.row.code)) a.duplicates++;
    seen.add(r.row.code);
    // A row in two countries counts in both; it's written once.
    for (const c of SNAPSHOT_COUNTRIES) {
      if (!r.row.countries.includes(c)) continue;
      countries[c].rows++;
      countries[c].bytes += bytes;
    }
    // A failed file write ends `done`, so waiting for a drain can't hang.
    if (!gz.write(line)) await Promise.race([new Promise((res) => gz.once('drain', res)), done]);
  };
  try {
    for await (const chunk of f.iter) {
      for (const l of sp.push(chunk)) await take(l);
      if (performance.now() - lastProgress > PROGRESS_MS) {
        lastProgress = performance.now();
        deps.log(`… ${(f.received.n / MB).toFixed(0)} MB received, ${a.rows} rows kept, rss ${peakRssMB()} MB`);
      }
    }
    if (!f.range) for (const l of sp.end()) await take(l);
  } catch (e) {
    a.error = (e as Error).message;
  }
  gz.end();
  await done.catch((e: Error) => {
    a.error ??= `write: ${e.message}`;
  });
  tally.unparseable(sp.overlong);
  a.bytesReceived = f.received.n;
  a.summary = tally.summary();
  if (a.error === null && !f.range) {
    if (f.expected === null) a.error = 'no content-length';
    else if (a.bytesReceived !== f.expected) a.error = `bytes ${a.bytesReceived} ≠ content-length ${f.expected}`;
    else if (lastLine !== null && !parseLine(lastLine).ok) a.error = 'last line does not parse';
  }
  return a;
}

async function sha256(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/**
 * --snapshot: AU, US, GB and FR rows as gzip JSONL (catalogue plan §5.2). No
 * DB and no dedupe (the reader takes the newest per code; duplicates are
 * counted). `<out>` appears only after a whole, clean download: the bytes match
 * Content-Length, the gzip ended cleanly and our own file reads back. One full
 * retry. A range sample (--max-bytes) skips those source checks and says so.
 */
async function snapshot(o: Options, deps: Deps): Promise<number> {
  const out = o.snapshot!;
  const partial = `${out}.partial`;
  const low = diskOk(deps, dirname(out), SNAPSHOT_DISK_BYTES, 'snapshot allowance');
  if (low) {
    deps.log(`stop: ${low}`);
    return 1;
  }
  const t0 = performance.now();
  let a: SnapshotAttempt | null = null;
  let attempts = 0;
  let sha: string | null = null;
  let fileBytes: number | null = null;
  try {
    while (attempts < FULL_ATTEMPTS) {
      attempts++;
      a = await snapshotAttempt(o, deps, partial);
      if (a.error === null) {
        const back = await verifyGzip(partial).catch((e: Error) => e.message);
        if (back !== a.jsonlBytes) a.error = `our file reads back as ${back}, expected ${a.jsonlBytes} bytes`;
      }
      if (a.error === null) {
        sha = await sha256(partial);
        fileBytes = statSync(partial).size;
        renameSync(partial, out);
        break;
      }
      deps.log(`snapshot: attempt ${attempts} did not end cleanly: ${redact(a.error)}`);
      rmSync(partial, { force: true });
      if (attempts < FULL_ATTEMPTS) await deps.sleep(RETRY_DELAY_MS);
    }
  } finally {
    rmSync(partial, { force: true });
  }
  const { error, exportTime, ...rest } = a!;
  emit(deps, {
    mode: 'snapshot',
    ok: error === null,
    attempts,
    error,
    ...rest,
    exportTime: exportTime?.toISOString() ?? null,
    fileBytes,
    sha256: sha,
    wallSec: r1((performance.now() - t0) / 1000),
    peakRssMB: peakRssMB(),
    host: host(),
  });
  return error === null ? 0 : 1;
}

/** The full import against the DB (§5.2). Returns an exit code. */
async function runFullDb(o: Options, deps: Deps, sql: Sql, state: ImportState & { liveRows: number }, work: string, meter: Meter): Promise<number> {
  const { db } = deps;
  const low = diskOk(deps, work, 2 * SPOOL_ESTIMATE_BYTES, '2 × spool estimate');
  if (low) {
    deps.log(`stop: ${low}`);
    return 1;
  }
  const spool = join(work, 'spool.copy');
  let s: FullStream | null = null;
  for (let a = 1; a <= FULL_ATTEMPTS; a++) {
    rmSync(spool, { force: true });
    s = await streamFull(o, deps, spool);
    meter.disk(s.scan?.spoolBytes ?? 0);
    if (s.ok || s.scan?.sizeExceeded) break;
    deps.log(`full: attempt ${a} did not end cleanly: ${redact(s.reason)}`);
  }
  s = s!;
  const logFail = async (status: realDb.AbortStatus, error: string) => {
    const b = await db.begin(sql, 'full', s!.sourceFile, s!.exportTime, s!.fileBytes);
    if (b.status === 'ok' && b.runId !== null) await db.abort(sql, b.runId, status, error);
    deps.log(`full: ${status}: ${redact(error)}`);
    return 1;
  };
  if (s.scan?.sizeExceeded) return logFail('aborted_size', s.scan.sizeExceeded);
  if (!s.ok || !s.scan) return logFail('aborted_truncated', s.reason ?? 'unknown');
  const v = s.scan.contract.verdict();
  if (!v.ok) return logFail('failed', `field_contract: missing ${v.missing.join(', ')} (seen ${v.seen}: ${JSON.stringify(v.present)})`);
  const sum = s.scan.tally.summary();
  deps.log(`full: summary ${JSON.stringify(sum)}`);
  if (!sum.guard.ok) return logFail('failed', sum.guard.error!);

  const b = await db.begin(sql, 'full', s.sourceFile, s.exportTime, s.fileBytes);
  if (b.status !== 'ok' || b.runId === null) {
    deps.log(`full: begin refused: ${b.status}`);
    return 1;
  }
  const c = await db.copyBatches(sql, b.runId, 'full', readSpoolWinners(spool, s.scan.winners), { label: `full ${s.sourceFile}` });
  rmSync(spool, { force: true });
  if (c.status !== 'ok') return 1;
  let sw: Awaited<ReturnType<typeof db.swapFull>>;
  try {
    sw = await db.swapFull(sql, b.runId, {
      rowsWritten: c.rows,
      cleanEnd: true,
      rowsRead: s.scan.linesRead,
      rowsUnparseable: sum.unparseable,
      liveRows: state.liveRows,
      minFirstLoad: deps.minFirstLoad,
    });
  } catch (e) {
    // e.g. the statement_timeout: the swap's transaction rolled back, live is untouched.
    const msg = `swap: ${redact((e as Error).message)}`;
    await db.abort(sql, b.runId, 'failed', msg);
    deps.log(`full: failed: ${msg}`);
    return 1;
  }
  deps.log(`full: swap ${sw.status} in ${sw.ms} ms, ${c.rows} rows`);
  return sw.status === 'ok' ? 0 : 1;
}

/** Deltas one file at a time, oldest first (§5.3). */
async function runDeltasDb(files: { name: string }[], deps: Deps, sql: Sql, work: string, meter: Meter, local: string | null = null): Promise<number> {
  const { db } = deps;
  const b = await db.begin(sql, 'delta', null, null, null);
  if (b.status !== 'ok' || b.runId === null) {
    deps.log(`delta: begin refused: ${b.status}`);
    return 1;
  }
  const runId = b.runId;
  for (const f of files) {
    const fail = async (reason: string) => {
      const msg = `delta ${f.name}: ${reason}`;
      await db.abort(sql, runId, 'failed', msg);
      deps.log(redact(msg));
      return 1;
    };
    let path: string;
    if (local) path = local;
    else {
      const d = await downloadDelta(f.name, deps, work, meter);
      if (!d.ok) return fail(d.reason);
      path = d.path;
    }
    const tally = new RunTally();
    const stats: DeltaStats = { lines: 0, unparseable: 0, bytes: 0, loadBytes: 0 };
    let c: realDb.CopyOutcome;
    try {
      c = await db.copyBatches(sql, runId, 'delta', deltaRows(path, deltaCtx(f.name, deps), tally, stats), { label: `delta ${f.name}` });
    } catch (e) {
      return fail((e as Error).message);
    }
    if (c.status !== 'ok') return 1;
    const sum = tally.summary();
    deps.log(`delta ${f.name}: ${JSON.stringify(sum)}`);
    if (!sum.guard.ok) return fail(sum.guard.error!);
    const a = await db.applyDelta(sql, runId, f.name, stats.lines, stats.unparseable);
    deps.log(`delta ${f.name}: applied, kept ${a.kept}, deleted ${a.deleted}`);
    if (!local) rmSync(path, { force: true });
  }
  return 0;
}

/** The last ok import (full, or a delta after it) against --max-age-days. Exit 0 or 1. */
async function staleCheck(o: Options, deps: Deps, sql: Sql): Promise<number> {
  const st = await deps.db.importState(sql);
  const times = [st.lastFull?.finishedAt, st.lastDeltaAfterFull?.finishedAt]
    .filter((t) => t !== undefined && t !== null)
    .map((t) => new Date(t as Date | string | number).getTime())
    .filter((ms) => Number.isFinite(ms));
  if (times.length === 0) {
    deps.log('catalog_stale: no ok import yet');
    return 1;
  }
  const days = (deps.now().getTime() - Math.max(...times)) / 86_400_000;
  if (days > o.maxAgeDays) {
    deps.log(`catalog_stale: last ok import ${days.toFixed(1)} days ago (limit ${o.maxAgeDays})`);
    return 1;
  }
  deps.log(`fresh: last ok import ${days.toFixed(1)} days ago (limit ${o.maxAgeDays})`);
  return 0;
}

async function runDb(o: Options, deps: Deps, sql: Sql, work: string, meter: Meter): Promise<number> {
  if (o.mode === 'check') return staleCheck(o, deps, sql);
  const code = await runWork(o, deps, sql, work, meter);
  // A failed run is already red; a successful one (noop included) still fails if the catalogue is stale.
  return code === 0 ? staleCheck(o, deps, sql) : code;
}

async function runWork(o: Options, deps: Deps, sql: Sql, work: string, meter: Meter): Promise<number> {
  const state = await deps.db.importState(sql);
  if (o.source && o.mode === 'delta') return runDeltasDb([{ name: basename(o.source) }], deps, sql, work, meter, o.source);
  if (o.source && o.mode !== 'full') {
    deps.log('refused: --source in a DB mode needs --mode full or --mode delta');
    return 2;
  }
  let indexText: string | null = o.mode === 'full' ? null : await fetchText(deps, OFF_DELTA_INDEX_URL);
  const plan: RunPlan | { mode: 'full'; reason: 'forced' } =
    o.mode === 'full' ? { mode: 'full', reason: 'forced' } : planRun({ indexText: indexText!, state, now: deps.now() });
  deps.log(`plan: ${JSON.stringify(plan)}`);

  if (plan.mode === 'full') {
    if (o.mode === 'delta') {
      deps.log(`refused: planRun says full (${plan.reason}); run --mode full`);
      return 2;
    }
    const code = await runFullDb(o, deps, sql, state, work, meter);
    if (code !== 0 || o.source) return code;
    indexText ??= await fetchText(deps, OFF_DELTA_INDEX_URL);
    const next = planRun({ indexText, state: await deps.db.importState(sql), now: deps.now() });
    deps.log(`plan after the full: ${JSON.stringify(next)}`);
    if (next.mode !== 'delta') return 0; // the full itself succeeded; the next run continues the chain
    return runDeltasDb(next.files, deps, sql, work, meter);
  }
  if (plan.mode === 'noop') {
    deps.log(`noop: the catalogue is current (anchor ${new Date(plan.anchor * 1000).toISOString()})`);
    return 0;
  }
  if (plan.mode === 'fail') {
    const b = await deps.db.begin(sql, 'delta', null, null, null);
    if (b.status === 'ok' && b.runId !== null) await deps.db.abort(sql, b.runId, 'failed', `${plan.reason}: the delta index lists no usable file`);
    deps.log(`fail: ${plan.reason}`);
    return 1;
  }
  return runDeltasDb(plan.files, deps, sql, work, meter);
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

export async function main(argv: string[], deps: Deps = defaultDeps()): Promise<number> {
  const p = parseArgs(argv);
  if (!p.ok) {
    deps.log(`usage: ${p.error}`);
    return 2;
  }
  const o = p.opts;
  const root = o.tmpDir ?? deps.tmpRoot ?? tmpdir();
  const work = mkdtempSync(join(root, 'run-'));
  const meter = new Meter();
  try {
    if (o.snapshot) return await snapshot(o, deps);
    if (o.dryRun) {
      // No database: CATALOG_DB_URL is never read here.
      if (o.mode === 'auto') deps.log('dry run: no state is read, so planRun sees no import → full');
      return o.mode === 'delta' ? await dryRunDelta(o, deps, work, meter) : await dryRunFull(o, deps, work, meter);
    }
    const url = deps.env.CATALOG_DB_URL;
    const ok = checkCatalogDbUrl(url);
    if (!ok.ok) {
      deps.log(`refused: ${ok.reason}`);
      return 2;
    }
    const sql = deps.db.connect(url!);
    try {
      return await runDb(o, deps, sql, work, meter);
    } finally {
      await sql.end?.({ timeout: 5 }).catch(() => {});
    }
  } catch (e) {
    deps.log(`error: ${redact((e as Error).message)}`);
    return 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
