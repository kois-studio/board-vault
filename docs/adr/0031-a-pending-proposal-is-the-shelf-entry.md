# ADR: A pending proposal is the shelf entry

- **Status:** Accepted
- **Date:** 2026-12-01
- **Supersedes:** None
- **Superseded by:** None

## Context

A game missing from the catalogue is proposed with `addTo` (`shelf`,
`wishlist`, or neither). Until now the game reached the proposer's shelf or
wishlist only when an admin approved it, which could take days. Meanwhile the
person couldn't see the game they own among their games (#385).

The issue asks for:

- the game on the proposer's shelf or wishlist at once, with its title, a
  placeholder cover and a "waiting for review" chip;
- the game never in the catalogue before review;
- each review outcome to say what happens to the entry: approve keeps it,
  duplicate moves it to the existing game, reject takes it off;
- a cap on pending proposals, besides the 30 proposals an hour;
- titles that follow the rules for names (`IsPlainName`, #350).

`OwnedGame` and `WishlistedGame` reference a `Game`. Putting a pending game
there would need a `Game` row, and about twenty catalogue reads (Browse,
search, recommendations, group shelves, stats, admin lists) would each need a
filter to keep a pending game out.

## Decision

**The pending `GameProposal` is the entry.** It is not copied into
`OwnedGame` or `WishlistedGame`, and no `Game` row exists before approval.
This was chosen on 2026-12-01 (#385) over a provisional `Game` row.

- **Reading.** My Games and the Wishlist read the proposer's own proposals
  (`GET /profile/users/:userId/proposals`, owner only) and show the pending
  ones whose `addTo` matches, as cards that open My submissions. The
  proposal's image is not shown before review, so the card keeps the
  placeholder cover. These cards are not counted as games, have no actions,
  and nobody else sees them.
- **Approve.** This is unchanged. It creates the game and, in the same
  transaction, adds it to the proposer's shelf or wishlist.
- **Duplicate.** `closeGameProposalAtomically` adds the existing game in the
  same transaction:
  - `shelf`: into `OwnedGame` (`INSERT OR IGNORE`), and off the wishlist;
  - `wishlist`: into `WishlistedGame`, unless the proposer owns it already.

  It records collection activity, tells the proposer's groups about a new
  shelf game, and the notification gets `placedOn` and "It is on your shelf
  now."
- **Reject.** Nothing to remove: a proposal that is no longer pending is no
  entry. The notification keeps the reason and adds `addTo`, so it says it
  is no longer there.
- **Cap.** At most 20 pending proposals per account
  (`MAX_PENDING_PROPOSALS`). They are counted inside the write transaction
  that inserts the proposal, so two sends at once can't both pass. The 21st
  gets `409 TOO_MANY_PENDING_PROPOSALS` with `context.pendingLimit`, and the
  form shows it above Submit. The 30-an-hour rate limit stays.
- **Titles.** Every proposed title, the other titles included, passes
  `@IsPlainName()` in the API and `plainNameValidator` in the form.
- **Freshness.** When the inbox brings a `game_proposal_*` review, the app
  reads the proposals, shelf, wishlist and collection activity again
  together, so a pending card and its game never show at once.

## Consequences

- The catalogue can't show a pending game, because there is none. No
  catalogue query changes and no migration is needed.
- A pending game is not part of anything computed from the shelf: group
  shelves, recommendations, collection worth, stats. It joins them once
  approved. Groups only hear about it then, which matches the rule that
  catalogue facts are reviewed first.
- The shelf and the wishlist are drawn from two lists. A page that later
  needs to "show everything on my shelf" must merge the pending proposals
  itself (`pendingProposalsFor`).
- An admin deleting a pending proposal (`DELETE /admin/proposals/:id`) also
  removes the entry, with no notification. That is an admin-only clean-up
  path.

## Alternatives considered

- **A provisional `Game` row (`isProvisional`) in `OwnedGame` or
  `WishlistedGame`.** The shelf code would stay one list. But every catalogue
  read would need a filter, a missed one would leak an unreviewed title, and
  it needs a migration. A duplicate would also have to move rows and delete
  the provisional game.
- **A separate `PendingShelfEntry` table.** It duplicates what the proposal
  already holds (who, which title, where), and it needs a migration and its
  own clean-up on review.
