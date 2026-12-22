// Published copy of scripts/offCatalogCore.ts from Slop Check's private repository.
// The whole file, unchanged.
// Generated, not edited by hand. Comments may mention planning notes that aren't published.

/**
 * OFF catalogue importer, pure core (plans/c4-importer.md §2, step 4c).
 *
 * One mapping for the full export and the deltas, the barcode rule, the
 * front-image URL rule, filters, safety checks, newest-wins dedupe, the field
 * contract, a bounded line splitter and the COPY text encoder. No I/O, no
 * network, no database: scripts/off-catalog-import.ts (4g) does those.
 *
 * Rules (plans/c4-importer.md and its 2026-12-15 decisions):
 * - The payload is exactly PRODUCT_FIELD_LIST + CATALOG_EXTRA_FIELDS, imported,
 *   never copied. OFF values pass through unchanged; missing stays absent.
 * - Nothing is filled, corrected or merged across products (rule 6); a row we
 *   can't trust is skipped and counted, never guessed.
 * - D6: an over-cap SCORING field drops the whole row (a missing
 *   additives_tags would make a product look clean); an over-cap DISPLAY field
 *   drops only that field.
 * - Published with the method (catalogue plan D1, data-sources/code/), so it stays free of
 *   secrets and of anything Slop Check-specific beyond the shared normaliser.
 */

import { normaliseProduct, NUTRIENT_KEYS, nutrientsPer100g, PRODUCT_FIELD_LIST } from '../supabase/functions/_shared/off.ts';
import { CATALOG_COUNTRIES, CATALOG_EXTRA_FIELDS, OFF_DELTA_RETENTION_DAYS } from '../supabase/functions/_shared/offCatalogConfig.ts';
import { cappedImageUrl } from '../supabase/functions/_shared/offValues.ts';
import { brandKey } from '../supabase/functions/_shared/offSearch.ts';
import { foldName } from '../supabase/functions/_shared/alternatives.ts';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** The catalogue payload: exactly the API fields + ingredients_text_en (catalogue plan §2.2). */
export const CATALOG_PAYLOAD_KEYS = [...PRODUCT_FIELD_LIST, ...CATALOG_EXTRA_FIELDS] as const;
type PayloadKey = (typeof CATALOG_PAYLOAD_KEYS)[number];

/** Source fields read but never stored in the payload. */
const SOURCE_ONLY = ['images', 'lang', 'nutrition', 'unique_scans_n', 'last_modified_t'] as const;

/** Column order for COPY, matching catalog_load.off_catalog_staging / off_catalog_delta_load. */
export const COPY_COLUMNS = {
  full: ['code', 'countries', 'payload', 'categories_tags', 'nova_group', 'nutriscore_grade', 'ingredients_n', 'unique_scans_n', 'brand_key', 'name_fold', 'off_modified_at', 'source'],
  delta: ['code', 'countries', 'payload', 'categories_tags', 'nova_group', 'nutriscore_grade', 'ingredients_n', 'unique_scans_n', 'brand_key', 'name_fold', 'off_modified_at', 'source', 'delta_file'],
} as const;

/** Longest line in the 4b samples (delta 1797143669_1797230512, line 129) × 10. */
export const MAX_LINE_BYTES = 160_817 * 10;

export type CapUnit = 'bytes' | 'items' | 'json';
export interface FieldCap {
  kind: 'scoring' | 'display';
  /** bytes: UTF-8 bytes of a string; items: array length; json: JSON.stringify bytes. */
  unit: CapUnit;
  /** Max seen in the 4b samples. */
  seen: number;
  /** seen × 10. */
  cap: number;
  /** Where the max was seen: `<file>:<line>`. */
  at: string;
}

const D = 'openfoodfacts_products_1797143669_1797230512.json.gz';
const F = 'full-range-0-4MiB.gz';
const cap = (kind: FieldCap['kind'], unit: CapUnit, seen: number, at: string): FieldCap => ({ kind, unit, seen, cap: seen * 10, at });

