# Architecture

```text
Browser ── Angular app (frontend/) ──► NestJS API (backend/) ──► libSQL: SQLite locally, Turso in production
               │                          ├──► Clerk (verify sessions, users)
               └── Clerk JS (sign-in UI)  └──► Upstash Redis (cache, rate limits; optional)
```

The API is the security boundary. It authenticates, authorizes, validates, and
persists. Frontend guards and hidden buttons are UX only.

## Request lifecycle

1. The Angular [`resilience.interceptor.ts`](../frontend/src/app/core/interceptors/resilience.interceptor.ts)
   bounds the request ([Slow and failed requests](#slow-and-failed-requests)), then
   [`auth.interceptor.ts`](../frontend/src/app/core/interceptors/auth.interceptor.ts)
   adds the Clerk session token as `Authorization: Bearer …`.
2. [`LoggerMiddleware`](../backend/src/common/middlewares/logger.middleware.ts) assigns a request ID;
   [`ClerkSessionMiddleware`](../backend/src/common/middlewares/clerk-session.middleware.ts)
   verifies the token and resolves the local account into `request.user`
   (see [authentication.md](authentication.md)). Both run for every route
   ([`app.module.ts`](../backend/src/app.module.ts)).
3. Guards on the controller decide access (table below).
4. The global `ValidationPipe` ([`main.ts`](../backend/src/main.ts)) rejects
   unknown or malformed DTO fields.
5. The controller calls a service, which runs SQL through the per-domain
   query classes on
   [`DatabaseService`](../backend/src/modules/common/database/database.service.ts)
   (for example `databaseService.groups.getGroupById`). Queries are
   parameterized. Services map rows to DTOs. Notifications for other people
   (`ActivityNotifier`) are sent once the change is saved. On Vercel they are
   sent after the response, so the request does not wait for them (#253), and
   so is a successful action's usage event (`UsageService.record`, #299).
6. Errors go through [`ApiErrorFilter`](../backend/src/common/http/api-error.filter.ts),
   which returns `{ statusCode, code, message, requestId }` and never leaks SQL
   or provider payloads. An exception it did not expect (a 500) is also kept
   as a problem report, after the response ([Problem reports](#problem-reports)).

Every provider call is bounded
([`provider-timeout.ts`](../backend/src/common/http/provider-timeout.ts)):
a Turso call or a Clerk call that takes more than 5 seconds fails the request
with `503` and `DATABASE_TIMEOUT` or `CLERK_TIMEOUT`. A read-only query
(`SELECT` or `WITH` without a write) that times out is sent once more first,
because Turso's first query after a quiet spell can stall for seconds; writes
are never repeated. Redis calls give up
after 250 ms ([data-model.md](data-model.md#cache-redis)). A Clerk timeout
while checking a session is a 503, never a 401, so the app does not sign the
user out. A database read that times out is retried once before failing:
Turso can take seconds to answer the first query after a short idle spell,
and the next one is fast. Writes are never retried, because the timed-out
attempt may already have been applied.
7. The frontend [`Api`](../frontend/src/app/api/api.ts) adapter validates every
   response with the zod schemas in [`api.schemas.ts`](../frontend/src/app/api/api.schemas.ts).

## Backend map (`backend/src/`)

| Path | Responsibility |
| --- | --- |
| `main.ts` | Bootstrap: validation pipe, body limits, security headers, CORS, `trust proxy` on Vercel, Swagger outside production. |
| `app.module.ts` | Registers every module and the two global middlewares. |
| `common/guards/` | Route guards (table below). |
| `common/middlewares/` | Request logging and Clerk session resolution. |
| `common/http/` | Error envelope (`api-error.ts`), CORS, hardening, and `RarelyChangingInterceptor`, which lets the browser keep a rarely changing answer (see [api.md](api.md#browser-caching)). |
| `common/types/` | DTOs with `class-validator` decorators; they define the OpenAPI contract. |
| `common/schemas/` | zod schemas for one database row each. `readableRows` (`common/utils/readable-rows.ts`) reads a list with them row by row: one that can't be read is left out and logged, never the whole list. |
| `common/validators/validateEnv.ts` | Startup environment checks. |
| `common/utils/after-response.ts` | `afterResponse(work)`: inside a Vercel request it hands `work` to the request's `waitUntil` (read from the Vercel request context, as `@vercel/functions` does, without the package), so the response does not wait and the function stays alive until `work` ends. Anywhere else (locally, in tests, or with no `waitUntil` on offer) it awaits `work`, because work left running after a response can be frozen and lost. `work` logs its own failures. It still counts toward the function's duration, and work cut off at the maximum duration leaves no log line. |
| `common/artwork/` | Game artwork without Nest (ADR-0015): the guarded download (public http(s) only, 8 MB, 10 s) and the compression to WebP within 800 px. sharp loads on the first image, not on every cold start (#254). `backend/scripts/import-artwork.mjs` uses it too. |
| `modules/common/auth/` | Clerk token verification, account resolution, `GET /auth/clerk/status`. |
| `modules/common/database/` | `DatabaseService`: the connection, `execute`, and `transaction`. |
| `modules/common/database/queries/` | All SQL, one class per domain (`accounts`, `artwork`, `groups`, `home`, `recordings`, `games`, `collection`, `invitations`, `notifications`, `sessions`, `recommendations`), one method per query. |
| `modules/common/cache/` | Upstash Redis wrapper and the admin cache endpoints. |
| `modules/common/health/` | `/health` (liveness) and `/health/ready` (database, cache, schema version). |
| `modules/core/artwork` | `GET /artwork/<gameId>-<hash>.webp` (public, cached for a year) and the copying of artwork when an admin approves or edits a game. `ArtworkDownloader` is its own provider so tests answer without the network. |
| `modules/core/*` | One module per domain entity: games, tags, translations, owned games, wishlist, reviews, collection activity, game proposals, groups (`UserGroup`; `GET /groups/:groupId/collection` gives everyone's games and approximate worth), memberships, group people, invitations, notifications, meets (sessions), attendees, users. |
| `modules/core/problems` | Problem reports ([ADR-0028](adr/0028-problem-reports-of-our-own.md)): `POST /problems` (no sign-in, rate-limited), `GET /admin/problems`, the scrubbing (`problem-scrub.ts`), and `recordFromApi` for the error filter. |
| `modules/features/admin` | `/admin`: the overview (work queues and catalogue counts), the catalogue (list with data-quality filters, one-request game edits with retail prices, artwork uploads), tags and categories (including merge), and game proposals (admins only). |
| `modules/features/collection` | `/collection/users/:userId/…`: private shelf, wishlist, reviews, activity. |
| `modules/features/dashboard` | `/dashboard/users/:userId/…`: stats, groups, group creation and membership management. |
| `modules/features/play` | `/play`: recommendations, recommendation feedback, play history. |
| `modules/features/profile` | `/profile/users/:userId/…`: own profile, notifications, received invitations, game proposals. |
| `modules/features/sessions` | `/sessions`: scheduled sessions, RSVP, attendance, shortlist, played games, status. Who may do what follows [ADR-0019](adr/0019-session-permissions.md): the organizer or group owner changes invites and the shortlist and can cancel; anyone invited who has not declined starts, records play and attendance, and finishes. Players always count as attended. Starting or finishing a session dated in the future moves its date to now; finishing with no game played needs `noGamesPlayed: true`. |
| `test/` | Backend e2e tests; `fake-clerk-token-verifier.ts` replaces Clerk and `fake-artwork-downloader.ts` the web. |

`core` modules own an entity; `features` modules compose several of them for a
screen of the app. New routes usually belong in a `features` module.

### Guards

| Guard | Purpose |
| --- | --- |
| `AuthGuard` | Requires a resolved account. Rethrows the middleware's error (for example `409 ACCOUNT_EMAIL_CONFLICT`), otherwise 401. On every controller except `health`. |
| `UserOwnershipGuard` | The `:userId` route parameter must be the caller. |
| `AdminGuard` | Requires `Account.isAdmin`. |
| `UserInGroupGuard` | The caller must be a member of `:groupId`, otherwise 403. A failed membership lookup (a database timeout or error) is rethrown, so it answers 503 `DATABASE_TIMEOUT` (or 500), never 403 (#245). |
| `GroupOwnerGuard` | The caller must own `:groupId`. |
| `GroupPeopleFeatureGuard` | 404 when `BOARD_VAULT_GROUP_PEOPLE_ENABLED=false`. |
| `RateLimitGuard` | `@RateLimit(...)` per account (or IP when anonymous), for one route or a bucket of routes that share a budget; the budgets are in `common/guards/rate-limits.ts`. Every signed-in write has one or a recorded reason not to ([api.md](api.md#rate-limits)). Answers 429 with `Retry-After`. Fails open without Redis. |
| `WriteCeilingGuard` | Global (`APP_GUARD`), so it runs before the others: at most 1,000 signed-in writes an hour and 5,000 a day per account, whatever the route. Leaves out reads, anonymous requests, administration routes and `@NoWriteCeiling()` (page views). Fails open without Redis. |

List `AuthGuard` first; the others read `request.user`.

## Frontend map (`frontend/src/app/`)

| Path | Responsibility |
| --- | --- |
| `app.routes.ts` | All routes and their guards. |
| `app.config.ts` | Providers; starts Clerk once the first page has painted (`afterFirstPagePaint`). `AuthOnlyGuard`, `AdminGuard` and API tokens start it sooner if they need it (`ClerkService.whenLoaded`); public pages, `GuestOnlyGuard` included, never wait for it. |
| `api/` | `Api` (every HTTP call), zod response schemas, shared types. The schemas turn stored artwork paths (`/artwork/…`) into full addresses on the API. |
| `core/services/clerk.service.ts` | Clerk lifecycle, sign-in and sign-up dialogs, the account panel, Clerk's navigations through the router, session token. |
| `core/services/login.service.ts` | Board Vault session state: verifies Clerk sessions with `/auth/clerk/status`, which brings the current user (#343). |
| `core/services/data.service.ts` | Shared signals for the current user and loaded data. |
| `core/services/connectivity.service.ts` | Whether Board Vault can be reached; drives the "can't reach Board Vault" banner ([Slow and failed requests](#slow-and-failed-requests)). |
| `core/guards/` | `AuthOnlyGuard`, `GuestOnlyGuard`, `AdminGuard`. |
| `core/interceptors/resilience.interceptor.ts` | Registered first. No request waits forever: reads give up after 12 s and are tried once more after 1 s on no answer, a timeout, or a 502/503/504; writes give up after 20 s and are never tried again. Failures without a usable answer become an `ApiUnavailableError` (`core/utils/apiUnavailable.ts`). |
| `core/services/problem-report.service.ts`, `core/errors/problem-error-handler.ts` | Problem reports ([Problem reports](#problem-reports)): `ProblemErrorHandler` replaces Angular's `ErrorHandler`, `listenForProblems` catches what happens outside Angular, and `ProblemReportService` sends them. |
| `core/interceptors/auth.interceptor.ts` | Adds the Clerk token; on 401 signs out and redirects to `/login`. |
| `pages/` | One folder per route (landing, auth, dashboard, groups, group view, collection, games, play, sessions, settings, errors). |
| `components/` | Reusable UI: cards, modals, forms, `ui/` primitives (button, icon, dialog). |
| `layout/` | `layout-complete` (header, footer, handoff) and `layout-basic` (focused actions). Both show `connectivity-banner` above the page, and `account-pending` (a page skeleton, then the handoff) while the account is confirmed; `boot-frame` is the frame before the first layout exists. |
| `modules/admin/` | Lazy-loaded admin area. |

### Shared state

Root services that hold one account's data. Each owner clears itself when
`DataService.currentUser` becomes `null` on sign-out, and loads still running
for the previous account are cancelled, so the next account starts empty
(`core/services/sign-out-state.spec.ts`).

`DataService` keeps the signed-in person's lists in a small keyed cache
(`core/async/resource-cache.ts`, [ADR-0029](adr/0029-lists-loaded-when-shown.md),
#263). Nothing loads at sign-in that no open page shows:

- **A page names what it shows.** It calls `dataService.use([...keys])` from
  its constructor, and counts as using those lists until it is destroyed. The
  keys are `games`, `groups`, `groupInvitations`, `notifications`,
  `invitations`, `reviews`, `meets`, `history`, `historySummary`,
  `wishlist`, `collectionActivity`, `proposals`, `proposalStats` and
  `stats`.
  - The header's inbox uses `notifications` and `invitations`.
  - The avatar menu uses `proposalStats` from its first open.
  - Home names everything Home shows.
  - A page that reads a list without naming it shows it as loading on a cold
    load.
- **First use, then fresh, then stale.** The first use loads the list:
  `loading`, a failure toast, and *Try again*. Another use within
  `FRESH_FOR_MS` (30 s) of the last answer asks nothing. A later one shows
  what is kept at once and reads it again quietly
  (`ResourceSignal.revalidate`): the state stays `ready`, a failure keeps what
  is shown without a word, and an answer equal to what is shown changes
  nothing.
- **Shared reads.** A read already on its way is shared.
- **Writes invalidate.** The `refreshX` methods run after a write and on
  *Try again*. A list an open page uses reloads at once (`refreshing`, as
  before). Any other list is marked stale, so the next page that shows it
  reloads it (`refreshing` too), and an answer still on its way for it is
  dropped.
- **A group's game nights** are kept by group
  (`groupHistoryByGroupId`): its page shows them at once and reads them again
  quietly on each visit. `refreshUserHistory` forgets them all.
- **The same person read again** (a new username, a saved profile) reloads
  what the open pages show and marks the rest stale.

| Owner | Holds |
| --- | --- |
| `DataService` | The current user and the lists loaded for them, each loaded when a page shows it (above): games, groups, invitations, notifications, reviews, sessions, history (the latest page, with totals the server counts; screens that page further read their own), wishlist, activity, proposals, proposal stats, stats. Each list is a `ResourceSignal`: `userX` is its value and `userXState` its `ResourceState` (loading, refreshing, error, ready), so a page tells "not loaded yet" and "failed" from "empty" (#256). A reload never empties a list first: it stays on screen, `refreshing`, until the answer replaces it, and a failed reload keeps it. Signing out puts every list back to `loading`. `refreshInbox()` quietly reloads notifications and invitations when the inbox opens and every minute while the page is in view; an answer still on its way is dropped when a newer look or a read or delete starts. `refreshSharedActivity()` also reloads game nights (at most once a minute) when the tab comes back into view, if a page shows them; otherwise it marks them stale. Your groups are overviews: people and counts, no games (#262). The pending invitations of the groups you own (`invitationsGroupIndex`, one request per group, key `groupInvitations`) come with your groups, only while a page shows them (Home, a group's page, editing a group). A page about a group's games reads its shelf (`groupShelf(groupId)`: its games once, who brings which, the members' ratings), kept until your groups load again with a change (adding or removing a game reloads them, for their counts) or you rate a game; `groupWithShelf(groupId)` gives one group with each person's games, and `userGroupsWithShelves` every group's, read and kept up to date only while a page showing it is open (`loadUserGroupsWithShelves(destroyRef)`, which also uses your groups: the game page and Reviews). |
| `LoginService` | Whether the session is ready, the current user id, and whether they are an admin. |
| `PendingProposalsService` | The pending proposal count behind the admin badges. |
| `GroupViewService` | The open group and its library filter (number of players). |
| `BrowsePageService` | Catalogue search results, term, page, filters (players, length, tags, hide owned, sort) and the tag list. The page URL is the source of truth for the term and filters (`?q=&players=&length=&tags=&hideOwned=&sort=`), so a filtered view survives a reload and can be shared; filtering runs on the server. |
| `AdminGamesManageService` | Admin catalogue search results and term. |

Page state lives in the page component. Subscriptions that do not complete on
their own (router events, route params, form value changes) end with the
component through `takeUntilDestroyed` or `toSignal`.

### Slow and failed requests

`resilienceInterceptor` makes sure no request waits forever (#240):

- A read (GET, HEAD, or a request marked `asReadOnly()`) gives up after 12 s. It is tried once more after 1 s
  when there was no answer, a timeout, or a 502, 503, or 504. It is never
  retried after a 4xx or a 500.
- Every other request is a write. It gives up after 20 s and is sent only
  once. A write is only sent again by the page, when the person asks, and
  creating a game night then carries the same `Idempotency-Key` (#246; see
  [api.md](api.md#creating-safely-twice)).
- The time limit includes fetching the Clerk token. With progress events it
  is the longest silence between two of them.
- A timeout while the device slept is not Board Vault's (#355): the page was
  hidden at some point, the timer fired more than 2 s late (the page was
  frozen), or the request started less than 5 s after the page woke
  (`PageWakeService`: back into view, restored from the back-forward cache,
  or back online). Its `ApiUnavailableError` has `asleep` set: it is not
  reported as a problem, does not show the outage banner, and a read waits
  until the page can be seen before its retry.

Pages read failures like this:

- `ApiUnavailableError` (`core/utils/apiUnavailable.ts`) means Board Vault
  did not answer. Its `kind` is `timeout`, `network` (status 0) or
  `server` (5xx).
  - It is still an `HttpErrorResponse` with the same status and body, so
    code that reads `status` keeps working.
  - `isServerUnreachable()` is true for it. A 401, 403, 404, 409, or 422
    passes through unchanged.
- For a write that timed out after it was sent, lost its connection, or got
  a 504, or a 503 `DATABASE_TIMEOUT` (the database may have committed before
  it stopped answering), the outcome is unknown and it may have been saved. A write that
  timed out while still waiting for the Clerk token was never sent, so its
  outcome is known. `isSaveOutcomeUnknown(error)` is
  true, and the page should say so rather than "it failed".
- A caller that retries on its own schedule passes `withoutReadRetry()` as
  the request's `HttpContext`. The quiet inbox refreshes and the sign-in
  handoff do this.
- A `POST` that only reads, such as the recommendations, passes
  `asReadOnly()`. It then gets the read limit and retry and is never
  "outcome unknown".
- An operation that may legitimately take longer than its limit, including a
  slow write, sets `REQUEST_TIMEOUT_MS`. The artwork upload uses 90 s.

When Board Vault cannot be reached, the app shows one banner instead of a
toast per failed list (#241):

- `ConnectivityService` is degraded while the browser is offline, or since a
  request ended with no answer, a timeout, or a 502, 503, or 504.
  `resilienceInterceptor` reports the final outcome, after its retry, before
  the caller hears of it.
- It recovers on the next answer from Board Vault, a 4xx included. A 500 is
  neither: Board Vault answered, but with a bug in one place.
- `<app-connectivity-banner>` sits under the header in `layout-complete` and
  above the page in `layout-basic`, once the account is known. Before that,
  the sign-in handoff screen says it.
- Its Try again, the next answer, and the browser coming back online make
  `ConnectivityService.refreshes` emit, once per recovery. `DataService`
  then reloads the lists that failed and quietly refreshes the inbox and
  game nights, if a page shows them. A page that loads its own data and shows
  an error can listen too, as the game page does.
- While degraded, `DataService` and the game page leave out their
  load-failure toasts. The lists still set their error signals, so pages
  keep saying in place what is missing. A failed save still says so.

A save never leaves a value on screen that is not stored (#242):

- A control shows the stored value until the save succeeds. While it saves,
  it is locked and its button shows it is busy; when it fails, the reason
  sits next to the control (`role="alert"`), not only in a toast, and focus
  goes back to where trying again starts.
- `isSaveOutcomeUnknown(error)` picks the message: "wasn't saved" or "we
  couldn't confirm it was saved". Where the page can read the value back, it
  does, and shows whichever it is.
- `DataService.updateCurrentUserData` (display name, avatar) resolves once
  stored and rejects when not, changing nothing; the display-name form and
  the avatar dialog say why. The avatar dialog saves on Save, not on each
  pick. A save that went through but could not be read back is applied as
  sent.
- A native `<select>` or radio keeps what was picked even when its
  `[value]`/`[checked]` binding did not change, so a failed save puts it
  back by hand (the group page's person editor, Settings → Language).
- The group page's person editor reads the people again after each change
  without taking the list off screen (`loadGroupPeople(id, { quiet: true })`),
  so the open editor keeps its place, and focus goes back to the menu that
  saving had locked. A save answered after the page was left changes nothing
  and moves no focus.
- A game night's invite chips change only once the server has stored the new
  list. When a change fails, the message naming the person sits under the
  people list, outside the editor, so it still shows if Done was pressed
  while saving. When the outcome is unknown, only the invite lists are read
  again. Answers and attendance save on their own, so the re-read leaves them
  alone.

A list of a group's people is never quietly swapped for its member accounts
(#243). The group people include everyone without an account, so a page that
cannot load them would leave those people out without saying so:

- Recording a night, planning one, What to play, and the invite form in Manage
  group each keep a "people loading" and a "people failed" state for
  `GET /groups/:id/people`. Recording and planning also load the catalogue of
  games only group people own, and a failure there counts as the same failure.
  Planning applies the people and the catalogue together.
- While the people load, Next, Plan game night, and the suggestions wait. When
  the load fails, the people list gives way to a message (`role="alert"`) with
  Retry, and nothing can be saved with the member accounts alone. In Manage
  group, a plain invitation can still be sent; one opened for a particular
  person (`?person=`) waits, so it is not sent unlinked.
- Retry keeps the message on screen until the answer comes and ignores a
  second press. On success, focus moves to the first person (the person menu,
  or the invite field, in Manage group) unless it was moved meanwhile. A newer
  load or a change of group makes an older answer count for nothing.
- A group with no group people (an empty list, not a failure) still works with
  its member accounts, as before. Correcting a night whose group people are
  all gone says so instead of leaving Next locked.

An error never leaves a page without a way on (#244):

- A game night's page never waits for your groups (#258). It asks for the
  night and its plays at once, shows the header when the night arrives, then
  asks for the night's group, its people and (for a night with group people)
  their catalogue together. The group comes from the groups already listed, or
  alone (`GET /dashboard/users/:userId/group-overviews/:groupId`) when it is
  not listed or the list failed, with its shelf (#262). Until the night arrives the page shows its
  skeleton; then the header, with placeholders for its counts and buttons, and
  the body as a skeleton shaped by the night until its group has loaded
  (`detailsState`); the played games have their own (`recordingState`) (#260).
  When the night can't be loaded, the page says so; when its group can't, the
  header stays and the failure shows under it. Either way Retry asks for both
  again, the group afresh. A groups refresh that fails after the night is
  shown leaves it on screen.
- Opening another night, game or group person from one of those pages (a
  notification, Similar games) builds the page afresh. Their routes are marked
  `remountOnParamChange`, and `RemountOnParamChangeStrategy`
  (`core/routing`) keeps Angular's own reuse for every other route. Anything
  the first page was still waiting for, saves included, then belongs to the
  page that was left; nothing typed or loaded for it carries over. The group
  page is not marked: it follows its address itself, for the group switcher.
- An address whose id is not one (`/games/abc`, `/sessions/0`,
  `/groups/x/edit`) shows the 404 page, titled as such: every route with ids in
  its address takes `canMatch: [idsInAddress]` (`core/routing`), so none of
  those pages opens to wait for something that cannot exist. An id that is one
  but names nothing (`/games/999999`) still reaches its page, which asks for it.
- Taking over a person prepared for you tells two failures apart. "Not there
  for you" (a 403 or 404, or a person you can't claim) still offers joining as
  a new person. Board Vault not answering offers only Retry, since joining as
  new would change who you are in the group.
- A game or game night Board Vault answers 404 for (`isNotFound()`,
  `core/utils/notFound.ts`) says it is not there, with a way on (Browse, your
  game nights) and no Retry, toast, or connection advice: asking again would
  not change it. Any other failure still says "Check your connection" and
  offers Retry. The group page offers no group action (Plan a game night,
  Manage group) for a group that is not there for you.
- Browse asks for the next page without moving to it. When that page fails,
  the games already shown stay, and a message under them offers Try again for
  that page only; Load More comes back once it loads. A new search or filter
  forgets the failed page.
- As in #243, Retry and Try again keep the message, busy, until the answer
  comes, and on success focus moves to what appeared (the heading of the
  person to take over, or the first new game) unless it was moved meanwhile.

### Routes

| Route | Guard | Page |
| --- | --- | --- |
| `/` | none | Landing |
| `/login`, `/register` | `GuestOnlyGuard` | Clerk sign-in and sign-up; a "new accounts are paused" notice while self-registration is off |
| `/dashboard` | `AuthOnlyGuard` | Home (see [ux-flows](ux-flows.md#home)): visible Record/Plan, upcoming nights, consistent group cards with personal pins/ordering, personal rating follow-up and recent history; new accounts retain first-group setup |
| `/groups/:groupId` | `AuthOnlyGuard` | Group page (`/groups` redirects to Home), top to bottom: next night and Group pulse (approximate worth, links to each person), recent nights, standings, library (filtered by number of players), games to buy, people. Deciding what to play happens on the night |
| `/groups/:groupId/members/:accountId`, `/groups/:groupId/people/:personId` | `AuthOnlyGuard` | One person in a group, with or without an account: the games they bring, their approximate collection worth (ADR-0016), and their game nights |
| `/create-group`, `/groups/:groupId/edit` | `AuthOnlyGuard` | Group create and settings (invitations) |
| `/groups/:groupId/people/:personId/claim` | `AuthOnlyGuard` | Claim a group person |
| `/groups/:groupId/sessions/new`, `/sessions/:sessionId` | `AuthOnlyGuard` | Plan and view sessions |
| `/collection`, `/collection/…` | `AuthOnlyGuard` | Collection hub (a card per subpage and recent activity); My Games, browse, reviews, wishlist, propose a game |
| `/games/:gameId` | `AuthOnlyGuard` | Game detail |
| `/play`, `/play/…` | `AuthOnlyGuard` | Play hub (a card per subpage); upcoming, recommendations, log a session, history |
| `/settings`, `/settings/profile`, `/settings/appearance`, `/settings/language`, `/settings/account` | `AuthOnlyGuard` | Settings: how groups see you, theme and text size, the account's language (listed only when there is a language to choose), and sign-in through Clerk's panel (`/settings/security` redirects to account; ADR-0017) |
| `/admin`, `/admin/panel`, `/admin/proposals`, `/admin/proposals/:id`, `/admin/manage-games`, `/admin/manage-games/:id`, `/admin/manage-tags` | `AdminGuard` | Administration: overview (on desktop `/admin` opens it; on phones it is the list of areas), proposals and the review of one, the catalogue and the edit form of one game, tags (lazy chunk, inside the app layout) |

The app has three sections: Home (groups and their pages), Collection
(games, browse, reviews, wishlist), and Play (upcoming, what to play,
history), defined once in `layout/app-sections.ts`. Signed in, the header is
one bar: the logo (to Home), the sections (desktop), the inbox (pending group
invitations and notifications, one count), and the avatar menu (Settings,
theme, My submissions, Administration for admins, About and source code,
Sign out). Collection and Play pages add their subsection tabs below it.
Below `lg` the sections move to a bottom tab bar. The full footer (landing
sections, sign-in, theme) is for signed-out visitors; signed in, the footer
is one line on desktop and absent on phones, where the tab bar ends the page.
Header popovers use the disclosure pattern
(`core/utils/disclosure.ts`): Escape, a click outside, or a navigation closes
them.

`LayoutCompleteComponent` wraps browsing pages; `LayoutBasicComponent` wraps
focused actions (create, edit, claim, propose) without navigation; each of
those pages starts with a back link (`appBackLink`) instead. The
not-found page (`**`) sits in `LayoutCompleteComponent` too, in a parent of
its own after both, so the wildcard only matches once no page in either
layout did. Both layouts are marked `SHOWS_AUTH_HANDOFF` and show a page
skeleton (Home's own on the way to Home, #343) in the app's frame instead of the page while a signed-in account is
still being resolved (the handoff screen once that is slow or fails; see
[authentication.md](authentication.md)), so `AuthOnlyGuard` lets the first navigation through instead of
holding it on a blank page; `auth.guard.spec.ts` fails if a guarded page sits
in a layout without that flag. Before the first page's layout exists,
`AppComponent` draws the same frame (`layout/boot-frame`) while the guard
waits for Clerk (#259); the focused layout's `FOCUSED_LAYOUT` data makes that
frame the skeleton alone.
`SidebarLayoutComponent` is the shell for areas with their own sections
(Settings, and Administration under `/admin`, which stays a lazy-loaded
chunk that only admins download): sidebar and section side by side on desktop, and on phones a
list of sections at the base route that opens each section full width.

Every page but the landing page is a lazy chunk. `SectionPreloadingStrategy`
(`core/routing/section-preloading.ts`, #264) loads the pages of Home,
Collection and Play ahead (the paths in `APP_SECTIONS`), so a first visit
to a section does not wait for its code: only once you are signed in, one
chunk at a time in an idle moment, and never when the browser asks to save
data or the connection is 2G. Administration loads ahead for admins only;
every other page loads when it is opened. When moving to another page takes
more than 300 ms (its code still loading, a guard waiting), a thin bar along
the top says so (`layout/navigation-progress`); the first page has the boot
frame instead.

`ThemeService` owns the colour scheme: `localStorage.theme` is `system`
(the default), `light`, or `dark`. `system` follows the OS live, and the
service keeps the `theme-color` meta tags on the theme actually shown. The
inline script in `index.html` applies the same rules before the first paint.

### Languages

The interface is built once per language with `@angular/localize`
([ADR-0024](adr/0024-interface-languages.md)): `npm run build` writes
`dist/frontend/browser/<locale>/` for `en`, `es`, `fr`, `de`, and `it`, each
with its own `<html lang>`, `<base href="/<locale>/">`, `LOCALE_ID`, and web
manifest, and [`scripts/assemble-locales.mjs`](../frontend/scripts/assemble-locales.mjs)
moves the shared files of `public/` to the root, where the pages link them
(`/favicon.svg`, `/runtime-config.js`, `/images/…`). Routes and router links
are written without the prefix; the base address adds it.

- [`core/i18n/locales.ts`](../frontend/src/app/core/i18n/locales.ts) lists the
  supported languages and the offered ones (`OFFERED_LOCALES`, only those
  fully translated), and chooses a language for an address without a prefix:
  the `bv_lang` cookie, then `Accept-Language`, then English.
- On Vercel, [`frontend/middleware.ts`](../frontend/middleware.ts) answers
  every address without a prefix that is not a file with a `307` to the same
  path and query under that language (`/register?next=…` →
  `/en/register?next=…`), and
  [`frontend/vercel.json`](../frontend/vercel.json) sends each prefix's app
  routes to its own `index.html`. An address ending in a file extension is
  never an app route: a missing file is a `404`, not the app's page (#354).
  `scripts/serve-dist.mjs` does the same locally.
- A tab left open across a deploy can ask for a page chunk the deploy
  removed. The router's error handler
  ([`core/routing/chunk-recovery.ts`](../frontend/src/app/core/routing/chunk-recovery.ts))
  then loads the destination in full, which brings the new build; at most
  once every 30 seconds, so a chunk that is really broken cannot loop.
- Messages live in `frontend/src/locale/` (XLIFF 2.0): `messages.xlf` is
  extracted from the source (`npm run i18n:extract`, which keeps existing
  translations), and `messages.<locale>.xlf` holds each translation.
  `npm run build` fails when a message has no translation in any language
  (`scripts/i18n-translations.mjs check`: Angular itself would quietly show
  the English), and CI fails when the extracted file is stale.
  `npm run i18n:missing` lists what needs translating and `npm run i18n:apply`
  writes translations from a JSON file.
- Dates, times, and numbers go through
  [`core/i18n/format.ts`](../frontend/src/app/core/i18n/format.ts)
  (`formatDateTime`, `relativeDays`, `timeAgo`, `formatNumber`), which use the
  build's language (`$localize.locale`) with European conventions (`en-GB`
  for English). `isoDay` makes `YYYY-MM-DD` day keys, a data format. No
  component names a locale.
- The landing (`/`) links its address in every offered language with
  `<link rel="alternate" hreflang>`, and `x-default` to `/en/`
  (`AppComponent.updateLanguageAlternates`); its canonical address is its own
  language's. Since the public launch (#157) the public pages (`/`, `/privacy`, `/help`, `/login`,
  `/register`) may be indexed; every other page sets `noindex`
  (`INDEXABLE_PATHS` in `app.component.ts`).
- The language menu next to the inbox (signed out, next to the menu button)
  is [`layout/language-menu/`](../frontend/src/app/layout/language-menu/).
  Each language is a link to the same page under its prefix, a full page load,
  and following it writes the `bv_lang` cookie. In production it lists the
  offered languages and the page's own; locally and in Vercel previews
  (`previewLocales` in the runtime config) it lists every supported language.
  It shows only under a prefix and when there is more than one language to
  choose; production offers all five languages.
- The account's language: signed in, choosing a language (in the menu or in
  Settings → Language) first saves it on the account
  (`PUT /users/:id` with `locale`), and loads the page in it only once it is
  saved. A failed save leaves the page in its language and says so under the
  choices (#242), with Try again and Switch for now. Switching for now loads
  the language without saving it, and marks the session as followed so it
  sticks until the next sign-in, which goes back to the account's language.
  Both go through
  [`AccountLanguageService`](../frontend/src/app/core/i18n/account-language.service.ts).
  When the account is loaded after sign-in, the same service moves the page to
  the account's language once per browser session (the `bv_lang_followed` flag
  in `sessionStorage`), so a language chosen later in the session sticks. It
  never moves anyone into a language that is not offered (the menu's list),
  nor a page without a prefix.
- Clerk's panels take the page's language from
  [`core/i18n/clerk-localization.ts`](../frontend/src/app/core/i18n/clerk-localization.ts):
  Clerk's own `@clerk/localizations` bundle, fetched only by pages in that
  language (a lazy chunk alongside Clerk), then our text where Clerk has no
  translation, then our own names ("Sign-in" for its account panel). English
  loads no bundle. Clerk's French and German use `vous` and `Sie`, an accepted
  exception (ADR-0024 amendment).
- `npm start` serves English at the root; `npm run start:es` (and `:fr`,
  `:de`, `:it`) serves one other language. The development servers have no
  prefix, so they show no language menu; use `npm run build` and
  `node scripts/serve-dist.mjs` to try it.

How to mark text, translate it, and which words to use:
[i18n.md](i18n.md).

## Problem reports

When something breaks for someone, we hear of it without being told
([ADR-0028](adr/0028-problem-reports-of-our-own.md), #247):

- **In the app**, `ProblemErrorHandler` (Angular's `ErrorHandler`) and
  `listenForProblems` (the window's `error` and `unhandledrejection`, scripts
  from other origins ignored) report errors nobody caught; a failed page chunk
  is told apart as `chunk`. `resilienceInterceptor` reports a request that,
  after its retry, timed out or got a 5xx, with the API's `requestId`.
- `ProblemReportService` sends each with `fetch` and `keepalive`, outside
  `HttpClient` (no token, no time limit, no banner), with the screen as a route
  template, the build (`environment.release`, the commit, from
  `runtime-config.js`) and the language. The same problem goes once a visit,
  at most 10 a visit, and only from production builds
  (`PROBLEM_REPORTS_ENABLED`).
- **In the API**, `ApiErrorFilter` hands unexpected exceptions to
  `ProblemsService.recordFromApi` through `afterResponse`.
- The API scrubs every text, keeps the browser as a family only, and adds to
  one `ProblemReport` row per problem per day
  ([data-model.md](data-model.md#tables)). Administration → Problems lists the
  last 30 days.

A handler that shows its own error (a toast) should catch the rejection
afterwards, so it isn't reported as unhandled.

## Security context

- **Assets:** account records (email, username), private collections, group
  and session history, and the provider secrets in Vercel.
- **Untrusted input** enters through the browser (every API request), Clerk
  webhooks (signature-verified), and the images an admin
  points the API at: those are downloaded only from public addresses and
  decoded and re-encoded before they are stored (ADR-0015).
- **Trust boundary:** the API. The browser only holds a Clerk session token
  and the publishable key; the API verifies the token, resolves the local
  account, and authorizes every target object ([authentication.md](authentication.md)).
- **Providers own:** credentials, sessions, and MFA (Clerk); TLS, DDoS, and
  runtime isolation (Vercel); storage encryption and backups (Turso);
  cache storage (Upstash). Board Vault owns authorization, input validation,
  and what it logs.
- Secrets live only in Vercel and the owner's password manager
  ([environments.md](environments.md)); reporting is in
  [`SECURITY.md`](../SECURITY.md).

## Contracts and decisions

- API contract: [api.md](api.md) and [`api/openapi.json`](api/openapi.json).
- Tables and relations: [data-model.md](data-model.md).
- Why things are the way they are: [ADRs](adr/README.md).
