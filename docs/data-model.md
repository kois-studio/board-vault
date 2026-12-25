# Data model

Board Vault separates **accounts** (people who sign in, with private
collections) from **groups** (shared decisions, sessions, and group-scoped
people). A group person can represent someone without an account and can later
be claimed by an account without rewriting group history
([ADR-0010](adr/0010-group-person-identities.md)).

The database is SQLite through libSQL: a local file in development, Turso in
production. The schema is
[`database/schema/schema.sql`](../database/schema/schema.sql) (the 0001–0005
baseline) plus the numbered files in
[`database/migrations/`](../database/migrations/). Current version: **0033**.
All SQL lives in the per-domain query classes in
[`database/queries/`](../backend/src/modules/common/database/queries/).

## Deletion rules

Almost every table has `ON DELETE CASCADE` to `Account`, `UserGroup`, `Game`,
or `Meet`. Deleting one `Account` row silently deletes that person's
collection, reviews, memberships, groups they created (and everything in them),
sessions they created, and more.

- **Never `DELETE FROM Account` and never drop or rebuild the `Account` table.**
  Deleting an account keeps the row with `isDeleted = 1` and nothing personal
  on it, removes the person's private data explicitly, and keeps their group
  people in history as "Deleted account"
  ([ADR-0018](adr/0018-account-deletion-and-leaving-groups.md),
  `account-deletion.queries.ts`). A unit test
  ([`account-invariants.spec.ts`](../backend/src/modules/common/database/account-invariants.spec.ts))
  fails if either statement appears in the backend.
- Column removal uses `ALTER TABLE … DROP COLUMN`, which does not fire cascades.
- `MeetPersonAttendee`, `MeetPersonGame`, and `MeetGameResult` use `RESTRICT`
  on `GroupPerson`: a group person with session history cannot be deleted.
  Deleting a group therefore deletes its session rows first
  (`group-lifecycle.ts`).
- A group person's **standing** (`member`, `left`, `deleted`) is not stored:
  group-person reads derive it from the account and the membership (ADR-0018).
  Leaving a group deletes only the membership and the person's place in
  scheduled sessions; completed sessions never change.
- **`GroupActivity` is append-only** ([ADR-0020](adr/0020-group-history.md)).
  Two triggers refuse any `UPDATE`, and any `DELETE` while its group exists;
  deleting the group removes its history (cascade, plus an explicit delete in
  `group-lifecycle.ts` after the group row). Its references to sessions,
  people, games and accounts have no foreign keys on purpose, and it never
  holds names or free text, so account deletion needs no extra step.
  [`group-activity-invariants.spec.ts`](../backend/src/modules/common/database/group-activity-invariants.spec.ts)
  fails if application code updates or deletes it anywhere else.

## Tables

