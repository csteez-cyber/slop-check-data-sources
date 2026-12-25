// Published copy of supabase/functions/_shared/catalogCodes.ts from Slop Check's private repository.
// The whole file, unchanged.
// Generated, not edited by hand. Comments may mention planning notes that aren't published.

/**
 * The catalogue's barcode rules, shared by the importer and the catalogue
 * reader (plans/c4-importer.md §2.6, plans/c6-catalog-source.md §4.1). Pure.
 */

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
 * The catalogue codes to try for a scanned barcode, the exact one first.
 * OFF stores a UPC-A as 13 digits with a leading 0; a phone may scan the 12.
 */
export function catalogLookupCodes(scanned: unknown): string[] {
  const c = catalogCode(scanned);
  if (c === null) return [];
  if (c.length === 12) return [c, `0${c}`];
  if (c.length === 13 && c.startsWith('0')) return [c, c.slice(1)];
  return [c];
}