/**
 * Per-field caps (D6), measured 2026-12-15 on the 4b samples: the first 4 MiB
 * of the full export (Last-Modified 2026-12-14 05:39 UTC) and delta
 * openfoodfacts_products_1797143669_1797230512.json.gz.
 */
export const FIELD_CAPS: Record<string, FieldCap> = {
  // scoring: over cap → the whole row is dropped (`oversize`)
  additives_tags: cap('scoring', 'items', 23, `${D}:5853`),
  ingredients_tags: cap('scoring', 'items', 140, `${D}:2620`),
  ingredients_text: cap('scoring', 'bytes', 2984, `${D}:6721`),
  ingredients_text_en: cap('scoring', 'bytes', 3664, `${D}:7052`),
  nutriments: cap('scoring', 'json', 4647, `${F}:403`),
  nova_group: cap('scoring', 'json', 1, `${F}:1`),
  nova_groups_tags: cap('scoring', 'items', 1, `${F}:1`),
  nutriscore_grade: cap('scoring', 'bytes', 14, `${F}:27`),
  categories_tags: cap('scoring', 'items', 31, `${D}:7725`),
  countries_tags: cap('scoring', 'items', 36, `${D}:129`),
  // display-only: over cap → only that field is dropped
  images: cap('display', 'json', 80531, `${D}:752`),
  stores_tags: cap('display', 'items', 28, `${D}:7653`),
  labels_tags: cap('display', 'items', 24, `${D}:1528`),
  brands: cap('display', 'bytes', 579, `${D}:6367`),
  product_name: cap('display', 'bytes', 227, `${D}:5257`),
};

const IMAGE_BASE = 'https://images.openfoodfacts.org/images/products/';
const MIN_MODIFIED_SEC = Date.UTC(2012, 0, 1) / 1000;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** U+0000 removed from every string (keys too), deeply. Postgres text/jsonb reject NUL. */
function stripNul(v: unknown): unknown {
  if (typeof v === 'string') return v.includes('\u0000') ? v.replace(/\u0000/g, '') : v;
  if (Array.isArray(v)) return v.map(stripNul);
  if (isObj(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k.includes('\u0000') ? k.replace(/\u0000/g, '') : k] = stripNul(x);
    return out;
  }
  return v;
}

function measure(unit: CapUnit, v: unknown): number | null {
  if (v === undefined || v === null) return null;
  if (unit === 'bytes') return typeof v === 'string' ? Buffer.byteLength(v) : null;
  if (unit === 'items') return Array.isArray(v) ? v.length : null;
  return Buffer.byteLength(JSON.stringify(v));
}

const overCap = (field: string, v: unknown): boolean => {
  const c = FIELD_CAPS[field];
  const m = measure(c.unit, v);
  return m !== null && m > c.cap;
};

// ---------------------------------------------------------------------------
// §2.6 barcode rule
// ---------------------------------------------------------------------------

const GTIN_LENGTHS = new Set([8, 12, 13, 14]);

/**
 * The catalogue's key for an OFF `code`: the string trimmed of ASCII
 * whitespace and otherwise unchanged (no padding, leading zeros kept), so it
 * is exactly what a lookup of the same digits uses (scan, search, analyze and
 * alternatives all trim and match the string). 8, 12, 13 or 14 digits; anything
 * else → null (the row is dropped `bad_code`).
 */
export function catalogCode(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, '');
  return /^\d+$/.test(t) && GTIN_LENGTHS.has(t.length) ? t : null;
}

/**
 * The catalogue codes to try for a scanned barcode (for C6's by-barcode read).
 * OFF stores a UPC-A as 13 digits with a leading 0; Android may scan the 12.
 */
export function catalogLookupCodes(scanned: unknown): string[] {
  const c = catalogCode(scanned);
  if (c === null) return [];
  if (c.length === 12) return [c, `0${c}`];
  if (c.length === 13 && c.startsWith('0')) return [c, c.slice(1)];
  return [c];
}

