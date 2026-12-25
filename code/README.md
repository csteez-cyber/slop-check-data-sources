# The bulk catalogue import code

This is the code behind the bulk catalogue described in [METHOD.md](../METHOD.md) §2. It's a copy of what Slop Check runs, published so the filters and transforms can be checked line by line. A test in our private repository flags any difference between these copies and the real code.

It's here to be read, not run: the database layer isn't included.

## Where to start

| File | What it does | Published |
|---|---|---|
| [`offCatalogCore.ts`](scripts/offCatalogCore.ts) | The filters, transforms, size limits, change-file order and safety checks | whole |
| [`off-catalog-import.ts`](scripts/off-catalog-import.ts) | Downloads the export and change files and runs the steps in order | whole |
| [`catalogCodes.ts`](supabase/functions/_shared/catalogCodes.ts) | The barcode rule: which codes are kept, and the 12 and 13-digit forms of one barcode | whole |
| [`offCatalogConfig.ts`](supabase/functions/_shared/offCatalogConfig.ts) | Catalogue countries, extra fields and source URLs | whole |
| [`offValues.ts`](supabase/functions/_shared/offValues.ts) | Small value parsers and the 400 px image cap | whole |
| [`offContact.ts`](supabase/functions/_shared/offContact.ts) | The contact address in our User-Agent | whole |
| [`off.ts`](supabase/functions/_shared/off.ts) | The field list, the nutrient conversion and the product normaliser | excerpt |
| [`offSearch.ts`](supabase/functions/_shared/offSearch.ts) | The brand lookup key | excerpt |
| [`alternatives.ts`](supabase/functions/_shared/alternatives.ts) | The name lookup key | excerpt |

The excerpts leave out app code the import doesn't use.

## Not included

- `offCatalogDb.ts` and the database functions it calls. They load the rows, replace the catalogue and apply change files, as METHOD.md §2.4 and §2.5 describe. They decide which stored rows are replaced or removed, by the rules in METHOD.md §2.4, but don't change any Open Food Facts value.
- Our scoring and alternatives ranking, which aren't part of the derived database.

## Good to know

- `auRows` and `AU` in the code mean rows from a catalogue country. Australia is the only one today.
- The `--snapshot` option writes a private test file that also covers the United States, the United Kingdom and France. It's made on a temporary GitHub runner and used only for our own tests. It isn't loaded into the catalogue.
