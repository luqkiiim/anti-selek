# Anti-Selek

Club-based badminton tournament web app for running live sessions, managing courts, and tracking club ratings.

## Highlights

- Email/password authentication with NextAuth credentials
- Self-service password recovery for claimed accounts by email
- Dashboard for creating, joining, and opening badminton clubs
- Club leaderboard, player profiles, and claim-request flow for placeholder profiles
- Host tournaments with configurable court count, selected members, and guests
- Four session formats:
  - `Points`: matchmaking uses current session performance
  - `Ratings`: matchmaking uses persistent player rating
  - `Ladder`: standings use current-session win/loss performance
  - `Race`: standings use current-session wins converted to race points
- Two session modes:
  - `Open`
  - `Mixed`
- Live court management with score submission, approval when required, and queued "next up" matches
- Pause/resume players during active sessions
- Late join support for admins during active sessions
- Rollback for the latest completed tournament in a club
- Matchmaking fairness controls for rotation load, wait time, grouping strength, and exact rematch avoidance where applicable

## Tech Stack

- Next.js `16.2.4` (App Router)
- React `19.2.3`
- TypeScript
- Tailwind CSS v4
- Prisma `5.22.0`
- SQLite for local schema/migrations and fallback local runtime
- LibSQL/Turso adapter for runtime when explicitly enabled locally or when production has Turso credentials
- NextAuth v5 beta
- Vitest
- Playwright

## Environment

Create `.env`:

```env
# Local database for Prisma migrations/dev
DATABASE_URL="file:C:/path/to/project/prisma/dev.db"

# Auth
AUTH_SECRET="replace-with-a-strong-secret"

# Optional Google sign-in (server only)
AUTH_GOOGLE_ID=""
AUTH_GOOGLE_SECRET=""
# Set to "paused" to stop new Google signups and connections.
# AUTH_GOOGLE_ENROLLMENT="paused"

# Optional platform admin allowlist (comma-separated emails)
ADMIN_EMAILS="you@example.com"

# Optional local runtime override
# - Leave unset to use SQLite locally
# - Set to true to force Turso in local dev
# - Set to false to force SQLite explicitly
USE_TURSO="false"

# Optional local-only verification helper
# - Set to true when you need to disable rate limits during repeated browser checks
# - Ignored in production
LOCAL_DISABLE_RATE_LIMITS="false"

# Optional approved development Turso database (never production locally)
TURSO_DATABASE_URL="libsql://..."
TURSO_AUTH_TOKEN="..."

# Optional avatar storage (required only when enabling profile photos)
BLOB_READ_WRITE_TOKEN="vercel_blob_rw_token"

# Password reset email delivery
RESEND_API_KEY="re_..."
RESEND_FROM_EMAIL="Anti-Selek <noreply@antiselek.com>"
APP_BASE_URL="https://antiselek.com"
```

Runtime database selection:

- Local development defaults to SQLite via `DATABASE_URL`, even if Turso credentials are present in `.env`
- Set `USE_TURSO=true` to opt into the approved development Turso database locally; endpoint and token pins are required
- Local builds and tests also default to SQLite, including with `NODE_ENV=production`
- Vercel Production requires Production-only `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`
- Vercel Preview requires Preview-only `PREVIEW_TURSO_DATABASE_URL` and `PREVIEW_TURSO_AUTH_TOKEN`; it rejects standard `TURSO_*` variables, production endpoints, unapproved tokens, and missing configuration
- Vercel Development has no production credentials and defaults to SQLite; deployed builds never fall back to SQLite or production on a configuration error
- `USE_TURSO=false` disables database access in deployed Production/Preview rather than selecting SQLite
- Prisma schema and `prisma migrate dev` still use the SQLite datasource from `DATABASE_URL`
- Profile photos use Vercel Blob and require `BLOB_READ_WRITE_TOKEN`
- Password reset emails use Resend and require `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, and `APP_BASE_URL`

### Google sign-in

Create a web OAuth client in [Google Auth Platform](https://console.cloud.google.com/auth/clients)
with the basic `openid`, `email`, and `profile` scopes. Register each exact callback
URL with its own environment's client, such as
`http://localhost:3000/api/auth/callback/google` for local development,
`https://<stable-preview-host>/api/auth/callback/google` for isolated Preview, and
`https://antiselek.com/api/auth/callback/google` for Production. Scope the Google
client ID and secret to the matching Vercel environment.

Apply the additive Google sign-in migration before setting the Google credentials
in that environment. With the credentials unset, password sign-in works before
the migration. Use the [database release policy](docs/database-release-policy.md)
for Production. The build never applies migrations. After Google accounts have been created, use
a Google-capable deployment for app rollback so those users can still sign in.
Pausing enrollment keeps existing Google connections usable.

## Local Setup

Use Node.js `24`. The repo pins Node `24` locally so development matches the
production runtime.

If you use `nvm`, run:

```bash
nvm use
```

1. Install dependencies

```bash
npm install
```

2. Run local migrations