// ---------------------------------------------------------------------------
// §2.2 front image URLs (pinned by the real API reads in 4b)
// ---------------------------------------------------------------------------

export interface ImageUrls {
  image_front_url: string | null;
  image_front_small_url: string | null;
  image_url: string | null;
}
const NO_IMAGE: ImageUrls = { image_front_url: null, image_front_small_url: null, image_url: null };

/** OFF's folder for a numeric code: padded to 13 digits, split 3/3/3/rest. */
function imageFolder(code: string): string {
  const c = code.length < 13 ? code.padStart(13, '0') : code;
  return `${c.slice(0, 3)}/${c.slice(3, 6)}/${c.slice(6, 9)}/${c.slice(9)}`;
}

/**
 * Front image URLs the way OFF's API builds them, at 400 (front, image_url)
 * and 200 (small), through cappedImageUrl. The product's `lang` front if it
 * has one, else the single front there is; several fronts without `lang`'s,
 * or anything malformed → no image. Both OFF shapes: images.selected.front.<l>
 * and the older flat images.front_<l>.
 */
export function frontImageUrls(code: unknown, images: unknown, lang: unknown): ImageUrls {
  const c = catalogCode(code);
  if (c === null || !isObj(images)) return NO_IMAGE;
  const fronts: Record<string, unknown> = {};
  if ('selected' in images) {
    const f = isObj(images.selected) ? images.selected.front : null;
    if (isObj(f)) Object.assign(fronts, f);
  } else {
    for (const [k, v] of Object.entries(images)) {
      const m = /^front_([a-z]{2,3})$/.exec(k);
      if (m) fronts[m[1]] = v;
    }
  }
  const langs = Object.keys(fronts).filter((l) => /^[a-z]{2,3}$/.test(l));
  const l = typeof lang === 'string' && langs.includes(lang) ? lang : langs.length === 1 ? langs[0] : null;
  if (l === null) return NO_IMAGE;
  const entry = fronts[l];
  if (!isObj(entry)) return NO_IMAGE;
  const rev = typeof entry.rev === 'number' ? (Number.isInteger(entry.rev) && entry.rev >= 0 ? String(entry.rev) : null) : typeof entry.rev === 'string' && /^\d+$/.test(entry.rev) ? entry.rev : null;
  if (rev === null) return NO_IMAGE;
  const url = (size: number) => cappedImageUrl(`${IMAGE_BASE}${imageFolder(c)}/front_${l}.${rev}.${size}.jpg`);
  return { image_front_url: url(400), image_front_small_url: url(200), image_url: url(400) };
}

// ---------------------------------------------------------------------------
// Parsing and filtering
// ---------------------------------------------------------------------------