| Table | What it holds | References (on delete) |
| --- | --- | --- |
| `Account` | A person who signs in: `email`, `username`, `displayName`, `avatar`, `isAdmin`, `isDeleted`, `clerkUserId` (unique), and `locale`, the interface language they chose or signed up in (NULL until then; the API validates it, ADR-0024). No credentials (ADR-0012). `email` and `username` are copies of Clerk's, kept in step by webhook and `POST /auth/sync-from-clerk`; usernames match case-insensitively (ADR-0017). | — |
| `Game` | Catalogue game: artwork address, duration, player counts. `gameAvgDuration` is in minutes; 0 or NULL means unknown, and the API sends 0 (#362). A NULL `minPlayers` or `maxPlayers` does not limit how many can play; the API sends 0, and the app shows "2+ players" or "Up to 4 players". `imageUrl` is `/artwork/<id>-<hash>.webp` for stored artwork, or empty for none. `retailPriceCents` is the recommended retail price in euro cents (NULL when unknown); collection-worth estimates read it, never `OwnedGame.purchasePrice` (ADR-0016). `purchasePrice` is at most 10,000 euros (#350); a larger one saved before the cap is left out of your total paid. `wikidataId` is the Wikidata item (`Q…`) the game was seeded from or matched to (ADR-0030), unique, NULL for games that only came through proposals. | — |
| `GameArtwork` | Board Vault's copy of a game's artwork (ADR-0015): compressed WebP bytes, size, the hash in its address, and the address it was copied from (NULL for an upload). | `Game` (cascade) |
| `GameEdition` | One published version of a game in one language (ADR-0025): `languageCode` (any BCP 47 code), `title`, `normalizedTitle` for search, and `isPrimary`, the edition the game is best known by. Unique indexes allow one edition per (`gameId`, `languageCode`) and one primary per game; a first edition becomes primary, and deleting the primary promotes English, else the first by language code. The API reads every title from here. | `Game` (cascade) |
| `TagCategory`, `Tag`, `GameTag` | Catalogue tagging. | `TagCategory` → `Tag` (cascade); `Game`, `Tag` (cascade) |
| `TagTranslation`, `TagCategoryTranslation` | A tag's or category's name in another interface language (`es`, `fr`, `de`, `it`; ADR-0024). English stays in `name`; a language without a row shows the English. | `Tag`, `TagCategory` (cascade) |
| `GameProposal` | A user's request to add a game; admins approve, reject, or mark as duplicate. Approval creates the game with exactly the reviewed values: players and length must come from the proposal or the admin, never a default. A rejection's `reviewNotes` is the reason the proposer reads; a duplicate names the existing game in the proposer's notification (`duplicateOfGameId` in its data). `addTo` (`shelf`, `wishlist`, or NULL) is where the game goes for the proposer. While pending, the proposal itself is that shelf or wishlist entry, read only by the proposer from their own proposals (ADR-0031, #385): no `Game` row exists for it, so the catalogue never shows it. Approval adds the new game there in the same transaction; marking it a duplicate adds the existing game instead (a game on the shelf leaves the wishlist; an owned game is not also wished for); a rejection leaves nothing. An account has at most 20 pending proposals, counted in the transaction that adds one (`409 TOO_MANY_PENDING_PROPOSALS`). `titleLanguage` is the language of `title` (NULL, on proposals before migration 0029, means English) and `otherTitles` a JSON array of `{ languageCode, title }` or NULL; approval turns them into the game's editions, `title` in `titleLanguage` being the primary one. | submitter `Account` (cascade); reviewer `Account`, created `Game` (set null) |
| `OwnedGame` | Private shelf: owned game, price, purchase date. `editionId` is the edition the copy is (ADR-0025); NULL means "not said" and the copy shows the title the reader's language resolves to. The API stores only an edition of that game, and removing an edition sets it back to NULL. | `Account`, `Game` (cascade); `GameEdition` (set null) |
| `WishlistedGame` | Private wishlist with priority. | `Account`, `Game` (cascade) |
| `GameReview` | A user's rating and review. | `Account`, `Game` (cascade) |
| `CollectionActivity` | Last 32 shelf, wishlist, and review actions per account. | `Account`, `Game` (cascade) |
| `UsageEvent` | Usage analytics (ADR-0021): `name` from a fixed list, `pseudonym` (HMAC of the account id with `USAGE_PSEUDONYM_SECRET`), `view` and `fromView` (route templates). No account id, ids, free text or IP. Deleted after 30 days by the daily job; deleted for an account when it opts out or is deleted. Written after the response on Vercel (#299); the insert itself checks the opt-out and the deletion, so an event that lands late is not kept. | — (no foreign keys: it holds no account id) |
| `UsageDaily` | Anonymous daily counts per event name and screen (`events`, distinct `people`), made from finished days of `UsageEvent` and kept. | — |
| `ProblemReport` | Problem reports (0035, ADR-0028): one row per distinct problem per day (`day`, `fingerprint`, a hash of where and what with numbers left out), with `occurrences`, `firstSeenAt`, `lastSeenAt` and the latest sample: `source` (`app` or `api`), `kind`, scrubbed `name`, `message` and `stack`, `view` (route template), `endpoint` (method and API route template), `status`, `requestId`, `release`, `locale`, `browser` (family, major version and system). No account, pseudonym, IP or user agent. A day adds at most 300 distinct problems; the daily job deletes rows older than 30 days. | — (no foreign keys: it names nobody) |
| `UsageOptOut` | Accounts that turned usage statistics off in Settings → Privacy. | `Account` (cascade) |
| `UsageNotice` | Accounts that answered the one-time notice about usage statistics (the card in the app, or Settings); the others see the card. | `Account` (cascade) |
| `GroupActivity` | The group history (ADR-0020): one row per change that affects others in a group. `actorAccountId`, `type`, references (`meetId`, `groupPersonId`, `gameId`, `subjectAccountId`) and `data`, a JSON of ids and fixed values. Written in the same transaction as the change; names are looked up when read (`GET /groups/:groupId/activity`, members only). | `UserGroup`, actor `Account` (cascade); the references have no foreign keys |
| `UserGroup` | A group. | creator `Account` (cascade) |
| `GroupMembership` | Account membership in a group. | `UserGroup`, `Account` (cascade) |
| `Invitation` | Invitation of an existing account to a group, by username, optionally suggesting a group person to take over; has an expiry. Accepting one with a suggested person keeps the row as that suggestion ("Is this you?") until the account takes someone over, leaves, or the invitation expires. | `UserGroup`, both `Account`s (cascade); `GroupPerson` (set null) |
| `Notification` | In-app notification. `type` says what happened: game proposals (`game_proposal_*`, from admin review), game nights (`meeting_scheduled`, `session_started`, `session_finished`, `session_cancelled`; `data` has `account`, `meeting`, `group`) someone joining or leaving (`user_joined_group`; `data` has `account`, `group`; `user_left_group`, `data` also has `member`, who left, while `account` is whoever acted), someone's shelf changing (`shelf_changed`; `data` has `account`, `group`, a group the reader shares with them, and the net `added` and `removed` game ids: one unread notification per person whose shelf changed, kept up to date, ADR-0023), someone changing a group person's game or preference that another member entered (`group_person_changed`, sent to that member; `data` has `account`, `group`, `person`, `game`), and someone undoing a member's takeover of a group person (`group_person_takeover_undone`, sent to that member; `data` has `account`, `group`, `person`; ADR-0027). `ActivityNotifier` writes the game-night, joining, leaving, shelf and group-person ones after the change is saved (on Vercel after the response, #253), to everyone concerned except the person who acted; a failure is logged and never fails the change. Only the API writes them (there is no route to create one). `message` is the English sentence, kept for older clients and older rows; the app words each type itself from `type`, `data`, and the `context` the inbox read sends with it (current names, a deleted account as one, the game night's date and time zone, game titles in the reader's language; ADR-0024). `group_person_changed` data also holds `change` (`owned`, `not_owned`, `unsure`, `preference`, `preference_removed`), a duplicate proposal's data its `reviewNotes` and `placedOn` (`shelf` or `wishlist`, where the existing game is for the proposer now; missing when it went nowhere), and a rejected proposal's data its `addTo`, where it waited for review (#385). An inbox answers the latest 100, newest first. Leaving a group drops the leaver's notifications about it and what others were told about the leaver's shelf there, deleting a group drops everyone's, and deleting an account renames it to "Deleted account" in what others were told about it (ADR-0018). | `Account` (cascade) |
| `GroupPerson` | A group-scoped participant, optionally linked to an account. `claimEmail` and `claimExpiresAt` are unused since 0032 (#277) and always empty. A person linked to an account shows the account's current name and avatar, resolved when read (`PERSON_NAME`, `PERSON_AVATAR`): `displayName` and `avatar` keep only the copy taken when they joined or claimed, and the owner renames only people without an account. | `UserGroup`, creator `Account` (cascade); linked `Account` (set null) |
| `GroupPersonTakeover` | The latest takeover of a group person (0034, ADR-0027): the account that took it over, when, and a JSON snapshot of the person as it was (name, picture, status, game and preference rows, the ids of its game nights). Undo reads and deletes it; rows older than 30 days are refused and deleted by the daily job; deleting the account that took over deletes its rows. | `GroupPerson`, `UserGroup`, `Account` (cascade) |
| `GroupPersonGameOwnership`, `GroupPersonGamePreference` | Games a group person owns or likes, entered by any member (ADR-0020); `enteredByAccountId` is whoever set it last, and the group history keeps every earlier change. | `GroupPerson`, `Game`, entering `Account` (cascade); confirming `Account` (set null) |
| `GroupGameInterest` | A member's interest in a game for the group. | `UserGroup`, `Account`, `Game` (cascade) |
| `GroupAcquisitionDecision` | The group's acquisition decision for a game: `open`, `planned`, or `not_now`, with an optional note. | `UserGroup`, `Game`, deciding `Account` (cascade) |
| `AccountHomePreference` | Per-account pins, pin order, group sort and dismissed rating reminders as validated JSON; removed on account deletion. | `Account` (cascade) |
| `IdempotencyKey` | The game night a creation sent with an `Idempotency-Key` header made (#246): the account, the key (a UUID), the `route`, a SHA-256 `requestHash` of the body, and the new `resourceId`. Written in the same transaction as the night, so a repeat returns that night instead of creating another; `completedAt` is set by the one request that then tells people and counts the creation, which is the retry when the write committed but timed out; the same key with another route or body is refused. Kept 24 hours: an expired key is forgotten when it is used again, and the daily job deletes the rest. Nothing personal; removed on account deletion. | `Account` (cascade) |
| `MeetPlay` | Individual plays by session and position, with catalogue game id and JSON containing validated participant ids and optional winners/scores or a shared outcome ([ADR-0032](adr/0032-shared-play-outcomes.md)); no names or free text. Existing session relations hold compatibility projections. Legacy sessions derive one play per game. See ADR-0022. | `Meet`, `Game` (cascade) |
| `Meet` | A session (named `Meet` for historical reasons): date, status, timezone, notes, and a recording revision incremented by triggers on relevant changes. | `UserGroup`, creator `Account` (cascade) |
| `MeetAttendee`, `MeetPersonAttendee` | Account and group-person attendance, RSVP. | `Meet` (cascade); `Account` (cascade) / `GroupPerson` (restrict) |
| `MeetGame`, `MeetAccountGame`, `MeetPersonGame` | Shortlisted and played games, and who played them. A shortlisted game can name who brings it (#115): `broughtByAccountId` (an account that owns it) or `broughtByPersonId` (a group person the organizer names), cleared when that person declines the night. Replacing the shortlist keeps the rows of games that stay. `MeetGame.playOrder` is a played game's place in the night, from 0 (#379): the order of the first plays in `MeetPlay.position`, a newly marked game going last; null on games not played. Nights recorded before #379 have it null and list by game id until their next change, which keeps that order. | `Meet`, `Game` (cascade); `Account` (cascade) / `GroupPerson` (restrict) |
| `MeetGameVote` | One account would play one shortlisted game on that night (#114). The shortlist orders by votes; replacing the shortlist drops the votes of games taken off it. Accounts only: group people without an account do not vote. | `Meet`, `Game`, `Account` (cascade) |
| `MeetGameNotOwned` | A game played on a finished night that someone who was there said nobody in the group owns, such as a café's or a borrowed one (#382). One row per night and game, with the `accountId` who said it; the night's page stops asking who owns that game, for everyone. Read only while the game is still marked played; taking the answer back deletes the row. | `Meet`, `Game` (cascade); `Account` (set null, so the answer stays with the group) |
| `MeetGameResult` | Who won a played game (`isWinner`) and an optional integer `score`, one row per participant with a result. A row names an account or a group person, never both (CHECK). Rows for someone no longer recorded as playing that game are deleted when played games change. Ties and co-op wins are several winner rows; nobody winning is no rows. | `Meet`, `Game`, `Account` (cascade) / `GroupPerson` (restrict) |
| `RecommendationFeedback`, `RecommendationFeedbackParticipant` | Votes on What to play. The second one holds the votes given in groups with people. In both, a vote belongs to the `accountId` that gave it: the latest per account and game counts, once, when that member is among the people selected. `attendeeIds` and `participantIds` only record who was selected. | `UserGroup`, `Account`, `Game` (cascade) |
| `FeatureFlags` | Runtime feature switches. | — |
| `SchemaMigrations` | Applied migration versions. The API's readiness check compares the latest one with the version it expects. | — |

## Persistence rules

- Private account data never appears in group-member projections
  ([ADR-0006](adr/0006-user-response-privacy.md)).
- Group reads are membership-scoped. A group person without an account can be
  taken over by any member who is not one of the group's people yet
  ([ADR-0027](adr/0027-this-is-me-and-undoing-a-takeover.md)). An unexpired
  `Invitation` that suggested it (`groupPersonId` + `toAccountId`) only puts
  it first; taking someone over uses it up. No email address takes part
  (#277).
- A takeover writes a `GroupPersonTakeover` snapshot in the same
  transaction. Undo puts the person back from it and moves every game-night
  reference outside the snapshot's nights to a new person for the account
  (`TakeoverQueries.undo`). A new table or JSON field that stores a group
  person on a game night has to be added there.
- Read `Account` rows through the explicit `ACCOUNT_COLUMNS` list in
  `database.constants.ts` and by column name, never `SELECT *` or by position; its
  column order changed when 0015 dropped columns. Prefer the same for new
  queries on other tables.
- Multi-record writes define transaction, duplicate, and partial-failure
  behavior.
- A write is never retried by the API: one that times out may have committed.
  Creating a game night is made safe to send again with an `Idempotency-Key`
  recorded in the same transaction (`IdempotencyKey`, `createOnce` in
  `common/http/idempotency.ts`).
- Fixtures and verification databases use synthetic data only.
- A query that runs on every page or poll looks rows up through an index, not
  by reading the whole table. Check new ones with `EXPLAIN QUERY PLAN`: want
  `SEARCH … USING INDEX`, not `SCAN <table>`. An `OR` across two joined tables
  defeats the indexes; write it as a `UNION` of two lookups.
  `hot-query-indexes.spec.ts` keeps the plans of the hot queries listed below.

## Indexes for the hot queries

Added in 0033 (#249), besides the primary keys and the indexes earlier
migrations made:

| Index | Serves |
| --- | --- |
| `Notification_account_created` (`accountId`, `createdAt` DESC, `id` DESC) | The inbox, polled every minute per open tab, newest first. |
| `GroupMembership_group` (`groupId`, `accountId`) | A group's members: the membership guard, group pages, recommendations, new nights. The primary key starts with `accountId`. |
| `Meet_group_status_date` (`groupId`, `status`, `meetDate`) | A group's nights: history, insights, leaving a group. |
| `GameTag_tag` (`tagId`, `gameId`) | Similar games, the catalogue tags, the Browse tag filter, unused tags in Admin. The primary key starts with `gameId`. |
| `GameReview_game` (`gameId`) | A game's ratings. The primary key starts with `accountId`. |
| `UserGroup_createdBy` (`createdBy`) | Your groups (Home, `/groups`, `GET/PUT /profile/home`), with the `UNION` in `getGroupsForAccount`. |
| `Invitation_toAccount` (`toAccountId`) | Invitations received, polled with the inbox. |
| `MeetGame_broughtByAccount` (`broughtByAccountId`) | The games you said you would bring. |

`idx_groupmembership_accountId` repeats the start of the `GroupMembership`
primary key and can be dropped in a later migration.

To change the schema, follow [how-to/add-migration.md](how-to/add-migration.md).

## Cache (Redis)

Turso is the only source of truth. Upstash Redis holds disposable copies of
read results and the rate-limit counters, through
[`CacheService`](../backend/src/modules/common/cache/cache.service.ts).

- **Keys:** `<area>:<selector>:<id>`, for example `games:byId:12` or
  `reviews:avgGlobalRating:12`. Rate limits use `rate-limit:<HMAC>` keys that
  expire with their window; the HMAC of the route or shared bucket (or the
  write ceiling), caller (account id, or IP address when signed out) and
  window uses `RATE_LIMIT_KEY_SECRET`, so no key
  gives away who it counts (#321).
- **Shared keys:** a key that one service caches and another invalidates is
  built in [`cache-keys.ts`](../backend/src/modules/common/cache/cache-keys.ts),
  never written by hand. A write must clear every key built from what it
  changes: sending or deleting a proposal clears its author's
  `user-proposal-stats`, as reviewing one does (#295).
- **Values:** JSON, serialized by the Upstash client.
- **TTL:** every entry expires: `minute` 1 minute (the admin overview,
  `admin:overview`), `short` 1 hour (collections, reviews, wishlist),
  `medium` 6 hours, `long` 1 day (translations). See
  [`cache.types.ts`](../backend/src/modules/common/cache/cache.types.ts).
- **Invalidation:** a write deletes the keys it makes stale in the same
  service method. A missed invalidation is bounded by the TTL, which is the
  accepted staleness.
- **Failure:** each Redis call times out after 250 ms and never retries. A
  failure counts as a cache miss and pauses Redis use for 30 seconds; rate
  limits then fail open. `/health/ready` reports `not_ready` while Redis is
  down, but the API keeps serving from Turso.
- **Concurrency:** there is no stampede protection; at today's traffic a
  concurrent miss costs one extra query.
- Clearing the cache is always safe (admin cache endpoints, or `FLUSHDB` on a
  local Redis).
