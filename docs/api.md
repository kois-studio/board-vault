# API contract

The backend is a NestJS HTTP API without a global URL prefix. Runtime Swagger
is generated from the decorated source, and the reviewed snapshot is
[`api/openapi.json`](api/openapi.json).

The Angular client uses a typed API adapter and validates responses at the
application boundary. HTTP failures use a safe envelope containing a status,
stable code, human-readable message, optional details, and a request ID. A
4xx may add `context`, flat values the client can act on (never on a 5xx).
Unexpected provider and exception details are not returned to clients.

The committed snapshot is a review artifact, not a second source of truth. CI
builds the backend with disposable local provider values, regenerates the
snapshot, and fails if the generated contract differs from `api/openapi.json`.

Sensitive routes must derive the acting account from the authenticated request.
Group, collection, invitation, session, notification, and administrative
operations must authorize the target object server-side; client-supplied owner
or reviewer IDs are not authoritative.

## Compatibility

The frontend and the API deploy as separate Vercel projects, so for a few
minutes an old client can talk to a new API, and the reverse. The API has no
URL versioning; instead every change must work with the previous release of
the other side:

- add fields, routes, and optional inputs freely;
- to remove or rename, ship the replacement first, move the frontend to it,
  and remove the old one in a later release;
- never change the meaning or type of an existing field in place.

Endpoints consumed by third parties (today only the Clerk webhook) follow the
provider's contract.

## Language

Every request from the frontend carries `Accept-Language` with the page's
language (`en`, `es`, `fr`, `de`, `it`; [ADR-0024](adr/0024-interface-languages.md)).
`LocaleMiddleware` reads it into `request.locale` (the best supported match
for any other value, English without one), and handlers take it with
`@RequestLocale()`. A new account is created in that language. The API
returns facts (ids, codes, numbers, dates) and the frontend writes the
sentences; a response whose content depends on the language must include it
in its cache key. Where a response already had English for people
(notification `message`, recommendation `reasons` and `noResultReason`), it
keeps it for older clients and adds the facts beside it: the inbox's
`context`, `reasonCodes`, and `noResultReasonCode`. A deleted account is
still named `"Deleted account"`, which the app shows in the page's language.
`PUT /users/:userId` with `locale` saves the person's choice, returned on
their own profile (`GET /profile/users/:userId`) and on no nested user
response.
Browse sorts by the title of the edition in the reader's language, else the
primary edition, so the order matches what the page shows (ADR-0025).

Every game in a response (the shelf and wishlist, Browse, a game page and its
similar games, a group's library, insights, acquisition board and people
catalogue, recommendations, and the history of a person or a group) carries
`title` and `titleLanguage`, resolved in `request.locale` by one rule: the
edition in the reader's language, else the primary edition (a game with no
edition has an empty `title`). `title` is never the stored English title.
`titleTranslations` is a map by language code of the editions the endpoint
knows, for "Also known as" and search; endpoints that read a game from a
joined row list only the shown edition in it. The group's history names games
the same way (`games[].title`, `titleLanguage`), and the shared SQL for the rule
is `resolvedTitleSql` (`backend/src/modules/common/database/resolved-title.ts`).
Administration (`/admin/games`) is not resolved per reader: an `AdminGameDto`
has `title`, the primary edition's title (empty for a game with no edition),
and `editions`, every edition as `{ id, languageCode, title, isPrimary }`, the
primary one first, then by language code. `PATCH /admin/games/:id` takes
`editions`, the game's whole new set of `{ languageCode, title, isPrimary }`:
at least one, titles trimmed and not empty (200 characters), language codes
unique and exactly one primary, else 400. A language code is two or three
letters and an optional region, canonicalized (`pt-br` becomes `pt-BR`); an
edition may be in any language, not only an interface language. Editions whose
language stays keep their `id`; the ones left out are deleted. The admin `issue` filter and the overview's
`catalogueIssues` count `no-title` (no edition), `no-artwork`, `no-primary`
(editions but none primary), `no-length` (duration 0 or NULL), `no-tags`, and
`no-price`; with an `issue`, the games on the most shelves come first. The
catalogue search matches any edition's title.

