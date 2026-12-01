# Environments

Every environment and every variable in one place. This page lists names and
where they are set, never values.

## Environments

| Environment | Frontend | API | Database | Clerk | Redis | Who can change it |
| --- | --- | --- | --- | --- | --- | --- |
| Local | `localhost:4200` (`npm start`) | `localhost:3000` (`npm run dev`) | Your own SQLite file, `data/board-vault.local.db` | Development instance | Off (optional [local profile](how-to/run-with-redis.md)) | You |
| Shared development | Local | Local | Turso `board-vault-development` | Development instance | Off | David (reset/refresh is an owner operation) |
| CI | Built in GitHub Actions | Built in GitHub Actions | Temporary SQLite files | Placeholder key, never contacted | Off | Pull requests |
| Production | `board-vault.com/<locale>/` (Vercel `board-vault-front`) | `backend.board-vault.com` (Vercel `board-vault-back`) | Turso `board-vault` | Production instance | Upstash | David |

Vercel builds only from `main` and only when non-documentation files changed,
so documentation-only pushes do not deploy. Pull request previews are not
deployed. The backend project has placeholder Preview variables (an
unreachable database URL, a dummy Clerk key, Redis off), not secrets, so an
owner-forced preview can boot and answer `/health`; `/health/ready` stays not
ready there.

**Forcing a production build (David only).** The ignore step also cancels a
same-commit `vercel redeploy`, so a changed Vercel variable does not reach
production by itself. To force one build:

