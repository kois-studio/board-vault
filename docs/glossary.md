# Board Vault glossary

Use these terms consistently in UI copy, API descriptions, tests, and future
product decisions.

| Term | Meaning | Avoid saying |
| --- | --- | --- |
| Group | A private workspace for one recurring game group. It owns shared decisions, sessions, and memory. | Community, public club |
| Group person | A person represented inside one group (`GroupPerson`). It is either `linked` to a member's account, or a `placeholder` with no account until someone who joins says “this is me” and takes it over (ADR-0027). The UI marks placeholders as “No account yet”. | Fake user, synthetic account, phantom member |
| Takeover | A member saying “this is me” about a group person without an account, which links that person and their history to the member's account (`GroupPersonTakeover`, ADR-0027). Anyone in the group can undo it for 30 days. | Claim (in the UI), merge |
| Shelf | One account's private list of games they can bring, labelled “My Games” in the Collection section. It is not automatically visible as a global catalogue. | Library (that is the group's tab), catalogue |
| Edition | A game's title in one language (`GameEdition`, ADR-0025): *Ciudadelas* in Spanish, *Citadelles* in French. It has no artwork, publisher or year of its own. Someone who owns the game can say which edition their copy is. People see it as the **language** of their copy (“Your copy is in: English · Español · Deutsch”), and the game's titles in other languages as “Also known as” (#412). “Edition” stays the word in Administration, the API, and these docs. | Edition, version or release in member-facing text: they suggest a 2nd edition or a big box |
| Shared shelf | The group view derived from member-owned games and group-scoped ownership records. It is the input to recommendations and planning. | Marketplace, public library |
| Session | One planned or completed game night. The API still contains historical `Meet` names for compatibility. | Event when discussing game-night state |
| Shortlist | The games a group has chosen to consider for a session. A shortlisted game is not necessarily played. | Final selection |
| Played | A game recorded as actually played during a session. This is the source for history and memory. | Planned, attended |
| Skipped | A game that was planned or shortlisted but was not played. It remains useful context and is not deleted history. | Failed, removed |
| History | The durable record of completed sessions, games, participants, and notes that helps the group decide later. | Activity feed |
| Interest | A member's explicit signal that the group should consider acquiring a game nobody in the group currently owns. | Wishlist, purchase intent |
| Decision | The group owner's current resolution for an acquisition candidate: open, planned, or not now. It is a group coordination state, not a purchase record. | Order, transaction |

When a phrase must be shortened, prefer “person in this group” in explanatory
copy and “group person” in labels, API names, and documentation. In the UI the
private list is “My Games” inside the “Collection” section; in documentation
and API descriptions keep “shelf” for it and “shared shelf” for the group view.

The Spanish, French, German, and Italian words for these terms, and the tone
in each language, are in the [translation glossary](i18n.md#glossary).

## Pricing and currency boundary

Board Vault does not currently display purchase prices or claim to support a marketplace currency model. The group acquisition board records shared interest and a group decision only; it never represents a price, payment, retailer offer, or purchase commitment.

Any future price UI must first define the supported locale and currency, the authoritative price source, the timestamp/expiry semantics, tax and shipping treatment, and the fallback when a price is unavailable. Until that decision is documented and implemented, product surfaces must not show a hard-coded currency symbol or purchase amount.