/** One JSONL line → an object, or not. Raw 0x00 bytes are stripped first. Never throws. */
export function parseLine(line: Buffer): { ok: true; value: Record<string, unknown> } | { ok: false } {
  try {
    const clean = line.includes(0) ? Buffer.from(line.filter((b) => b !== 0)) : line;
    const v = JSON.parse(clean.toString('utf8'));
    return isObj(v) ? { ok: true, value: v } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** Raw-byte prefilter (full import): true if the line contains any country tag's bytes. A superset only. */
export function catalogPrefilter(countries: readonly string[] = CATALOG_COUNTRIES): (line: Buffer) => boolean {
  const needles = countries.map((c) => Buffer.from(c, 'utf8'));
  return (line) => needles.some((n) => line.indexOf(n) !== -1);
}

// ---------------------------------------------------------------------------
// §2.1 mapping
// ---------------------------------------------------------------------------

export interface CatalogRow {
  code: string;
  countries: string[];
  /** null only for a delta tombstone. */
  payload: Record<string, unknown> | null;
  categories_tags: string[];
  nova_group: number | null;
  nutriscore_grade: string | null;
  ingredients_n: number | null;
  unique_scans_n: number | null;
  brand_key: string | null;
  name_fold: string | null;
  /** ISO timestamp from last_modified_t, or null. */
  off_modified_at: string | null;
  source: string;
  /** Delta rows only. */
  delta_file?: string;
}

export interface MapContext {
  mode: 'full' | 'delta';
  /** `full:<file>@<export date>` or `delta:<file>`. */
  source: string;
  /** Required in delta mode. */
  deltaFile?: string;
  /** Clock for the last_modified_t sanity window (epoch seconds). */
  nowSec: number;
  /** Defaults to CATALOG_COUNTRIES. */
  countries?: readonly string[];
}

export type MapResult =
  | { kind: 'keep'; row: CatalogRow; droppedFields: string[] }
  | { kind: 'tombstone'; row: CatalogRow; reason: 'outside' | 'oversize' | 'unnormalisable' }
  | { kind: 'skip'; reason: 'outside' }
  | { kind: 'drop'; reason: 'unparseable' | 'bad_code' | 'oversize' | 'unnormalisable' };

const nonNegInt = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

function modifiedAt(v: unknown, nowSec: number): string | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < MIN_MODIFIED_SEC || v > nowSec + 86400) return null;
  return new Date(v * 1000).toISOString();
}

/**
 * One OFF record → a catalogue row (full and delta share this).
 * - bad code → drop `bad_code` (no code, so not even a tombstone);
 * - no catalogue country → full: skip; delta: tombstone (`outside`);
 * - an over-cap scoring field, or a payload the shared normaliser rejects →
 *   full: drop; delta: tombstone, so a stale stored row is removed (the same
 *   end state as a full import, where the row is simply absent);
 * - an over-cap display field → dropped from the payload, listed in droppedFields.
 * Never throws.
 */
export function mapRecord(raw: unknown, ctx: MapContext): MapResult {
  try {
    if (!isObj(raw)) return { kind: 'drop', reason: 'unparseable' };
    const r: Record<string, unknown> = {};
    for (const k of [...CATALOG_PAYLOAD_KEYS, ...SOURCE_ONLY]) if (k in raw) r[k] = stripNul(raw[k]);

    const code = catalogCode(r.code);
    if (code === null) return { kind: 'drop', reason: 'bad_code' };

    const countries = strList(r.countries_tags);
    const offModified = modifiedAt(r.last_modified_t, ctx.nowSec);
    const tombstone = (reason: 'outside' | 'oversize' | 'unnormalisable'): MapResult => ({
      kind: 'tombstone',
      reason,
      row: {
        code,
        countries,
        payload: null,
        categories_tags: [],
        nova_group: null,
        nutriscore_grade: null,
        ingredients_n: null,
        unique_scans_n: null,
        brand_key: null,
        name_fold: null,
        off_modified_at: offModified,
        source: ctx.source,
        delta_file: ctx.deltaFile,
      },
    });
    const reject = (reason: 'oversize' | 'unnormalisable'): MapResult => (ctx.mode === 'delta' ? tombstone(reason) : { kind: 'drop', reason });

    const catalog = ctx.countries ?? CATALOG_COUNTRIES;
    if (!countries.some((c) => catalog.includes(c))) return ctx.mode === 'delta' ? tombstone('outside') : { kind: 'skip', reason: 'outside' };

    for (const [field, c] of Object.entries(FIELD_CAPS)) if (c.kind === 'scoring' && overCap(field, r[field])) return reject('oversize');
    const droppedFields = Object.entries(FIELD_CAPS)
      .filter(([field, c]) => c.kind === 'display' && overCap(field, r[field]))
      .map(([field]) => field);

    const images = droppedFields.includes('images') ? NO_IMAGE : frontImageUrls(code, r.images, r.lang);
    const nutr = nutrientsPer100g(r).values;
    const payload: Record<string, unknown> = {};
    for (const k of CATALOG_PAYLOAD_KEYS as readonly PayloadKey[]) {
      if (k === 'code') payload.code = code;
      else if (k === 'nutriments') {
        if (Object.keys(nutr).length > 0) payload.nutriments = nutr;
      } else if (k === 'image_front_url' || k === 'image_front_small_url' || k === 'image_url') {
        if (images[k] !== null) payload[k] = images[k];
      } else if (k in r && !droppedFields.includes(k)) payload[k] = r[k];
    }

    const p = normaliseProduct(payload);
    if (p === null) return reject('unnormalisable');

    const grade = typeof r.nutriscore_grade === 'string' && /^[a-e]$/i.test(r.nutriscore_grade) ? r.nutriscore_grade.toLowerCase() : null;
    const nova = typeof r.nova_group === 'number' && [1, 2, 3, 4].includes(r.nova_group) ? r.nova_group : null;
    const row: CatalogRow = {
      code,
      countries,
      payload,
      categories_tags: strList(r.categories_tags),
      nova_group: nova,
      nutriscore_grade: grade,
      ingredients_n: nonNegInt(r.ingredients_n),
      unique_scans_n: nonNegInt(r.unique_scans_n),
      brand_key: brandKey(p.brand),
      name_fold: foldName(p.name),
      off_modified_at: offModified,
      source: ctx.source,
    };
    if (ctx.mode === 'delta') row.delta_file = ctx.deltaFile;
    return { kind: 'keep', row, droppedFields };
  } catch {
    return { kind: 'drop', reason: 'unparseable' };
  }
}