1. Save the project's `commandForIgnoringBuildStep` to a file.
2. Set it to `exit 1` (`PATCH https://api.vercel.com/v9/projects/<name>`, with
   the token from the Vercel CLI's `auth.json`).
3. Redeploy.
4. Restore the saved command as soon as the deployment is *Building*.

Deployment URLs are behind Vercel authentication, so check health through the
public domains.

Production runs in Europe, close together: the API in Vercel `dub1`
(Dublin, set in `backend/vercel.json`), both Turso databases in AWS
`eu-west-1` (Ireland), and Upstash Redis in AWS `eu-central-1` (Frankfurt).
A request makes several database queries in a row, so the API must stay next
to Turso; move them together.

**Moving Redis to another region (David only).** Only production has Redis
(shared development and previews run with it off), and everything in it is
disposable: cached views are rebuilt from Turso and rate-limit counters start
again, so nothing is copied. About 15 minutes (#255):

1. Measure before, once the timing lines have been in production for a full
   day. In the Vercel logs of `board-vault-back`, search
   `cache.request.completed` and note the typical `durationMs` of `get`,
   `set`, and `ping` (one round trip each), for warm requests
   (`firstOnInstance: false`) and for each instance's first one. Leave out
   `increment`, logged only when slow or first, and the operations that make
   several calls. Count `cache.request.failed` lines with
   `errorName: TimeoutError` ([Monitoring](#monitoring)).
2. In Upstash, create a Redis database with its primary region in the new
   region (AWS `eu-west-1`, next to the API and Turso) and no read regions.
3. In Vercel, replace `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`
   for Production with the new database's REST values, then force a
   production build (above). Keep the old database until the next step passes.
   To roll back, empty the old database from the Upstash console (its cached
   views missed the changes made meanwhile), put its values back, and force a
   build.
4. Check that `/health/ready` reports `cache: up`, then compare the same log
   search with step 1. The new database starts empty, so expect more cache
   misses and Turso reads for a while: compare durations, not hit rates.
5. Delete the old database, and update the region here and on `/privacy`
   (the Upstash entry and its date, in all five languages, ADR-0026).

Every install uses npm 11.19.1, the npm that ships with the Node in `.nvmrc`
(`packageManager` records it; both `vercel.json` files run
`npx npm@11.19.1 ci`). CI and Vercel install with `--ignore-scripts`: neither
app needs a dependency's install script to build or run, so none may run on
a deploy. If a new dependency needs one, list it here and run it explicitly
in the install command.

To use the shared development database instead of your own SQLite file, set
`TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in `backend/.env` to the values
David shares. It holds the game catalogue and sample groups with play history.
Everyone connected reads and writes the same data, so what you add is visible
to the others; David can rebuild it from scratch when it gets messy. The
`organizer+clerk_test@example.com` fixture stays the default for your own
local database.

## Backend variables

Set locally in `backend/.env` (start from
[`backend/.env.example`](../backend/.env.example)). Set in production in the
Vercel `board-vault-back` project. [`validateEnv.ts`](../backend/src/common/validators/validateEnv.ts)
checks them at startup.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NODE_ENV` | No | `production` switches CORS to the production origin, hides Swagger, and makes the production checks below required. Vercel sets it. |
| `PORT` | No | API port, default `3000`. |
| `TURSO_DATABASE_URL` | Yes | `file:…` for local SQLite, `libsql://…` for Turso. |
| `TURSO_AUTH_TOKEN` | For `libsql://` URLs | Turso database token. Ignored for `file:` URLs. |
| `CLERK_SECRET_KEY` | Yes | Verifies Clerk session tokens and calls the Clerk API. `sk_test_…` everywhere except production. |
| `CLERK_JWT_KEY` | No | The instance's JWT public key (Clerk Dashboard > API keys > JWT public key, the PEM from `-----BEGIN PUBLIC KEY-----` to `-----END PUBLIC KEY-----`; on one line with `\n` written out also works). Set, session tokens are verified without fetching Clerk's keys over the network. Unset, they are fetched and cached as before. Each Clerk instance has its own: production and development differ. A value that is not a PEM public key stops the API at startup, since it would answer `401` to everyone. |
| `CLERK_PUBLISHABLE_KEY` | Locally | Not read by the API. The frontend startup script reads it from `backend/.env`. |
| `CLERK_AUTHORIZED_PARTIES` | Production | Comma-separated origins allowed to present session tokens. |
| `CLERK_WEBHOOK_SIGNING_SECRET` | No | Signing secret (`whsec_…`) of the Clerk webhook endpoint. Turns on `POST /webhooks/clerk` ([ADR-0013](adr/0013-clerk-user-lifecycle.md)); unset, the endpoint answers `404`. |
| `BOARD_VAULT_SELF_REGISTRATION_ENABLED` | No | `true` lets a new Clerk user create an account (otherwise only existing accounts sign in). `true` in production since the public launch (#157); set it to `false` to pause new accounts while existing ones keep signing in. The API logs a warning at startup while it is `true`; that is expected. |
| `BOARD_VAULT_GROUP_PEOPLE_ENABLED` | No | `false` turns off the group-people routes without touching data. |
| `UPSTASH_REDIS_REST_DISABLE` | No | `true` turns off caching and rate-limit storage. Rate limits then fail open. |
| `UPSTASH_REDIS_REST_URL` | When Redis is on | Upstash REST endpoint. |
| `UPSTASH_REDIS_REST_TOKEN` | When Redis is on | Upstash REST token. |
| `USAGE_PSEUDONYM_SECRET` | Production | Long random value (`openssl rand -hex 32`) that turns account ids into usage pseudonyms ([ADR-0021](adr/0021-own-usage-analytics.md)). Unset, nothing is recorded. Changing it starts every pseudonym afresh. |
| `RATE_LIMIT_KEY_SECRET` | Production | Long random value (`openssl rand -hex 32`) that keys the rate-limit counters (HMAC), so a stored key cannot be reversed to an IP address or account id (#321). Unset locally, the counters still work. Changing it only restarts the counters. |
| `CRON_SECRET` | Production | Long random value. Vercel Cron sends it as `Authorization: Bearer …` to `GET /internal/daily-maintenance` (`backend/vercel.json`, daily at 03:30 UTC), which rolls up and expires usage events and deletes expired Idempotency-Key records. Unset, the route answers `404`. |
| `CORS_ORIGINS` | No | Extra comma-separated browser origins. Local defaults already allow ports 4200 and 4300. |

Vercel also sets `VERCEL` and `VERCEL_ENV`. The API uses them to trust the
Vercel proxy hop (real client IPs for rate limits) and to hide Swagger.

### Opening or pausing sign-up

Three switches must agree:

1. `BOARD_VAULT_SELF_REGISTRATION_ENABLED` on the Vercel `board-vault-back` project (the API refuses new accounts without it).
2. The same variable on `board-vault-front`, which decides whether `/register` offers sign-up. It is read at build time, so force a production build after changing it.
3. Clerk's sign-up mode on the production instance: `public` to open, `restricted` to pause (`clerk config patch --instance prod --json '{"auth_access_control":{"sign_up_mode":"public"}}'`). While it is `restricted`, Clerk's own window says "Access restricted" whatever Board Vault's switches say.

## Frontend configuration

The frontend has no `.env` file. `npm start` and `npm run build` run
[`scripts/generate-runtime-config.mjs`](../frontend/scripts/generate-runtime-config.mjs),
which writes the ignored `frontend/public/runtime-config.js` from:

| Variable | Source locally | Source in production |
| --- | --- | --- |
| `CLERK_PUBLISHABLE_KEY` | `backend/.env` | Vercel `board-vault-front` |
| `BOARD_VAULT_SELF_REGISTRATION_ENABLED` | `backend/.env` | Vercel `board-vault-front`, `true` since the launch (#157); read at build time, so a change needs a forced build |
| `VERCEL`, `VERCEL_ENV` | Not set, so `previewLocales` is `true` | Set by Vercel: `previewLocales` is `true` only when `VERCEL_ENV` is `preview` |

`previewLocales` lets the header's language menu list every supported
language, not only the offered ones, so a translation can be checked before it
is offered ([ADR-0024](adr/0024-interface-languages.md)). A Vercel build that
does not say which environment it is counts as production.

Only public values may go there. The API base URL is fixed per build in
[`src/environments/`](../frontend/src/environments/).

## Secrets handling

- The development `backend/.env` is shared privately by David (Bitwarden Send).
  It contains only development keys.
- Production values live in Vercel and in David's password manager. Nobody
  else needs them for development.
- If a secret lands in Git, an issue, a PR, or a chat, tell David so it can be
  rotated.

## Firewall

Floods from many addresses, or anonymous ones, are for Vercel's firewall: they
are turned away before they reach the API, Turso or Redis, and blocked
requests are not billed (#384). Everything below is on the free Hobby plan;
paid add-ons are out of scope. The API's own limits are in
[api.md](api.md#rate-limits).

- **Always on:** Vercel's DDoS mitigation, at no cost.
- **Live on the API project (`board-vault-back`) since 2026-12-01:** one
  rate-limit rule, "API rate limit per IP", the one Hobby allows. Path starts
  with `/`; key: IP address; fixed window of 60 seconds; 600 requests;
  action: rate limit (`429`). That is ten a second from one address, above
  what a whole club on one Wi-Fi sends. Hobby includes 1,000,000 allowed
  requests a month for rate-limit rules; check the Firewall usage page if
  traffic grows.
- **Managing it (David):** the Vercel CLI or the dashboard (Firewall,
  Configure). Changes are staged as a draft and take effect when published,
  without a redeploy. To check what is live, and to recreate the rule if it
  is ever lost:
  ```shell
  vercel firewall status --project board-vault-back
  vercel firewall rules list --project board-vault-back
  vercel firewall rules add "API rate limit per IP" --project board-vault-back \
    --condition '{"type":"path","op":"pre","value":"/"}' --action rate_limit \
    --rate-limit-keys ip --rate-limit-requests 600 --rate-limit-window 60 --yes
  vercel firewall diff --project board-vault-back
  vercel firewall publish --project board-vault-back --yes
  ```
- **Not on the API:** Attack Mode and any `challenge` rule. The app calls
  the API from scripts, which can't pass a challenge, so every request would
  fail. On the frontend project (`board-vault-front`) Attack Mode is fine
  during an attack.
- **Blocking an address:** the project's IP blocking (`vercel firewall
  ip-blocks`, or Firewall, IP Blocking in the dashboard) or a `deny` custom
  rule; publish afterwards. Keep `/internal/daily-maintenance` out of any `deny`
  rule: Vercel Cron calls it.
- **Not on Hobby:** rules keyed on anything but the IP (such as the
  `Authorization` header), token-bucket limits, and persistent actions.
  Per-account limits are the API's job.

## Monitoring

- **Uptime:** the [`uptime.yml`](../.github/workflows/uptime.yml) workflow
  checks `https://backend.board-vault.com/health/ready` every 15 minutes
  (three tries). While it fails, one issue labelled `incident` stays open and
  is assigned to David; the first healthy check closes it. To test the alert,
  run the workflow manually with a bad URL.
- **Logs:** on Vercel the API writes one JSON object per line. Every line
  inside a request has its `requestId` (also returned as `X-Request-Id` and in
  error bodies); `http.request.completed` adds the route template, status,
  duration, and account id; `provider.timeout` marks a slow provider and
  `database.retry` a read retried after a database timeout. Each Redis request
  writes `cache.request.completed` with its `operation` (`get`, `set`,
  `increment` for rate limits, `ping` for `/health/ready` (at most once every
  10 seconds per instance), …), `durationMs`, and
  `firstOnInstance`, true for an instance's first request, which also opens
  the connection; `cache.request.failed` adds `errorName` (`TimeoutError` past
  the 250 ms limit) and turns the cache and rate limits off on that instance
  for 30 seconds. `increment` runs on almost every request, so it writes a
  completed line only when it takes 100 ms or more, or is the first. Search
  Vercel logs by any of these values. No bodies, emails, or tokens are logged.
  The Vercel logs keep `log`, `warn`, `error`, and `fatal` lines only: the SQL
  template of every query and `@LogFeature`'s method entry and exit are
  `verbose` lines, shown in local output and left out of the Vercel logs (#254).
- **Daily maintenance:** Vercel Cron calls `GET /internal/daily-maintenance`
  once a day (03:30 UTC) with `CRON_SECRET`. It writes one
  `usage.daily_maintenance` log line with how many daily counts it made and
  how many raw usage events it deleted, and one
  `idempotency.expired_keys_deleted` line with how many expired
  Idempotency-Key records it deleted, and one `problem.expired_reports_deleted`
  line with how many problem reports older than 30 days it deleted. A missed
  day is caught up on the next run. To run it by hand:
  `curl -H "Authorization: Bearer $CRON_SECRET" https://backend.board-vault.com/internal/daily-maintenance`.
- **Usage:** Administration → Usage in the app (ADR-0021).
- **Problems:** Administration → Problems in the app lists what broke in the
  app or the API in the last 30 days, scrubbed and with nobody named
  ([ADR-0028](adr/0028-problem-reports-of-our-own.md)). Each shows the build
  (the commit, from `VERCEL_GIT_COMMIT_SHA`, which Vercel sets for both
  projects) and, for a request, the `requestId` to look for in the logs while
  they last. Only production builds send reports.
