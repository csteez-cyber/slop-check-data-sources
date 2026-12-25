// Published copy of supabase/functions/_shared/off.ts from Slop Check's private repository.
// EXCERPT: only the parts the catalogue import uses, unchanged.
// Generated, not edited by hand. Comments may mention planning notes that aren't published.

import { cappedImageUrl, firstBrand, isRecord, num, type NovaGroup, type NutriscoreGrade, parseNovaTag, parseNutriscore, str, strArray, toNova } from './offValues.ts';

export interface Nutrients100g {
  sugars: number | null;
  saturatedFat: number | null;
  /** Grams per 100g. Derived from salt / 2.5 when sodium is absent. */
  sodium: number | null;
  /** Grams per 100g. Derived from sodium * 2.5 when salt is absent. */
  salt: number | null;
}

/** A normalised OFF product. `null` always means "not supplied by OFF". */
export interface OffProduct {
  barcode: string;
  name: string | null;
  /** First brand from OFF's comma-separated `brands` string. */
  brand: string | null;
  /** OFF `brand_owner`: company name as entered by contributors/producers. */
  brandOwner: string | null;
  /** OFF `owner`: an OFF organisation id (e.g. "org-arnotts"), NOT a parent company. */
  owner: string | null;
  ingredientsText: string | null;
  /**
   * Raw `additives_tags`. `null` = field absent (unknown);
   * `[]` = OFF analysed the product and found none.
   */
  additivesTags: string[] | null;
  novaGroup: NovaGroup | null;
  nutriscoreGrade: NutriscoreGrade | null;
  nutrients: Nutrients100g;
  categoriesTags: string[];
  /** OFF `countries_tags`, e.g. ['en:australia']: where contributors saw it on sale. */
  countriesTags: string[];
  /**
   * OFF `stores_tags`, lowercased with any language prefix stripped
   * ('Aldi' → 'aldi'). Contributor-entered, often missing.
   */
  storesTags: string[];
  /** OFF `ingredients_n`: ingredients OFF parsed out of the text. */
  ingredientsN: number | null;
  /** OFF `unknown_ingredients_n`: parsed ingredients OFF's taxonomy didn't recognise. */
  unknownIngredientsN: number | null;
  /**
   * OFF `ingredients_tags`, language-normalised ('en:maltitol', 'en:sunflower-oil').
   * Includes parent tags; NOT in label order. Used by the Looksmaxx Lens.
   */
  ingredientsTags: string[];
  /**
   * OFF `labels_tags`, lowercased ('en:unpasteurized', 'fr:lait-cru'). Taxonomy
   * tags plus contributors' free-text labels. `[]` when absent (cached rows from
   * before alt-6 never requested it). Used by the raw-dairy candidate filter.
   */
  labelsTags: string[];
  /** Grams of protein per 100 g (or 100 ml). */
  protein100g: number | null;
  /** kcal per 100 g (or 100 ml); from energy-kcal, else kJ ÷ 4.184. */
  energyKcal100g: number | null;
  images: {
    front: string | null;
    frontSmall: string | null;
    any: string | null;
  };
  /**
   * Where the per-100 g nutrients came from (nutrientsPer100g): OFF's legacy
   * `nutriments.*_100g` keys, its newer `nutrition.aggregated_set` block, both
   * (key by key), or neither. Optional so hand-built fixtures needn't set it.
   */
  nutrientSource?: NutrientSource;
}

/**
 * Every field we request per product. Listed on the public Data sources page
 * (data-sources/README.md); scripts/dataSourcesPage.test.ts fails if the two
 * drift apart. Regenerate the page with `npm run data-sources:write`.
 */
export const PRODUCT_FIELD_LIST = [
  'code',
  'product_name',
  'brands',
  'brand_owner',
  'owner',
  'ingredients_text',
  'additives_tags',
  'nova_group',
  'nova_groups_tags',
  'nutriscore_grade',
  'nutriments',
  'categories_tags',
  'countries_tags',
  'stores_tags',
  'ingredients_n',
  'unknown_ingredients_n',
  'ingredients_tags',
  'labels_tags',
  'image_front_url',
  'image_front_small_url',
  'image_url',
] as const;