```bash
npx prisma migrate dev
```

3. Choose runtime database

Use local SQLite runtime (default):

```bash
# .env or .env.local
USE_TURSO="false"
```

Use Turso intentionally in local dev:

```bash
# .env.local
USE_TURSO="true"
```

This requires approved development `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, plus the private development endpoint registration. See [database isolation](docs/database-isolation.md). Do not pull Production environment variables into local configuration.

To test profile photo uploads locally, create a public Vercel Blob store for the
same Vercel project and pull `BLOB_READ_WRITE_TOKEN` into your local env:

```bash
vercel env pull
```

4. Start the app

```bash
npm run dev
```

Open `http://localhost:3000`.

If you are doing repeated in-app browser verification against local routes and
run into `429 Rate limit exceeded`, you can temporarily add this to
`.env.local`:

```bash
LOCAL_DISABLE_RATE_LIMITS="true"
```

This bypass is local-only and is ignored in production.

## Scripts

- `npm run dev` - dev server
- `npm run db:migrate:turso` - apply pending SQL migrations to Turso
- `npm run build` - production build; runs the Turso migration wrapper first
- `npm run start` - production server
- `npm run smoke:production` - non-mutating production smoke against `https://antiselek.com`
- `npm run smoke:production:preflight` - read-only smoke env/data/rate-limit readiness check
- `npm run lint` - ESLint
- `npm run test` - Vitest using thread pool mode
- `npm run test:e2e` - Playwright end-to-end tests

## Verification Commands

```bash
npm run build
npx vitest run --pool=threads
```

Notes:

- `npm run dev` can run fully offline when `USE_TURSO` is unset/`false` and the app is using local SQLite
- `npm run build` always invokes the Turso migration wrapper first, but that wrapper only applies migrations on Vercel unless you force it with `npm run db:migrate:turso`
- `npm run smoke:production` defaults to public, non-mutating checks and runs the same preflight used by `npm run smoke:production:preflight` before opening Playwright. Set `PRODUCTION_SMOKE_EMAIL`, `PRODUCTION_SMOKE_PASSWORD`, `PRODUCTION_SMOKE_CLUB_ID`, and `PRODUCTION_SMOKE_SESSION_CODE` to include signed-in production paths. `PRODUCTION_SMOKE_COMMUNITY_ID` still works as a compatibility fallback. When `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` are available, preflight verifies the smoke user, password, club membership, session link, and relevant rate-limit buckets without printing secrets. Signed-in club smoke also verifies canonical/legacy API alias contracts and legacy `/community` and `/api/communities` deprecation headers, including `Sunset` when `LEGACY_COMMUNITY_CONTRACT_SUNSET_DATE` is configured. Signed-in smoke checks mobile first, then desktop. Set `PRODUCTION_SMOKE_MUTATE=1` only for a disposable production session where score submission and approval are safe.
- New integrations should use `/club`, `/api/clubs`, and `club*` JSON fields. Legacy `/community`, `/api/communities`, and `community*` aliases are deprecated but still supported during the current compatibility window; legacy route responses include HTTP deprecation headers, and legacy route/input usage is emitted in structured `[telemetry]` logs. To summarize collected logs, pipe them into `node scripts/legacy-community-telemetry-report.mjs` or pass a log file path. Set `LEGACY_COMMUNITY_CONTRACT_SUNSET_DATE=YYYY-MM-DD` only after telemetry shows acceptable legacy usage; this emits the standard `Sunset` header on legacy contracts.

Legacy removal checklist for the future sunset phase:

1. Remove legacy `/community/**` and `/api/communities/**` route wrappers after the announced removal window passes.
2. Remove `community*` request/response aliases and their conflict-handling compatibility tests.
3. Remove deprecation headers, legacy contract telemetry, and sunset helpers once no legacy contracts remain.
4. Keep Prisma physical `@map`/`@@map` cleanup as a separate database migration phase.

## Core Workflow

1. Sign up or sign in.
2. Create a club or join an existing one.
3. Open a club dashboard to:
   - review the leaderboard
   - host a tournament
   - join an active tournament
   - reopen a past tournament by clicking its card
4. Club admins can:
   - add or remove member profiles
   - edit placeholder names and member ratings
   - approve or reject claim requests
   - create, start, and end tournaments
   - generate, reshuffle, or manually assign matches
   - add players or guests into active sessions
   - queue the next match while all courts are occupied
   - rollback the latest completed tournament
   - reset or delete the club
5. Global admins can:
   - perform emergency password resets for claimed members when email recovery is unavailable

## Session Formats and Rules

### Match score validity

- Scores must be non-negative whole numbers with one team ahead. The higher score wins, with no minimum target score or win-by-2 requirement.

### Standings

- `Points` and `Ratings` standings use:
  - `+3` points for a win
  - `0` points for a loss
  - point difference as the next tie-breaker
  - player name as the final tie-breaker

### Format behavior

- `Points` format:
  - matchmaking uses current session performance
  - standings use session points and point difference