// ---------------------------------------------------------------------------
// §2.4 dedupe and field contract
// ---------------------------------------------------------------------------

/**
 * Newest-wins index for one full file (staging has a PK on code): the record
 * with the newest last_modified_t wins; a tie (or null) keeps the first.
 * Holds only a small ref per code (e.g. a spool offset), never the row.
 */
export class DedupeIndex<T> {
  private readonly map = new Map<string, { lm: number | null; ref: T }>();
  duplicates = 0;

  offer(code: string, lastModified: unknown, ref: T): 'new' | 'replaced' | 'kept' {
    const lm = typeof lastModified === 'number' && Number.isFinite(lastModified) ? lastModified : null;
    const cur = this.map.get(code);
    if (!cur) {
      this.map.set(code, { lm, ref });
      return 'new';
    }
    this.duplicates++;
    if ((lm ?? -Infinity) > (cur.lm ?? -Infinity)) {
      this.map.set(code, { lm, ref });
      return 'replaced';
    }
    return 'kept';
  }

  get size(): number {
    return this.map.size;
  }

  *winners(): IterableIterator<[string, T]> {
    for (const [code, v] of this.map) yield [code, v.ref];
  }
}

const CONTRACT_FIELDS = ['code', 'countries_tags', 'last_modified_t'] as const;

/**
 * The full run's field contract (§2.4): over the first `limit` parsed records,
 * each of code (string), countries_tags (array) and last_modified_t (number)
 * must be present in at least `threshold` of them.
 */
export class FieldContract {
  seen = 0;
  readonly present: Record<(typeof CONTRACT_FIELDS)[number], number> = { code: 0, countries_tags: 0, last_modified_t: 0 };
  private readonly limit: number;
  private readonly threshold: number;
  constructor(limit = 1000, threshold = 0.99) {
    this.limit = limit;
    this.threshold = threshold;
  }

  observe(raw: unknown): void {
    if (this.seen >= this.limit || !isObj(raw)) return;
    this.seen++;
    if (typeof raw.code === 'string') this.present.code++;
    if (Array.isArray(raw.countries_tags)) this.present.countries_tags++;
    if (typeof raw.last_modified_t === 'number') this.present.last_modified_t++;
  }

  get done(): boolean {
    return this.seen >= this.limit;
  }