/** 'Aldi', 'en:aldi-australia', 'Coles Supermarkets' → 'aldi', 'aldi-australia', 'coles-supermarkets'. */
export function normaliseStoreTags(v: unknown): string[] {
  const out: string[] = [];
  for (const t of strArray(v) ?? []) {
    const n = t
      .toLowerCase()
      .replace(/^[a-z]{2}:/, '')
      .replace(/[\s_]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * The per-100 g nutrient keys the scorer and Lens read, without the `_100g` suffix.
 * `energy` is kJ, as in OFF's legacy `energy_100g`.
 */
export const NUTRIENT_KEYS = ['energy-kcal', 'energy-kj', 'energy', 'sugars', 'saturated-fat', 'salt', 'sodium', 'proteins'] as const;

export type NutrientKey = (typeof NUTRIENT_KEYS)[number];

export type NutrientSource = 'legacy' | 'nutrition' | 'mixed' | 'none';

/** The unit each key is reported in, as `nutriments.*_100g` uses it. */
const NUTRIENT_UNIT: Readonly<Record<NutrientKey, 'g' | 'kJ' | 'kcal'>> = {
  'energy-kcal': 'kcal',
  'energy-kj': 'kJ',
  energy: 'kJ',
  sugars: 'g',
  'saturated-fat': 'g',
  salt: 'g',
  sodium: 'g',
  proteins: 'g',
};

/** A value from the new block in the legacy unit, or null if the unit isn't one we can trust. */
function blockValue(entry: unknown, want: 'g' | 'kJ' | 'kcal'): number | null {
  if (!isRecord(entry)) return null;
  if (entry.source === 'estimate') return null; // OFF worked it out from the ingredients; it's not on the label
  const v = num(entry.value);
  if (v === null || v < 0) return null;
  const unit = str(entry.unit);
  if (unit === null || unit === want) return v; // OFF omits the unit when it's the default
  if (want === 'g' && unit === 'mg') return v / 1000;
  if (want === 'g' && (unit === 'µg' || unit === 'mcg')) return v / 1_000_000;
  return null;
}

/**
 * Per-100 g nutrients from an OFF product, whichever format it's in
 * (plans/off-catalogue.md §1.5, finding 2). OFF is migrating products from the
 * legacy `nutriments.<key>_100g` fields to a `nutrition.aggregated_set` block;
 * the bulk exports carry one or the other, never both. The API v2 still answers
 * in the legacy form, so off_product payloads are legacy today — this keeps
 * analyze working if that changes, and it is the importer's converter.
 *
 * Key by key: the legacy value wins; otherwise the block's value when the block
 * is per 100 g or per 100 ml (OFF's `_100g` means either), is for the food as
 * sold (`preparation` "as_sold" or absent; a "prepared" block describes the food
 * after preparation, and the API leaves `nutriments` empty for it), its `source`
 * isn't "estimate" (OFF's guess from the ingredients, which the API v2 leaves out
 * too), and its unit converts. Anything else stays missing: never guessed (rule 6).
 * Returns legacy-shaped keys (`sugars_100g`, …) for exactly NUTRIENT_KEYS.
 */
export function nutrientsPer100g(product: unknown): { values: Partial<Record<`${NutrientKey}_100g`, number>>; source: NutrientSource } {
  const values: Partial<Record<`${NutrientKey}_100g`, number>> = {};
  if (!isRecord(product)) return { values, source: 'none' };
  const legacy = isRecord(product.nutriments) ? product.nutriments : {};
  const nutrition = isRecord(product.nutrition) ? product.nutrition : null;
  const agg = nutrition && isRecord(nutrition.aggregated_set) ? nutrition.aggregated_set : null;
  const per = agg ? str(agg.per) : null;
  const asSold = agg ? !('preparation' in agg) || agg.preparation === 'as_sold' : false;
  const block = agg && asSold && (per === '100g' || per === '100ml') && isRecord(agg.nutrients) ? agg.nutrients : null;

  let fromLegacy = 0;
  let fromBlock = 0;
  for (const k of NUTRIENT_KEYS) {
    const old = num(legacy[`${k}_100g`]);
    if (old !== null) {
      values[`${k}_100g`] = old;
      fromLegacy++;
      continue;
    }
    const v = block ? blockValue(block[k], NUTRIENT_UNIT[k]) : null;
    if (v !== null) {
      values[`${k}_100g`] = v;
      fromBlock++;
    }
  }
  const source: NutrientSource = fromBlock === 0 ? (fromLegacy === 0 ? 'none' : 'legacy') : fromLegacy === 0 ? 'nutrition' : 'mixed';
  return { values, source };
}

function energyKcal(nutr: Record<string, unknown>): number | null {
  const kcal = num(nutr['energy-kcal_100g']);
  if (kcal !== null) return kcal;
  // `energy_100g` is kJ in OFF; `energy-kj_100g` when split out.
  const kj = num(nutr['energy-kj_100g']) ?? num(nutr['energy_100g']);
  return kj === null ? null : kj / 4.184;
}

export function normaliseProduct(raw: unknown, fallbackBarcode = ''): OffProduct | null {
  try {
    const root = isRecord(raw) ? raw : null;
    if (!root) return null;
    const p = isRecord(root.product) ? root.product : root;

    const barcode = str(p.code) ?? str(root.code) ?? fallbackBarcode;
    const { values: nutr, source: nutrientSource } = nutrientsPer100g(p);

    let sodium = num(nutr['sodium_100g']);
    let salt = num(nutr['salt_100g']);
    if (sodium === null && salt !== null) sodium = salt / 2.5;
    if (salt === null && sodium !== null) salt = sodium * 2.5;

    const novaTags = strArray(p.nova_groups_tags);

    return {
      barcode,
      name: str(p.product_name),
      brand: firstBrand(p.brands),
      brandOwner: str(p.brand_owner),
      owner: str(p.owner),
      ingredientsText: str(p.ingredients_text),
      additivesTags: strArray(p.additives_tags),
      novaGroup: toNova(p.nova_group) ?? parseNovaTag(novaTags?.[0]),
      nutriscoreGrade: parseNutriscore(p.nutriscore_grade),
      nutrients: {
        sugars: num(nutr['sugars_100g']),
        saturatedFat: num(nutr['saturated-fat_100g']),
        sodium,
        salt,
      },
      categoriesTags: strArray(p.categories_tags) ?? [],
      countriesTags: strArray(p.countries_tags) ?? [],
      storesTags: normaliseStoreTags(p.stores_tags),
      ingredientsN: num(p.ingredients_n),
      unknownIngredientsN: num(p.unknown_ingredients_n),
      ingredientsTags: (strArray(p.ingredients_tags) ?? []).map((t) => t.toLowerCase()),
      labelsTags: (strArray(p.labels_tags) ?? []).map((t) => t.toLowerCase()),
      protein100g: num(nutr['proteins_100g']),
      energyKcal100g: energyKcal(nutr),
      images: {
        // Never larger than 400px (plans/off-attribution.md (c)).
        front: cappedImageUrl(str(p.image_front_url)),
        frontSmall: cappedImageUrl(str(p.image_front_small_url)),
        any: cappedImageUrl(str(p.image_url)),
      },
      nutrientSource,
    };
  } catch {
    return null;
  }
}

/** The productKey normaliser for one part (brand or name); exported for name folding in alternatives. */
export function normaliseKeyPart(v: string | null): string {
  if (!v) return '';
  return v
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip diacritics
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '') // strip punctuation (incl. ’ and ')
    .replace(/\s+/g, ' ')
    .trim();
}
