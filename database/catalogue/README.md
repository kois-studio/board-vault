# Catalogue seed data

Games picked from [Wikidata](https://www.wikidata.org) to seed the catalogue
(ADR-0030, #358). Wikidata's data is CC0; these files hold no personal
details, and nothing at runtime reads them.

| File | What it is |
| --- | --- |
| `wikidata-candidates.json` | Generated. The games to import, best known first. Do not edit by hand: a rerun overwrites it. |
| `wikidata-review.json` | Hand-written. Review decisions the script applies on every run: `exclude` (item → why it is left out) and `override` (item → fields that replace Wikidata's: `title`, `titleLanguage`, `otherTitles`, `minPlayers`, `maxPlayers`, `durationMinutes`, and `matchTitles`: other names the import finds an existing game by, such as Clue for Cluedo, never written as titles). An empty override marks an item as checked. |
| `wave-2.json` | Hand-written (#389). The second wave: `items`, Wikidata IDs picked by hand from the coverage check's misses, and `hand`, games Wikidata has no item for, with facts from publisher pages. |
| `wave-2-candidates.json` | Generated from `wave-2.json` by `wikidata-candidates.mjs --items`, in the same shape as `wikidata-candidates.json`. Do not edit by hand. |
| `coverage-list.json` | Hand-written (#389). Popular base games people look for first, with the local names they search by. `catalogue-coverage.mjs` reports which a database has. |
| `local-titles.json` | Hand-written (#413). Published titles in other languages that the game lacks, such as *Pócimas y Brebajes* for The Quacks of Quedlinburg, each with the page it was read from (publisher, shop or Wikipedia; never BoardGameGeek). An entry names its game by `wikidataId`, or by `game`, a title it already has. Only titles that differ belong here: a Spanish box that says *Azul* needs no entry, because a game without a Spanish edition shows its primary title. Applied with `import-local-titles.mjs`, as in the how-to below. |

## Regenerate

```shell
node database/scripts/wikidata-candidates.mjs            # up to 400 candidates
node database/scripts/wikidata-candidates.mjs --limit 600
```

It sends a few queries to the Wikidata Query Service, takes under a minute,
and gives the same file for the same Wikidata data.

A picked list skips the ranking:

```shell
node database/scripts/wikidata-candidates.mjs --items database/catalogue/wave-2.json --out database/catalogue/wave-2-candidates.json
```

It fails on an item with no title in our languages until `wikidata-review.json` gives one.

## Coverage

```shell
node database/scripts/catalogue-coverage.mjs <local SQLite copy> --missing
```

It prints the listed games the database lacks and the share it has. Run it on a restored backup, never on production. The next wave starts from its misses.

## Review

The script drops a trailing Wikipedia disambiguation from every title
("Mombasa (gioco)" → "Mombasa") and starts each with a capital letter.

Each candidate has the primary `title` in `titleLanguage`, `otherTitles`
only where a language's title differs, player counts, `durationMinutes`
(NULL when Wikidata has none), `year`, the number of `awards` and of
Wikipedia `sitelinks`. Candidates the script is unsure about carry `check`:
the same title as another candidate, no English title, more than 20 players,
one exact player count, or a title that may name an edition.

Read the diff in the pull request. For anything wrong, add an `exclude` or
an `override` to `wikidata-review.json` and regenerate, until no candidate
has `check`. The import (#361) only reads the generated file.

## Import

`database/scripts/import-wikidata-catalogue.mjs` writes the file into a
database: dry run by default, `--apply` to write. How and when to run it:
[docs/how-to/import-wikidata-catalogue.md](../../docs/how-to/import-wikidata-catalogue.md).