  verdict(): { ok: boolean; seen: number; present: Record<string, number>; missing: string[] } {
    const missing = CONTRACT_FIELDS.filter((f) => this.seen === 0 || this.present[f] < this.threshold * this.seen);
    return { ok: missing.length === 0, seen: this.seen, present: { ...this.present }, missing: [...missing] };
  }
}

// ---------------------------------------------------------------------------
// §2.3 bounded line splitter
// ---------------------------------------------------------------------------

/**
 * Splits a byte stream into lines without ever holding more than `maxBytes`
 * of one line: a line that grows past the limit is discarded on the spot
 * (counted in `overlong`) and the rest of it is skipped up to the next
 * newline. Blank lines are skipped; a trailing CR is removed.
 */
export class LineSplitter {
  private parts: Buffer[] = [];
  private len = 0;
  private discarding = false;
  overlong = 0;

  private readonly maxBytes: number;
  constructor(maxBytes: number = MAX_LINE_BYTES) {
    this.maxBytes = maxBytes;
  }

  /** Bytes currently held for the line in progress. */
  get buffered(): number {
    return this.len;
  }

  push(chunk: Buffer): Buffer[] {
    const out: Buffer[] = [];
    let start = 0;
    while (start <= chunk.length) {
      const nl = chunk.indexOf(10, start);
      const end = nl === -1 ? chunk.length : nl;
      if (!this.discarding && end > start) {
        this.parts.push(chunk.subarray(start, end));
        this.len += end - start;
        if (this.len > this.maxBytes) {
          this.overlong++;
          this.discarding = true;
          this.parts = [];
          this.len = 0;
        }
      }
      if (nl === -1) break;
      this.flush(out);
      start = nl + 1;
    }
    return out;
  }

  end(): Buffer[] {
    const out: Buffer[] = [];
    this.flush(out);
    return out;
  }

  private flush(out: Buffer[]): void {
    if (!this.discarding && this.len > 0) {
      let line = this.parts.length === 1 ? Buffer.from(this.parts[0]) : Buffer.concat(this.parts, this.len);
      if (line[line.length - 1] === 13) line = line.subarray(0, line.length - 1);
      if (line.length > 0) out.push(line);
    }
    this.parts = [];
    this.len = 0;
    this.discarding = false;
  }
}

// ---------------------------------------------------------------------------
// §2.5 COPY text encoding
// ---------------------------------------------------------------------------

const textEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
const arrayLit = (a: string[]) => `{${a.map((x) => `"${x.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;

function field(v: unknown, kind: 'text' | 'array' | 'json'): string {
  if (v === null || v === undefined) return '\\N';
  if (kind === 'array') return textEsc(arrayLit(v as string[]));
  if (kind === 'json') return textEsc(JSON.stringify(v));
  return textEsc(String(v));
}

const COLUMN_KIND: Record<string, 'text' | 'array' | 'json'> = { countries: 'array', categories_tags: 'array', payload: 'json' };

/** One row as a COPY text-format line (tab-separated, `\N` for null, trailing newline). */
export function encodeCopyRow(row: CatalogRow, mode: 'full' | 'delta'): string {
  const rec = row as unknown as Record<string, unknown>;
  return COPY_COLUMNS[mode].map((c) => field(rec[c], COLUMN_KIND[c] ?? 'text')).join('\t') + '\n';
}

/** Nutrient keys the payload's `nutriments` may hold (for callers and docs). */
export const PAYLOAD_NUTRIENT_KEYS = NUTRIENT_KEYS.map((k) => `${k}_100g`);

// ---------------------------------------------------------------------------
// Run tally and the AU drop guard (plans/c4-importer.md §2.4, "4c guards")
// ---------------------------------------------------------------------------

/**
 * A run fails (applies nothing) when more AU rows are dropped as `oversize` or
 * `unnormalisable` than max(AU_DROP_FLOOR, AU_DROP_RATE × AU rows). One-off
 * junk rows are normal; a burst means OFF changed a field's shape or our caps
 * are wrong, and silently removing those products would thin the catalogue.
 */
