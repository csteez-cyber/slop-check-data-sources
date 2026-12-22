// Published copy of supabase/functions/_shared/offSearch.ts from Slop Check's private repository.
// EXCERPT: only the parts the catalogue import uses, unchanged.
// Generated, not edited by hand. Comments may mention planning notes that aren't published.

const LANG_PREFIX = /^[a-z]{2}:/;

/**
 * Brand matching key: language prefix stripped, lowercased, apostrophes
 * dropped, spaces/underscores → hyphens, hyphens collapsed and trimmed. OFF's
 * tags write an apostrophe-s as "-s" ("kellogg-s"), so a "-s" word is joined
 * back ("kelloggs") to match the display form "Kellogg's".
 */
export function brandKey(v: string | null | undefined): string | null {
  if (!v) return null;
  const k = v
    .trim()
    .replace(LANG_PREFIX, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .replace(/-s(?=-|$)/g, 's');
  return k || null;
}
