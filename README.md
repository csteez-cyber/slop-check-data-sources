# Slop Check: data sources

Slop Check is a mobile app that scores packaged food. This page says where its product data comes from, what we keep, and how we derive it. It's also how we meet the share-alike terms of the Open Database License: we publish the method here rather than the derived database itself (ODbL 1.0, §4.6(b)), and the database is available on request (below).

## Attribution

Slop Check contains data from [Open Food Facts](https://openfoodfacts.org), available under the [Open Database License (ODbL 1.0)](https://opendatacommons.org/licenses/odbl/1-0/). Individual contents of the database are available under the [Database Contents License (DbCL 1.0)](https://opendatacommons.org/licenses/dbcl/1-0/). Product photos are from Open Food Facts under [Creative Commons Attribution-ShareAlike (CC BY-SA)](https://creativecommons.org/licenses/by-sa/3.0/).

In the app, every product screen links to that product's page on Open Food Facts, which credits its data and photos.

Slop Check isn't affiliated with or endorsed by Open Food Facts.

## What we use it for

We use Open Food Facts data to compute Slop Check's own scores and to find alternatives in the same category. Our scores, breakdowns and written analyses are our own work, produced from Open Food Facts data. They aren't part of the Open Food Facts database, and our points are not Nutri-Score grades.

As Open Food Facts says of its data: "The information and data is provided only for indicative information. It can contain errors and must not be used for medical purposes." Slop Check is satire and general information, not medical, dietary or nutritional advice.

## Per-product cache (`off_product`)

- **What it is:** the Open Food Facts API's response for one product, stored **verbatim**, by barcode.
- **When:** when someone opens a product in the app (by scan or search), or when a product is considered as an alternative.
- **Source:** `https://world.openfoodfacts.org/api/v2/product/<barcode>.json`, asking for these fields only:
  <!-- generated:product-fields -->
  - `code`
  - `product_name`
  - `brands`
  - `brand_owner`
  - `owner`
  - `ingredients_text`
  - `additives_tags`
  - `nova_group`
  - `nova_groups_tags`
  - `nutriscore_grade`
  - `nutriments`
  - `categories_tags`
  - `countries_tags`
  - `stores_tags`
  - `ingredients_n`
  - `unknown_ingredients_n`
  - `ingredients_tags`
  - `labels_tags`
  - `image_front_url`
  - `image_front_small_url`
  - `image_url`
  <!-- /generated:product-fields -->
- **Kept:** indefinitely. A stored response is refetched the next time the app needs it if it's more than 30 days old, or if the field list above has changed.
- **No corrections:** we never edit Open Food Facts data. Missing values stay missing.
- **Kept separate:** this table holds Open Food Facts data only. Our scores and analyses live in a separate table and never copy its ingredients or nutrients.

## Bulk catalogue (`off_catalog`)

**Imported, but not used by the app yet.** The first import ran on 2026-12-22. The app doesn't read the catalogue yet; this section will say when it does.

- **Source:** the Open Food Facts full export, [`openfoodfacts-products.jsonl.gz`](https://static.openfoodfacts.org/data/openfoodfacts-products.jsonl.gz), and the daily change files listed in [`delta/index.txt`](https://static.openfoodfacts.org/data/delta/index.txt).
- **Schedule** (automatic since December 2026):
  - a full rebuild on the 1st of each month;
  - a daily check for new change files, applied in timestamp order;
  - a full rebuild instead whenever the catalogue is over 14 days behind (Open Food Facts keeps change files for 14 days), or a change file is missing;
  - products deleted on Open Food Facts are removed at the next full rebuild.
- **Filter:** products whose `countries_tags` include one of these countries, with or without ingredients:
  <!-- generated:catalog-countries -->
  - Australia (`en:australia`)
  <!-- /generated:catalog-countries -->
- **Fields kept:**
  <!-- generated:catalog-fields -->
  - Every field in the per-product list above, plus `ingredients_text_en`.
  - Kept in their own columns: `unique_scans_n`, `last_modified_t`.
  <!-- /generated:catalog-fields -->
- **Transforms:**
  - `nutriments` trimmed to the per-100 g keys we use. For products that only have Open Food Facts' newer `nutrition` block, the per-100 g (or per-100 ml) aggregated values are used, with a unit check, and only when they're for the food **as sold**, never as prepared;
  - front image URLs built from the `images` record the way the Open Food Facts API builds them, at the 400 px and 200 px sizes (never full size);
  - NUL bytes stripped;
  - rows without a valid barcode (8, 12, 13 or 14 digits, stored as Open Food Facts has it), or that can't be parsed, are skipped;
  - size limits: a row with an implausibly large field we score on (such as additives, ingredients or nutrients) is skipped whole, because dropping only that field could make a product look cleaner than it is. An implausibly large display-only field (images, stores, labels, brand or name) is dropped and the row kept;
  - some fields also copied into their own columns for searching, where a value that isn't valid (such as `nutriscore_grade` "unknown") is left empty;
  - two lookup keys derived from brand and name (both lower-cased; the name also has punctuation, filler words and pack sizes removed and plurals folded).
- **No corrections:** we never edit Open Food Facts data. Missing values stay missing.
- **Category taxonomy:** a trimmed copy of Open Food Facts' category taxonomy (parents and origin groupings) will be used to widen the alternatives search.
- **The code:** the import script, its filters and its transforms are in [`code/`](code/README.md). [METHOD.md](METHOD.md) describes them in words.

## On request

The full derived database, and the date of the export it was built from, are available free on request, under the ODbL. Write to **slopcheck.support@gmail.com**.

## Last updated

2026-12-25