export const AU_DROP_FLOOR = 20;
export const AU_DROP_RATE = 0.005;

export const auDropLimit = (auRows: number): number => Math.max(AU_DROP_FLOOR, AU_DROP_RATE * auRows);

export interface RunSummary {
  /** Rows written to staging / the delta load table as products. */
  kept: number;
  /** AU rows seen: kept + AU rows dropped. */
  auRows: number;
  /** AU rows dropped, per reason (full: dropped; delta: turned into tombstones). */
  auDropped: { oversize: number; unnormalisable: number };
  /** Full only: rows outside the catalogue countries, skipped. */
  outside: number;
  badCode: number;
  unparseable: number;
  /** Delta only: tombstones written, per reason. */
  tombstones: { outside: number; oversize: number; unnormalisable: number };
  tombstonesTotal: number;
  /** Display fields dropped over their cap, per field (rows kept). */
  droppedFields: Record<string, number>;
  guard: { ok: boolean; dropped: number; auRows: number; limit: number; error: string | null };
}

/** Counts one file's (delta) or one export's (full) mapping results. */
export class RunTally {
  private kept = 0;
  private auDropped = { oversize: 0, unnormalisable: 0 };
  private outside = 0;
  private badCode = 0;
  private unparse = 0;
  private tombstones = { outside: 0, oversize: 0, unnormalisable: 0 };
  private droppedFields: Record<string, number> = {};

  observe(r: MapResult): void {
    if (r.kind === 'keep') {
      this.kept++;
      for (const f of r.droppedFields) this.droppedFields[f] = (this.droppedFields[f] ?? 0) + 1;
    } else if (r.kind === 'tombstone') {
      this.tombstones[r.reason]++;
      if (r.reason !== 'outside') this.auDropped[r.reason]++;
    } else if (r.kind === 'skip') this.outside++;
    else if (r.reason === 'bad_code') this.badCode++;
    else if (r.reason === 'unparseable') this.unparse++;
    else this.auDropped[r.reason]++;
  }

  /** Lines that never reached mapRecord: JSON failures and over-long lines. */
  unparseable(n = 1): void {
    this.unparse += n;
  }