A `gameAvgDuration` of 0 means the length is unknown (imported games, ADR-0030).
Browse's `length` filter leaves those games out; suggestions keep them and say
the length is unknown.

Inviting someone (`POST /invitations/byUsername`) who is already in the group is
refused with `409 ALREADY_IN_GROUP`, and someone whose invitation to it is still
waiting with `409 ALREADY_INVITED`. An expired invitation does not count.

A proposal (`POST /profile/users/:userId/proposals`) says which language its
`title` is in with `titleLanguage` (default: `request.locale`) and may list
`otherTitles`, up to ten `{ languageCode, title }` in other languages, none in
the title's language and one per language. A title that is already some
game's edition title, compared as the catalogue normalizes titles (case,
accents and spacing ignored), is refused with `409 GAME_ALREADY_IN_CATALOGUE`
and `context: { gameId, gameTitle }`, the game's primary title (#345).
Every title follows the rules for names (`IsPlainName`, #350). An account with
20 proposals waiting for review is refused with `409 TOO_MANY_PENDING_PROPOSALS`
and `context: { pendingLimit }` until one is reviewed; while pending, a proposal
with `addTo` is the proposer's shelf or wishlist entry (ADR-0031).
Proposals read back `titleLanguage`
(`en` for proposals made before it was recorded) and `otherTitles` (`[]`).
Approving a proposal takes the same `editions` as a game update; left out, the
game gets the proposal's title in its language as the primary edition, plus
its other titles.

Someone's copy of a game can say which edition it is (ADR-0025). `GET
/collection/games/:gameId/editions` lists a game's editions as `{ id,
languageCode, title, isPrimary }`, the primary one first; a game page's
`editions` is the same list. `POST /collection/users/:userId/games/:gameId`
takes an optional `{ editionId }`, which must be an edition of that game
(else 400); left out it is stored as `null`, "not said", which is also what a
game with one edition gets. `PATCH /collection/users/:userId/games/:gameId/edition`
with `{ editionId: number | null }` changes or clears it (400 for another
game's edition, 404 for a game not on the shelf). An admin removing the edition
sets it back to `null`. Where a title belongs to someone's copy, the edition
they said they own wins (rule 1), else the rule above: the shelf
(`GET /collection/users/:userId/games`, each entry with `ownedEditionId`, its
`title` and `titleLanguage` those of the owned edition), the game page's
`ownedGameData` (`editionId`, and `title` and `titleLanguage` of the copy), and,
as `copyTitle` and `copyTitleLanguage` (null when not said, so the game's own
title applies), the entries of a night's `gameBringers` and the `ownership`
of a group person linked to an account. `resolvedTitleSql`'s sibling
`ownedTitleSql` writes the same rule in SQL. Browse, the game page heading,
a group's library, recommendations and history stay on the reader's language.

Tag and tag category names are vocabulary, so they follow the reader's
language: `GET /collection/tags` and a game page's `tags` name them in
`request.locale` (English where a language has no name yet) and sort them as
that language sorts. Administration reads and writes the other languages as
`translations` (`{ es, fr, de, it }`) on `/admin/tags` and
`/admin/tag-categories`; in a request, a language left out stays as it is and
an empty string removes it. Admin game lists keep English names.

## Collections

Catalogue browsing and admin listings are paginated with a maximum page size
enforced in the DTO. Per-account and per-group lists (collection, wishlist,
members) are bounded by their owner and returned whole; an inbox answers the
latest 100 notifications, newest first. Lists that grow with every night
played are paged or bounded instead (see History).

## History

A person's history grows with every night, so no response carries all of it
(#252). Each reads only the account's current groups.

- `GET /play/users/:userId/history/page` answers `{ entries, hasMore }`: up to
  `limit` completed nights (20 by default, 1 to 50), newest first. `before`
  is the id of the last night already shown, and the page continues after it,
  so nights that share a date are never skipped or repeated. Without
  `groupId` it lists the nights the account attended or played in.
  `groupId` answers that group's history instead: every completed night of
  it, attended or not, so a member can find a night they recorded for others
  or missed (#373). `gameId` keeps the nights a game was played on. Unknown
  parameters answer `400`.
- `GET /play/users/:userId/history/summary` answers the totals over every
  night of the same filters (`groupId`, `gameId`): `nights`, `gamesPlayed`
  (each play counted), `uniqueGames`, `people` (each person once, a group
  person linked to an account counted as that account), `mostPlayed` (the
  game played on the most nights, a tie going to the first title in the
  reader's language; `null` with none) and `myMostPlayed` (the five games
  the account played most, then won most). It takes the same few queries
  however long the history is.
- `GET /play/users/:userId/meets` answers every scheduled or live night,
  every night of the last 30 days, and each group's last completed night,
  newest first. Older nights are in the history.
- `GET /play/users/:userId/meets/around?groupId=&date=YYYY-MM-DD` answers
  `{ meets, records }`: one group's nights (any status) from the day before
  `date` to the day after, newest first, and the history records of the
  completed ones. The client keeps those on `date` in each night's own time
  zone. The session wizard asks for it when you record a night older than the
  session list holds, to warn about one already recorded that day. A group the
  account is not in answers none; an invalid day answers `400`.

`GET /play/users/:userId/history`, which answered every night at once, was kept
for the frontend released before #252 and removed in #298.

## Groups

What a group answers no longer grows with every game its people own (#262).
Each route checks that the caller is the user in the address, and the routes
for one group that the caller is a member of it (`403` otherwise). Each takes
the same few queries however many groups, people and games there are.

- `GET /dashboard/users/:userId/group-overviews` answers the account's groups:
  each group's fields, `gameCount` (the
  group's games, each counted once), `members` (public profile, `joinedAt`,
  `gameCount`) and `placeholders` (the group's active people without an
  account: `id`, `displayName`, `avatar`, `gameCount`). No games, ratings or
  emails, so its size does not change with what anyone owns.
- `GET /dashboard/users/:userId/group-overviews/:groupId` answers one of them,
  as in the list, for a page about that group.
- `GET /dashboard/users/:userId/groups/:groupId/shelf` answers what a page
  about the group's games needs: `games` (each once, with its title in the
  reader's language, sorted by it), `owners` (one entry per member with
  `accountId`, then per active person without an account with
  `groupPersonId`, each with the `gameIds` they bring) and `reviews` (the
  members' ratings).
- `GET /dashboard/users/:userId/groups` and
  `GET /dashboard/users/:userId/groups/:groupId`, which answered every
  member's games and ratings, were kept for the frontend released before #262
  and removed in #315.

## Problem reports

[ADR-0028](adr/0028-problem-reports-of-our-own.md):

- `POST /problems` takes a problem the app ran into: `kind` (`error`,
  `rejection`, `chunk` or `request`), `name`, `message`, and optionally
  `stack`, `view` (a route template), `release`, `locale`, and for a request
  `method`, `path`, `status` and `requestId`. It needs no sign-in, answers
  `204`, and is limited to 30 per address per 10 minutes (`429`). The API
  scrubs the text, replaces ids in `path` with `:id`, and keeps the browser
  only as a family, major version and system. Unknown fields are refused, so
  a new field ships in the API first.
- `GET /admin/problems` (admins only) answers the last 30 days: `problems`,
  one per problem with `occurrences` and `days` added up and its latest
  sample, most recent first; `dailyLimit`; and `limitReached`, whether a day
  hit the limit of distinct problems.

## Browser caching

Answers are not cached by default. A route whose answer changes rarely and is
the same for every reader may let the browser keep it, with
`RarelyChangingInterceptor`: `Cache-Control: private, max-age=300,
stale-while-revalidate=86400` and `Vary: Accept-Language`, set only on a
successful answer. `private` keeps it out of shared caches. A browser may then
show an answer up to five minutes old, and for up to a day after that, an
older one for one load while it fetches a fresh one. Errors and refused
requests are never kept: `ApiErrorFilter` removes the header. Today only
`GET /collection/tags` does: the Browse and admin tag filters can show a tag
added, renamed, or merged recently as it was. Never add it to a route
whose answer depends on who asks, since the browser keeps it whoever signs in
next. Artwork has its own caching (see [Artwork](#artwork)).

## Dates

Session dates (`meetDate`, `sessionDate`, `lastPlayedAt`) and a notification's
`createdAt` are answered as ISO 8601 in UTC, such as `2026-10-08T18:00:00.000Z`, whatever shape they were
stored in. A stored date with no zone, as SQLite's `CURRENT_TIMESTAMP` writes
it, is UTC. SQL compares and orders them through `datetime()`, so mixed shapes
sort by instant.

## Artwork

Game artwork is served by the API itself (ADR-0015). A game's `imageUrl` is
`/artwork/<gameId>-<hash>.webp`, a path to resolve against the API address,
or empty for none. `GET /artwork/<file>` needs no token and is cached for a
year, because the hash changes with the image. An address with any other
hash, such as one a page kept from before the artwork changed, answers
`302` to the current address, cached for five minutes, and never reads the
image. Admins set artwork by sending
an image address (`PATCH /admin/games/:id`, proposal approval), which the API
downloads and stores, or by uploading the file
(`PUT /admin/games/:id/artwork`, image body up to 4 MB).

## Recording and Home preferences

`GET|PUT /profile/home` read/write only the authenticated account's pins,
group sort and dismissed personal rating reminders. No account id is accepted
from the client. Pins are filtered to current groups.

`POST /sessions` accepts repeated game entries, each with its own players and
optional results; actual play needs a catalogue game, not ownership.
The games and plays are sent in the order they were played (#379), and that
order is kept. `GET /sessions/:sessionId/recording` returns the ordered plays and a revision.
`PUT /sessions/:sessionId/recording` atomically corrects a recording and requires
that revision; the order of its plays becomes the night's order.
People are invited one at a time too (#459, #460):
`PATCH /sessions/:sessionId/invites` invites or takes off one account
(`accountId`) or group person (`groupPersonId`), leaves everyone else as they
are and answers the night as stored. Whoever played a game, and the last person,
stay invited (400). The deprecated `PATCH /sessions/:sessionId/attendees`, which
replaces whole lists, stays for pages opened before that change; a list left out
stays as it is, so a night with both accounts and group people keeps both.
Who came and the shortlist follow the same rule (#459):
`PATCH /sessions/:sessionId/attendance/person` records whether one person came, and
`PATCH /sessions/:sessionId/shortlist/games` adds and takes off games. The
deprecated `PATCH …/attendance` and `PATCH …/shortlist` replace whole lists.
`PUT /sessions/:sessionId/games/:gameId/results` replaces the results of a game;
send in `previousResults` the ones the form was opened with, and it answers 409,
saving nothing, when others are stored by now.
On a night going on, games are recorded one by one (#459), so people recording
at the same time keep each other's games, players and results:
`PUT /sessions/:sessionId/played-games/:gameId` marks a game with its players
(one already played keeps the players it has), `DELETE` on the same path takes
it out with its results, and
`PATCH /sessions/:sessionId/played-games/:gameId/players` adds or takes out one
player. All three answer the night as stored. A game no longer played, or a
night with repeated plays or a shared outcome, gives 409.
The deprecated `PATCH /sessions/:sessionId/played-games`, which replaces the
whole list, stays for pages opened before that change. It keeps the place of the games already
played, whatever order `playedGameIds` comes in, and puts a newly played game
last; a game taken off and marked again goes last too. On a session with both
accounts and group people, a list of players left out of a game
(`participantIds` or `participantPersonIds`) keeps what is recorded. Every played games list
(the night's `playedGames`, History, the recording) follows that order; a play
of a game played more than once stays under the game, which takes the place
of its first play. Group and lifecycle state are preserved; roles and identities
are validated server-side. A stale recording receives 409. Individual results
are saved with `PUT /sessions/:sessionId/plays/:position/results`, also with a
revision, by any group member. Send an empty `results` array with an optional
`outcome` of `team_win`, `team_loss` or `unscored` for a shared outcome. Omitting
the outcome with an empty array clears the result. A nonempty array and
a shared outcome together return 400. Legacy per-game results editors refuse
repeated games and plays with an explicit shared outcome.
Both recommendation endpoints accept an optional boolean `preferLonger`.
It defaults to false. With a time limit and this flag enabled, a known
duration closer to the limit earns up to 20 extra points.

`POST /sessions/live` creates an active spontaneous night with server time.
`PUT|DELETE /sessions/:sessionId/games/:gameId/not-owned` says a game played on
a finished night is nobody's in the group, or takes that back (#382). Players
only (ADR-0019); anything but a played game of a completed night answers 400.
`GET /sessions/:sessionId` returns the answered games as `notOwnedGameIds`.
See [ADR-0022](adr/0022-everyday-play-and-corrections.md).

## Creating safely twice

A write the API cannot confirm (a timeout, a lost connection, a 504, or a 503
`DATABASE_TIMEOUT`) may still have been saved (#246). Creating a game night
accepts an optional `Idempotency-Key` header so the app can send the same
submission again without recording the night twice:

- `POST /sessions`, `POST /sessions/scheduled` and `POST /sessions/live` read
  it. Its value is a UUID (any case); anything else answers `400`
  `IDEMPOTENCY_KEY_INVALID`.
- The key is stored per account, in the same transaction as the night, for
  24 hours. A repeat with the same key, route and body answers like the first
  request, with the same session id, and changes nothing: no second night, no
  second notification, and no second usage event. It is answered before the
  request is checked again, so it works even if the group or its games
  changed since. Two requests racing with one key also create one night.
- People are told and the creation is counted by one request only: the first
  one past the write. When the write committed but the answer timed out
  (`503 DATABASE_TIMEOUT`), the retry does it instead (`completedAt`), so
  nobody is told twice and nobody is left untold.
- A repeat answers the id it first created even if that night was deleted
  since; reading it then answers `404`.
- The same key with another route or body answers `422`
  `IDEMPOTENCY_KEY_REUSED`. After 24 hours the key can be used again.
- Without the header a request creates as before, so older clients keep
  working. CORS allows the header.

The app makes a key for each submission and keeps it while the person retries
the same submission; changing the night makes a new one.

## Rate limits

Registration is open, so a script with a real account must not be able to fill
the database or someone else's inbox (#384). Every signed-in write has a
decision: a budget of its own, or a reason it needs none. The ceiling below
catches the rest.

**How a limit works.** `RateLimitGuard` counts each request in Redis per
account (per IP address when anonymous), in a fixed window. The budgets live in
`backend/src/common/guards/rate-limits.ts`. Routes with the same bucket share
one budget, so creating a night costs the same whichever of the three routes
is used. Over the budget, the API answers `429` with the code
`TOO_MANY_REQUESTS` and a `Retry-After` header (seconds until the window ends),
before the body is read or the route does its work (only the sign-in and
access checks run first). A server instance remembers callers already over a
budget until their window ends, so the rest of a flood costs it no Redis
commands. Without Redis, or while it fails, every request goes through
(local development; production requires Redis).

**The write ceiling.** `WriteCeilingGuard` allows each account at most 1,000
writes (`POST`, `PUT`, `PATCH`, `DELETE`) an hour and 5,000 a day, whatever the
route. It is a safety net under the budgets: a busy game night is a few hundred
writes. It leaves out anonymous requests, administration routes (`AdminGuard`),
and the routes marked `@NoWriteCeiling()`: page views (`POST /navigation`)
and the two What to play reads sent as `POST` (`POST /play/recommendations`,
`POST /play/recommendations/participants`), which have their own budget. It
costs two Redis commands per write.

**Budgets.** Each is generous, so a real game night never reaches it:

| Budget (bucket) | Per account | Routes | Why |
| --- | --- | --- | --- |
| `groups:create` | 30 a day | `POST /groups`, `POST /dashboard/users/:userId/groups/create/:groupName` | Each call adds a group. |
| `group-people:create` | 300 a day | `POST /groups/:groupId/people` | Each call adds a person. |
| `group-people:edit` | 300 an hour | `PATCH /groups/:groupId/people/:personId`, `POST .../takeover/undo`, `POST .../claim`, `POST /groups/:groupId/people/join`, `PUT .../ownership`, `PUT` and `DELETE .../preferences` | These tell the group. |
| `memberships:change` | 60 an hour | `POST /memberships`, `DELETE /memberships/:accountId/:groupId`, `POST /profile/users/:userId/invitations/:invitationId/accept`, `DELETE /dashboard/users/:userId/groups/:groupId/members` and `.../members/:memberId` | Each join, leave or removal tells the group. |
| `groups:acquisition-board` | 300 an hour | `POST` and `DELETE /groups/:groupId/acquisition-board...`, `PUT .../decision` | Writes rows that the group reads. |
| `sessions:create` | 100 a day | `POST /sessions`, `POST /sessions/live`, `POST /sessions/scheduled` | Each call adds a night, and planned or live ones tell the group. |
| `sessions:edit` | 300 an hour | Every other `/sessions/:sessionId/...` write | People, games, votes, results and status: several tell the people coming. |
| `reviews:write` | 300 an hour | `POST /collection/users/:userId/reviews/:gameId` | One review per game, rewritten each time. |
| `play:recommendations` | 600 an hour | `POST /play/recommendations`, `POST /play/recommendations/participants` | Reads sent as `POST`: each scores the group's whole library, and the page asks again as the choices change. |
| `play:feedback` | 300 an hour | `POST /play/recommendations/feedback`, `POST /play/recommendations/participants/feedback` | Each answer is a new row. |
| `catalogue:browse` | 600 an hour | `GET /collection/users/:userId/browse/games` | A read, but each one scans the whole catalogue (`LIKE '%…%'` over every edition, plus a count). Browse waits 500 ms after typing stops, the propose-game form 300 ms. |

These already had a budget: invitations (60 an hour), game proposals and
`PUT /users/:userId/games` (30 an hour), adding to or removing from a shelf
(300 an hour), `POST /auth/sync-from-clerk` (30 an hour), `POST /problems`
(30 per address per 10 minutes) and page views (120 a minute).

**No budget of its own** (the ceiling is enough):

- `PUT` and `DELETE /groups/:groupId`, `DELETE /dashboard/users/:userId/groups/:groupId`:
  the owner, on a group, and creating groups is limited.
- `DELETE /invitations/:invitationId`, `POST /invitations/:invitationId/reject`:
  remove an invitation, and sending them is limited.
- `PUT` and `DELETE /notifications/:notificationId`, `PUT /settings/privacy`,
  `PUT /users/:userId`, `PUT /profile/home` (at most 100 entries): the caller's
  own rows, rewritten in place; nobody else is told.
- `PATCH .../games/:gameId/edition`, `PATCH .../ownership`, `PUT .../wishlist`:
  one row per game on the caller's own shelf or wishlist.
- `DELETE /auth/account`: once per account.
- `POST /webhooks/clerk`: public, but anything without Clerk's signature is
  refused before it is read.

**Public routes** (no sign-in), checked for what a flood costs:

- `/health` answers from memory. `/health/ready` checks the database, Redis
  and schema at most once every 10 seconds per server instance and repeats
  that answer in between, so hammering it costs nothing more.
- `/artwork/:file`: Vercel's CDN keeps each image for a year. A made-up hash
  costs one indexed read and a redirect the CDN keeps for 5 minutes.
- `GET /internal/daily-maintenance` answers `404` without `CRON_SECRET` and
  `401` with a wrong one, before any read.
- Floods from many addresses are for Vercel's firewall
  ([environments.md](environments.md#firewall)).

**Adding a route.** A new write fails the `rate-limited routes` test until it
has a budget (an existing bucket when it does the same thing, such as a new
session change in `sessions:edit`) or a line in that test's list saying why it
needs none. Add the decision here too.

**In the app.** A `429` shows one calm toast ("That's a lot in a short time.
Wait a little, then try again.", or "You've reached the limit for this for now.
Try again later." when `Retry-After` is over 10 minutes) and quiets the
refused requests' own error toasts for 2 seconds (`rateLimitInterceptor`,
`ToastService.slowDown`). CORS exposes `Retry-After` so the app can read it.
Page views are refused silently. What to play shows the same advice in place of
"check your connection".

## Changing a route or DTO

1. update the source contract and relevant response schemas;
2. regenerate and review the OpenAPI snapshot;
3. add authorization, malformed-input, and privacy regression coverage;
4. for a write, decide its rate limit ([Rate limits](#rate-limits));
5. run the package checks listed in the package manifest.
