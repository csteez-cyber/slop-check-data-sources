// Published copy of supabase/functions/_shared/alternatives.ts from Slop Check's private repository.
// EXCERPT: only the parts the catalogue import uses, unchanged.
// Generated, not edited by hand. Comments may mention planning notes that aren't published.

import { normaliseKeyPart } from './off.ts';

const NAME_FILLER = new Set(['original', 'classic', 'the', 'pack']);

const UNIT = /^(pk|pack|x|g|kg|ml|l)$/;

const SIZE_TOKEN = /^(\d+(pk|pack|x|g|kg|ml|l)|x\d+)$/;

/**
 * A product name folded for "close name" matching: the productKey normaliser,
 * then filler words (original, classic, the, pack), pack counts and weights
 * dropped, and a plural `s` folded on words of 4+ letters ("tams" → "tam",
 * not "glass"). "Tim Tams Original 200g" → "tim tam". Null if nothing is left.
 */
export function foldName(name: string | null): string | null {
  const n = normaliseKeyPart(name);
  if (!n) return null;
  const toks = n.split(' ');
  const out: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (NAME_FILLER.has(t) || SIZE_TOKEN.test(t)) continue;
    if (/^\d+$/.test(t) && UNIT.test(toks[i + 1] ?? '')) {
      i++; // "200 g"
      continue;
    }
    out.push(t.length >= 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);
  }
  return out.length ? out.join(' ') : null;
}