  summary(): RunSummary {
    const dropped = this.auDropped.oversize + this.auDropped.unnormalisable;
    const auRows = this.kept + dropped;
    const limit = auDropLimit(auRows);
    const ok = dropped <= limit;
    return {
      kept: this.kept,
      auRows,
      auDropped: { ...this.auDropped },
      outside: this.outside,
      badCode: this.badCode,
      unparseable: this.unparse,
      tombstones: { ...this.tombstones },
      tombstonesTotal: this.tombstones.outside + this.tombstones.oversize + this.tombstones.unnormalisable,
      droppedFields: { ...this.droppedFields },
      guard: {
        ok,
        dropped,
        auRows,
        limit,
        error: ok ? null : `au_drop_guard: ${dropped} AU rows dropped (oversize ${this.auDropped.oversize}, unnormalisable ${this.auDropped.unnormalisable}) of ${auRows}; limit ${limit}`,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// §3 the delta chain
// ---------------------------------------------------------------------------

export interface DeltaFile {
  name: string;
  /** Epoch seconds, from the file name. */
  start: number;
  end: number;
}

const DELTA_NAME = /^openfoodfacts_products_(\d{9,11})_(\d{9,11})\.json\.gz$/;

/**
 * OFF's delta/index.txt → files sorted by start (the index is newest-first; its
 * order is never trusted). Blank lines are skipped silently; any other line
 * that isn't a delta file name (or has start ≥ end) is returned in `ignored`.
 * A repeated name counts once.
 */
export function parseDeltaIndex(text: string): { files: DeltaFile[]; ignored: string[] } {
  const byName = new Map<string, DeltaFile>();
  const ignored: string[] = [];
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = DELTA_NAME.exec(line);
    const start = m ? Number(m[1]) : NaN;
    const end = m ? Number(m[2]) : NaN;
    if (!m || !(start < end)) {
      ignored.push(line);
      continue;
    }
    byName.set(line, { name: line, start, end });
  }
  const files = [...byName.values()].sort((a, b) => a.start - b.start || a.end - b.end);
  return { files, ignored };
}

type Instant = Date | string | number;

/** What catalog_load.off_catalog_import_state() returns (D1), as the job reads it. */
export interface ImportState {
  lastFull: { exportTime: Instant; sourceFile: string; finishedAt: Instant } | null;
  /** The last ok delta whose finished_at is after the full's (D1); null if none. */
  lastDeltaAfterFull: { sourceFile: string; deltaEnd: Instant; finishedAt: Instant } | null;
  liveRows?: number;
}

export type RunPlan = (
  | { mode: 'full'; reason: 'first_load' | 'bad_state' | 'deltas_expired' | 'delta_gap'; anchor: number | null }
  | { mode: 'delta'; anchor: number; files: DeltaFile[] }
  | { mode: 'noop'; anchor: number }
  | { mode: 'fail'; reason: 'index_empty'; anchor: number }
) & { ignored: string[] };

/** Re-apply margin before the full export's time (§3: OFF writes the export over hours). */
export const EXPORT_MARGIN_SEC = 24 * 3600;

const toSec = (v: Instant): number => {
  const ms = v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
};

/**
 * What the job does next (plans/c4-importer.md §3):
 * - no ok full ever → full (`first_load`);
 * - anchor = max(full export_time − 24 h, end of the last ok delta applied after
 *   that full); a delta finished before the full's swap never counts;
 * - now − anchor > OFF_DELTA_RETENTION_DAYS → full (`deltas_expired`);
 * - files ending after the anchor must start at or before it and be contiguous,
 *   else full (`delta_gap`); none → noop;
 * - an index with no usable file at all → fail (`index_empty`): a broken index
 *   fetch must neither look current nor trigger a 14 GB import.
 * The job applies `files` one at a time, in order (C3: one file per load).
 */
export function planRun(input: { indexText: string; state: ImportState; now: Instant }): RunPlan {
  const { files, ignored } = parseDeltaIndex(input.indexText);
  const { lastFull, lastDeltaAfterFull } = input.state;
  if (!lastFull) return { mode: 'full', reason: 'first_load', anchor: null, ignored };

  const exportSec = toSec(lastFull.exportTime);
  const fullDone = toSec(lastFull.finishedAt);
  const now = toSec(input.now);
  if (!Number.isFinite(exportSec) || !Number.isFinite(fullDone) || !Number.isFinite(now)) return { mode: 'full', reason: 'bad_state', anchor: null, ignored };

  let anchor = exportSec - EXPORT_MARGIN_SEC;
  if (lastDeltaAfterFull) {
    const end = toSec(lastDeltaAfterFull.deltaEnd);
    const done = toSec(lastDeltaAfterFull.finishedAt);
    if (Number.isFinite(end) && Number.isFinite(done) && done > fullDone && end > anchor) anchor = end;
  }

  if (now - anchor > OFF_DELTA_RETENTION_DAYS * 86400) return { mode: 'full', reason: 'deltas_expired', anchor, ignored };
  if (files.length === 0) return { mode: 'fail', reason: 'index_empty', anchor, ignored };

  const todo = files.filter((f) => f.end > anchor);
  if (todo.length === 0) return { mode: 'noop', anchor, ignored };
  if (todo[0].start > anchor) return { mode: 'full', reason: 'delta_gap', anchor, ignored };
  for (let i = 1; i < todo.length; i++) if (todo[i].start !== todo[i - 1].end) return { mode: 'full', reason: 'delta_gap', anchor, ignored };
  return { mode: 'delta', anchor, files: todo, ignored };
}
