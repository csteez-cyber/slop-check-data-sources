// Published copy of supabase/functions/_shared/offCatalogConfig.ts from Slop Check's private repository.
// The whole file, unchanged.
// Generated, not edited by hand. Comments may mention planning notes that aren't published.

/**
 * OFF catalogue constants (plans/off-catalogue.md). Not used by any function
 * yet: the importer (C4) and alternatives (C6+) will read them. They're here
 * now because the public Data sources page lists them
 * (scripts/dataSourcesPage.test.ts keeps the two in step).
 */

/** Countries whose products are imported (D9: AU only for now, §7). */
export const CATALOG_COUNTRIES = ['en:australia'] as const;

/** Display names for the Data sources page. One per CATALOG_COUNTRIES entry. */
export const CATALOG_COUNTRY_NAMES: Record<(typeof CATALOG_COUNTRIES)[number], string> = {
  'en:australia': 'Australia',
};

/** Kept in the payload on top of PRODUCT_FIELD_LIST (D3). */
export const CATALOG_EXTRA_FIELDS = ['ingredients_text_en'] as const;

/** Extracted into their own columns, not the payload (§1.1). */
export const CATALOG_EXTRACTED_FIELDS = ['unique_scans_n', 'last_modified_t'] as const;

/** OFF keeps delta files this long (gate 1, answer 1). Over it since the last success → full import (§1.3). */
export const OFF_DELTA_RETENTION_DAYS = 14;

/** The full export and the delta index (C2, §1.5). */
export const OFF_FULL_EXPORT_URL = 'https://static.openfoodfacts.org/data/openfoodfacts-products.jsonl.gz';
export const OFF_DELTA_INDEX_URL = 'https://static.openfoodfacts.org/data/delta/index.txt';
