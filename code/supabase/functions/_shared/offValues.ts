// Published copy of supabase/functions/_shared/offValues.ts from Slop Check's private repository.
// The whole file, unchanged.
// Generated, not edited by hand. Comments may mention planning notes that aren't published.

/**
 * Open Food Facts value helpers: safe coercion and small parsers shared by the
 * product client (off.ts) and the search module (offSearch.ts). Pure, no I/O,
 * never throws on bad input (CLAUDE.md rule 6). Split out of off.ts so the two
 * modules don't import each other.
 */

export type NovaGroup = 1 | 2 | 3 | 4;
export type NutriscoreGrade = 'a' | 'b' | 'c' | 'd' | 'e';

/** An OFF taxonomy tag we are willing to put inside a search query: 'en:chocolate-biscuits'. */
export function isTaxonomyTag(v: unknown): v is string {
  return typeof v === 'string' && /^[a-z]{2}:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v);
}

/** EAN-8, UPC-A (12), EAN-13, GTIN-14. Digits only. */
export function isValidBarcode(v: unknown): v is string {
  return typeof v === 'string' && /^\d{8,14}$/.test(v);
}

// ---------------------------------------------------------------------------
// Safe coercion helpers
// ---------------------------------------------------------------------------

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Non-empty trimmed string, else null. Accepts numbers (OFF sometimes sends them). */
export function str(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

/** Finite number from number or numeric string ("1,5" tolerated), else null. */
export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const t = v.trim().replace(',', '.');
  if (t === '' || !/^-?\d*\.?\d+(e-?\d+)?$/i.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Array of non-empty strings, else null if not an array. */
export function strArray(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const item of v) {
    const s = str(item);
    if (s) out.push(s);
  }
  return out;
}

/**
 * A brand in OFF's tag form: lowercase words joined by hyphens, e.g.
 * 'kellogg-s'. search-a-licious sometimes returns this in `brands` for stale
 * index entries even when the product record says "Kellogg's".
 */
export function isTagFormBrand(v: string | null): boolean {
  return !!v && /^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(v);
}

/** Best-effort display form of a tag-form brand: 'kellogg-s' → "Kellogg's", 'uncle-tobys' → 'Uncle Tobys'. */
export function prettifyBrandTag(tag: string): string {
  return tag
    .replace(/-s(?=-|$)/g, "'s")
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** OFF's `brands` is usually "A, B" but search-a-licious returns an array. */
export function firstBrand(v: unknown): string | null {
  if (Array.isArray(v)) return firstBrand(v[0]);
  const s = str(v);
  if (!s) return null;
  return str(s.split(',')[0]);
}

export function toNova(v: unknown): NovaGroup | null {
  const n = num(v);
  return n === 1 || n === 2 || n === 3 || n === 4 ? n : null;
}

/** "en:4-ultra-processed-food-and-drink-products" → 4 */
export function parseNovaTag(v: unknown): NovaGroup | null {
  const s = str(v);
  if (!s) return null;
  const m = /^(?:[a-z]{2}:)?([1-4])(?:-|$)/i.exec(s);
  return m ? toNova(m[1]) : null;
}

/** "A" / " b " → 'a'/'b'. "unknown", "not-applicable", anything else → null. */
export function parseNutriscore(v: unknown): NutriscoreGrade | null {
  const s = str(v)?.toLowerCase();
  return s === 'a' || s === 'b' || s === 'c' || s === 'd' || s === 'e' ? s : null;
}

// ---------------------------------------------------------------------------
// Product photo size (plans/off-attribution.md (c); gate 1, answer 6)
// ---------------------------------------------------------------------------

/** Largest OFF photo we ever load: 400px. Never full size. */
export const MAX_IMAGE_PX = 400;

/** An OFF product-image URL: host, path, last segment and any query string. */
const OFF_IMAGE_URL = /^(https?:\/\/(?:[a-z0-9-]+\.)*openfoodfacts\.(?:org|net)\/images\/products\/(?:[^?#]*\/)?)([^/?#]+)((?:[?#].*)?)$/i;
/** Selected image (`front_en.103.400.jpg`) or raw upload (`3.400.jpg`, `3.jpg` = the original). */
const SELECTED = /^([a-z][a-z0-9_-]*\.\d+)\.(full|\d+)\.jpg$/i;
const RAW = /^(\d+)(?:\.(full|\d+))?\.jpg$/i;

/**
 * The URL with its size capped at MAX_IMAGE_PX: `.full` or any size over 400
 * → `.400`; a raw upload with no size (the original) → `.400`. Sizes ≤ 400,
 * non-OFF URLs and shapes we don't recognise come back unchanged: we never
 * guess. Non-strings → null. Never throws (rule 6).
 */
export function cappedImageUrl(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  const m = OFF_IMAGE_URL.exec(url);
  if (!m) return url;
  const [, dir, file, rest] = m;
  const sel = SELECTED.exec(file) ?? RAW.exec(file);
  if (!sel) return url;
  const [, stem, size] = sel;
  const tooBig = size === undefined || size.toLowerCase() === 'full' || Number(size) > MAX_IMAGE_PX;
  return tooBig ? `${dir}${stem}.${MAX_IMAGE_PX}.jpg${rest}` : url;
}
