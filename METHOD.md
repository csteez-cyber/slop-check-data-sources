# Method: how Slop Check derives its data from Open Food Facts

This is the method behind the [data sources page](README.md), published under ODbL 1.0 §4.6(b). It describes what's built from Open Food Facts data and how. The code that implements the bulk catalogue will be added here before its first import.

## 1. Per-product cache

1. A product's barcode is checked (8 to 14 digits).
2. If we hold a response for it that's under 30 days old and was requested with the current field list, that's used.
3. Otherwise we request `https://world.openfoodfacts.org/api/v2/product/<barcode>.json` with the field list on the data sources page, and store the response body as received, keyed by barcode, with the time it was fetched.
4. Requests identify themselves with the User-Agent `SlopCheck/<version> (slopcheck.support@gmail.com)` and stay within Open Food Facts' published rate limits.

Nothing is edited, merged or filled in. If a field is missing, it stays missing, and the app says the result is estimated.

## 2. Bulk catalogue (not in use yet)

### 2.1 Reading the export

- The full export is streamed, never stored whole. A run that doesn't reach a clean end of file is retried once, then abandoned; the previous catalogue stays in place.
- Each change file is downloaded and checked (its size against `Content-Length`, and a gzip integrity test) before it's read. An empty change file is valid.
- The full export and the change files go through **one** mapping, so both give exactly the same fields.

### 2.2 Which rows

- A row is kept if its `countries_tags` include a catalogue country (listed on the data sources page), with or without ingredients.
- Rows without a valid barcode, or that can't be parsed as JSON, are skipped and counted.

### 2.3 Which fields, and the transforms

The fields kept and every transform are listed on the data sources page. In detail:

- **Nutrients:** for each per-100 g key, the product's own `nutriments` value is used when present. Otherwise, if the product has the newer `nutrition.aggregated_set` block given per 100 g or per 100 ml, its value is used, but only when the unit is the one the key expects. Anything else stays missing.
- **Images:** the front image URL is built from `images.selected.front.<language>.rev`, as `…/<barcode path>/front_<language>.<rev>.400.jpg`, and `….200.jpg` for the small one. Full-size images are never used.
- **Lookup keys:** brand and name are lower-cased and stripped of punctuation. The name key is also plural-folded, with filler words and pack sizes dropped. These keys are only used to match products; they replace nothing.

### 2.4 Applying change files

- Change files are sorted by the start time in their file name, and applied only if each one starts where the last applied one ended.
- If no import has succeeded in the last 14 days (Open Food Facts keeps change files for 14 days), or the next file is missing, a full rebuild runs instead.
- A row replaces the stored one only if its `last_modified_t` is the same or newer, so applying a file twice changes nothing.
- A product that no longer has any catalogue country is removed.
- After a full rebuild, every change file that ends after the export's time is applied again.

### 2.5 Safety checks

A full rebuild is abandoned, leaving the previous catalogue in place, if the export didn't end cleanly, if the rows written don't match the rows read, if the row count differs from the live catalogue's by more than 15 %, or if the database would run short of space.

## 3. What isn't derived from Open Food Facts

Slop Check's scores, breakdowns, written analyses and alternative rankings are our own work, produced from this data. They're stored separately and aren't part of the derived database.
