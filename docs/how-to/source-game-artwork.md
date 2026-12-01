# Source game artwork

Games without artwork show a title tile (#387). This page is how to find
a real box image for them, in batches, with agents doing the searching
and a person approving every image (#388, ADR-0015). Never use AI-generated
or AI-edited images, not even for a while.

## Rules

**Source ladder.** Take the first one that works:

1. The publisher's press kit or media page, which is made for press use.
2. The publisher's product page.
3. The publisher's permission, when you ask them. Small publishers usually
   say yes.
4. A retailer's product photo of the box. These worked: boardgamebliss.com,
   gameology.com.au, zulusgames.com, nobleknight.com, miniaturemarket.com,
   zacatrus.es, shop.asmodee.ca, philibertnet.com, dungeonmarvels.com,
   juegosdelamesaredonda.com, tabletopmerchant.com, and the publisher's own
   shop. For a traditional game (checkers, dominoes, parchís, the goose
   game), a retailer's photo of a typical boxed set is fine.
5. A photo of our own copy.

**Never use:**

- BoardGameGeek: neither its images nor files named `pic1234567` or
  containing `bgg`. Some shops reuse those files.
- Wikimedia or Wikipedia images, until credits can be shown (#388 part 2).
- Search-engine thumbnails and caches, and Amazon, eBay or AliExpress.
- Watermarked images, shop banners laid over the box ("NEW EDITION"), fan
  art, and AI images.

**Quality:**

- The box front fills most of the frame.
- At least 500 px on the short side; 400 px is accepted.
- A flat front, or a slight three-quarter view. A steep angle is rejected.
- No glare, and nothing covering the art.
- The right product: not a sequel, a second edition with another name
  (*Glen More II*), or a different game with the same title (*Orchard*, the
  2018 solitaire game, is not HABA's).

**Record:** keep the image address as the artwork's source. The import
stores it in `GameArtwork.sourceUrl`, and a takedown
([handle-contact-email.md](handle-contact-email.md)) needs it.

## Steps

1. **List the games:** on a local copy of production, list the games whose
   `imageUrl` is empty, as `id | wikidataId or HAND | title | Spanish title |
   players`. Split them into batches of about 30.
2. **Search:** one agent per batch, using a cheaper model, with the rules
   above as its brief. It returns, per game, the image address, the page it
   came from, the ladder rung, and the size. Each address must be checked
   with `curl` (200 and `image/*`) and `sips` (size). Null is better than a
   doubtful image.
3. **Download and review:** fetch every image to a scratch folder. Drop any
   that break the rules by name (`bgg`, `pic…`, Wikimedia, Amazon), then lay
   them out on contact sheets: an HTML grid of 30, with the game id, title
   and size under each, screenshotted with Playwright. Look at every sheet.
   Reject wrong products, steep angles, banners, crops and boxes lost in a
   wide frame.
4. **Manifest:** write one JSON manifest per database, outside the
   repository, with `{ "source": "<image address>", "file": "<reviewed
   file>" }` per game. Key each game by its Wikidata ID, which is the same
   in every database. A hand entry has no Wikidata ID, so key it by its id
   in that database; dev ids differ, so map them by title.
5. **Import:** run `backend/scripts/import-artwork.mjs --manifest …`
   (after `npm --prefix backend run build`) on a local copy first. Then back
   up and run it on dev and production
   ([add-migration.md](add-migration.md), Production rollout). It fills only
   games that have no artwork yet.
6. **Leftovers:** games that fail twice stay on the title tile, and admins
   add them by hand (Administration → Games, "no artwork" filter).
