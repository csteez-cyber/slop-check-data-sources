# Method: how Slop Check derives its data from Open Food Facts

This is the method behind the [data sources page](README.md), published under ODbL 1.0 §4.6(b). It describes what's built from Open Food Facts data and how. The code that implements the bulk catalogue is in [`code/`](code/README.md).

## 1. Per-product cache

1. A product's barcode is checked (8 to 14 digits).
2. If we hold a response for it that's under 30 days old and was requested with the current field list, that's used.
3. Otherwise we request `https://world.openfoodfacts.org/api/v2/product/<barcode>.json` with the field list on the data sources page, and store the response body as received, keyed by barcode, with the time it was fetched.
4. Requests identify themselves with the User-Agent `SlopCheck/<version> (slopcheck.support@gmail.com)` and stay within Open Food Facts' published rate limits.

Nothing is edited, merged or filled in. If a field is missing, it stays missing, and the app says the result is estimated.

## 2. Bulk catalogue (imported, not used by the app yet)

### 2.1 Reading the export

- The full export is streamed, never stored whole; only the rows kept go to a temporary file. A run that doesn't reach a clean end of file is retried once, then abandoned; the previous catalogue stays in place.
- Each change file is downloaded and checked (its size against `Content-Length`, and a gzip integrity test) before it's read. An empty change file is valid.
- Requests identify themselves with the User-Agent `SlopCheck-catalog/<version> (slopcheck.support@gmail.com)`, one at a time.
- The full export and the change files go through **one** mapping, so both give exactly the same fields.

### 2.2 Which rows

- A row is kept if its `countries_tags` include a catalogue country (listed on the data sources page), with or without ingredients.
- A barcode is valid when, after trimming spaces, it is 8, 12, 13 or 14 digits. Apart from that trimming it is stored exactly as Open Food Facts has it (no padding, leading zeros kept).
- Rows without a valid barcode, that can't be parsed as JSON, or whose whole line is over 10 times the longest seen when the limits were set, are skipped and counted.
- A row with an implausibly large field (over 10 times the largest seen when the limits were set) is skipped whole if the field is used for scoring (additives, ingredients, nutrients, NOVA group, Nutri-Score grade, categories or countries), because dropping only that field could make a product look cleaner than it is. A display-only field over its limit (images, stores, labels, brand, name) is dropped on its own and the row is kept.
- If the full export or a change file lists a product more than once, the most recently modified version is used.

### 2.3 Which fields, and the transforms

The fields kept and every transform are listed on the data sources page. In detail:

- **Nutrients:** for each per-100 g key, the product's own `nutriments` value is used when present. Otherwise, if the product has the newer `nutrition.aggregated_set` block given per 100 g or per 100 ml, its value is used if it is **for the food as sold** (stated, or no preparation given; never as prepared), not negative, and not marked as an **estimate**. Open Food Facts marks a value it worked out from the ingredients with the source "estimate"; it isn't on the label, so it's skipped. A value with any other source, or none stated, is used. Its unit must be the one the key expects, or not stated; milligrams and micrograms are converted to grams. Anything else stays missing.
- **Images:** the front image URL is built from the front image's revision, as `…/<barcode path>/front_<language>.<rev>.400.jpg`, and `….200.jpg` for the small one. The language is the product's own, or the only front image there is; with several and none in the product's language, there's no image. Both of Open Food Facts' image formats (`images.selected.front.<language>` and the older `images.front_<language>`) are read. The barcode path is the barcode padded with zeros to 13 digits, split 3/3/3/rest. Full-size images are never used.
- **Lookup keys:** the brand key is the first brand, lower-cased, with any language prefix and apostrophes removed and spaces turned into hyphens. The name key is the name lower-cased, with accents, punctuation, filler words and pack sizes removed and plurals folded. These keys are only used to match products; they replace nothing.
- **Search columns:** countries, categories, NOVA group, Nutri-Score grade and ingredient count are also copied into their own columns. A value that isn't valid there (such as a NOVA group outside 1–4, or a grade outside a–e like "unknown") is left empty in the column; the product's own fields keep what Open Food Facts has. The scan count and modification time are kept only in their own columns; a modification time before 2012 or more than a day ahead is left empty.

### 2.4 Applying change files

- Change files are sorted by the start time in their file name and applied one at a time, oldest first. The first must start no later than the point the catalogue is up to date to, and each one after it must start where the previous one ended.
- If the catalogue is more than 14 days behind (Open Food Facts keeps change files for 14 days), or a file is missing from the sequence, a full rebuild runs instead. Otherwise, if the list of change files can't be read, nothing is changed.
- A row replaces the stored one only if its `last_modified_t` is the same or newer, so applying a file twice changes nothing.
- A product that no longer has any catalogue country is removed, but only if that change is at least as new as the stored row. A change-file row for a catalogue product that is skipped for an implausibly large field also removes the stored product, on the same condition, rather than leave it stale.
- After a full rebuild, every change file that ends later than 24 hours before the export's time is applied again (the export is written over several hours).

### 2.5 Safety checks

A full rebuild is loaded next to the live catalogue and replaces it in one step. It is abandoned, leaving the previous catalogue in place, if:

- the export didn't end cleanly;
- the export's format has changed (barcode, countries or modification time missing from more than 1 % of the first 1,000 rows);
- the number of rows loaded doesn't match the number sent;
- the row count differs from the live catalogue's by more than 15 % (the first rebuild needs at least 30,000 rows instead);
- the import is far larger than expected, or the database would run short of space;
- the live catalogue is too busy to be replaced.

A full rebuild or a change file is also abandoned, and nothing from that file is applied, if too many catalogue-country rows were skipped for implausibly large fields: more than 20, or 0.5 % of that file's catalogue-country rows, whichever is higher.

## 3. What isn't derived from Open Food Facts

Slop Check's scores, breakdowns, written analyses and alternative rankings are our own work, produced from this data. They're stored separately and aren't part of the derived database.