- `Ratings` format:
  - matchmaking uses persistent player rating
  - standings still use session points and point difference
- `Ladder` format:
  - matchmaking groups players by current session win/loss performance
  - standings use ladder score (`wins - losses`) and point difference
  - late joiners only accumulate ladder results from matches completed after they enter
- `Race` format:
  - matchmaking groups players by current session race performance
  - standings use race score (`wins * 3`) and point difference
  - late joiners only accumulate race results from matches completed after they enter

### Rating updates

- Current club sessions update ratings when a rated result is finalized. Test and unrated games do not affect ratings or confidence. Session points remain separate.
- A guest starts at 1000 unless an admin enters a starting rating. Matchmaking, scoring and promotion use that seed plus the guest’s earned changes. No guest or matchmaking-mode discount applies.
- The two team averages determine Elo win probability. Individual adjustments use each player’s rated club history. The first five matches are provisional. Base K is 48 for matches 1–5, 40 for 6–15, 28 for 16–40 and 20 thereafter. Limited partner/opponent variety and inactivity increase sensitivity, up to 48. Inactivity leaves the rating itself intact.
- A win never loses rating and a loss never gains it. A narrow favourite win can move neither side. Margin uses each game's signed rally share, averaged once per series. The bonus is capped at 35%. Games ending below 11 have reduced weight. New game scores allow flexible targets and extended deuce with a maximum 30-point lead.
- Profile confidence estimates how established the rating is from match volume, variety and recency. It is not a forecast of winning. Partners can move by different amounts, so individual changes need not sum to zero.
- A completed rated, non-test result under the selected-profile policy uses four MatchEloAdjustment rows and two null team changes. Each row records the player's club, before rating, change and after rating. Member balances live on ClubMember.elo. Guest rows contribute to their earned rating without changing the seed.
- No backfill or schema migration is required. Older team results retain numeric team changes and replay using the original rules during a correction. Legacy sessions with the older identity policy still use team ratings. Preserve the individual records during export or recovery.

Note: user-facing copy says `rating` or `Ratings`, but some internal code and database fields still use `elo`.

## Matchmaking Summary

Shared constraints:

- Busy players are excluded
- Paused players are excluded
- Late joiners and resumed players re-enter at the current fair baseline without catch-up
- Mixed session matchmaking uses Upper and Lower Side assignments, with per-player overrides

`Ratings` matchmaking priority:

1. Eligible players and one-time priority for mid-session arrivals or resumes
2. Lower effective match counts for fair court rotation
3. Team-balance eligibility: keep team-average rating gaps at or below 50 when possible, otherwise use the smallest available gap
4. Fewer repeated shared-court contacts, partners, opponents, and exact rematches among eligible options
5. Smaller team gap, rest turns, then controlled randomness

`Points` uses the same fair rotation and variety signals, with a 1.5-point balance window above the best gap and an additional back-to-back play preference.

- `Ladder` and `Race` matchmaking:
  - group players by current competitive standing before selecting pairings
  - still respect availability, pause state, and mixed-session constraints
  - use point difference as a tie-breaker in standings
  - do not rely on session standing points

- Rest turns count completed matches missed while a player was available; elapsed waiting minutes are not directly compared in ordinary Ratings matchmaking.

## Live Session Notes

- Submitted scores may complete immediately or move to opponent approval, depending on who submitted and whether the opposing side has claimed accounts
- When all courts are occupied, admins can queue the next match; it can be assigned when a court frees up and may auto-assign after a result is finalized

## Data Model

- `User`: base account identity
- `Community`: scoped badminton club
- `ClubMember`: club role plus club-specific rating
- `Session`: tournament instance inside a club
- `SessionPlayer`: per-session standings points and matchmaking state
- `Court`: court slot and current match pointer
- `Match`: teams, scores, approval state, and rating deltas
- `QueuedMatch`: reserved next-up pairing while all courts are occupied
- `ClaimRequest`: request to merge a claimed account with a placeholder club profile
- `PasswordResetToken`: single-use claimed-account password reset token

## Deployment Notes

- Set `AUTH_SECRET`, `ADMIN_EMAILS`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, and `APP_BASE_URL` in production
- Create a public Vercel Blob store for the project so Vercel provisions `BLOB_READ_WRITE_TOKEN`
- The app uses Turso in production when the Turso environment variables are present, unless `USE_TURSO=false` is explicitly set
- Prisma migrations still target the local SQLite datasource from `DATABASE_URL`
- For Turso schema updates, SQL migrations are applied to Turso separately
- `npm run build` auto-applies pending Turso SQL migrations only on Vercel builds
- You can also apply them manually with `npm run db:migrate:turso`

## Safety Notes

- Club reset is destructive: it deletes that club's tournaments and related session data, and resets member ratings
- Tournament rollback is intended for the latest completed tournament only
- Admin actions are permission-checked against club role or platform admin status

## Application interface

See [Current interface](docs/current-interface.md) for production routes, screen ownership, profile contexts, and compatibility bookmarks.
