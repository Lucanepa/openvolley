# eScoresheet WebSocket Backend

Optional relay server for real-time communication between Scoreboard, Referee, and Bench devices. The app works fully offline without this server -- it only adds live multi-device sync.

## Features

- **Match Rooms**: Isolated WebSocket channels per match
- **Real-time Sync**: Instant updates between Scoreboard, Referee, and Bench
- **PIN Authentication**: Secure match access via 6-digit PINs
- **Email Notifications**: Send match info and the game PIN to the scorer's own address over SMTP (the account-email mailbox), or the Resend API without it
- **Official Match Feeds**: iCal integration with Swiss VolleyManager
- **Dual Mode**: Local network (no internet) or cloud relay

## Architecture

```text
Scoreboard (Tablet 1)
    ↓ WebSocket
Backend Server (this service)
    ↓ Broadcast
Referee (Tablet 2) + Bench (Tablet 3) + Livescore (Display)
```

## Quick Start

### Local Development

```bash
cd escoresheet/backend
npm install
npm start
```

Server runs on `http://localhost:8080`.

### Two runtime modes

| Mode | Start | What it serves |
| --- | --- | --- |
| **LAN / desktop relay** (no `DATABASE_URL`, or `--local`) | `node server.js --local` | WebSocket relay, static frontend, email, iCal. `/api/db`, `/api/auth/*`, `/api/storage/*`, `/api/match/restore*` and `/api/match/validate-connection-pin` answer 503. Unchanged from before the migration. |
| **Self-hosted cloud** (`DATABASE_URL` set) | `node server.js` | Everything above plus the data layer on its own Postgres (`lib/pgQuery.js`, `lib/matchRestore.js`, `lib/auth.js`) and filesystem storage (`lib/storage.js`), and realtime (`?purpose=live` sockets, `lib/realtimeHub.js`). No Supabase client or key anywhere. |

The data-layer modules (and `pg`) are loaded with a dynamic `import()` at
startup in cloud mode only; loading does not connect. A database that is down
makes `/health` answer 503 and data requests 503 until it is back; a
configuration error (bad `TRUST_PROXY`, `STORAGE_OWNER_SCOPE` or `STORAGE_*_MB`)
stops the process.

HTTP and WebSocket share **one port** (`PORT`): `server.on('upgrade')` routes
`?purpose=live` upgrades to the realtime hub and every other upgrade to the
role-socket relay. There is no separate WS port, so one tunnel/router entry
covers both.

### Verify a deployment

```bash
curl -fsS https://backend.openvolley.app/health/live   # process up (no DB)
curl -fsS https://backend.openvolley.app/health        # verdict: status, db, backup (full body from the status network)
```

Use `/health/live` for the Docker healthcheck (Traefik drops an unhealthy
container from routing, and the WebSocket relay with it) and `/health` only for
the monitor (Uptime Kuma).

Cloud-mode `/health` (HTTP 200 only when `db`, `catalog`, `sentinel`, `floor`
and `backup` are ok, else 503; cached 2 s). The full body below goes only to
direct callers from loopback or a private network (Kuma on the status network,
`docker exec ... curl`). A request that came through cloudflared or Traefik
(it carries `cf-connecting-ip` / `X-Forwarded-For`) gets the verdict only:
`{"status","mode","db","backup"}`.

```json
{
  "status": "ok",
  "mode": "cloud",
  "uptime": 123.45,
  "db": "ok",
  "catalog": { "ok": true, "tables": 9, "loadedAt": "2026-10-05T12:00:00.000Z" },
  "sentinel": "ok",
  "storageWritable": true,
  "diskFreeMB": 14211,
  "floor": "ok",
  "lastBackupAt": "2026-10-05T11:05:00.000Z",
  "lastBackupAgeMin": 55,
  "backup": "ok",
  "connections": { "role": 4, "live": 61 },
  "activeRooms": 3,
  "realtime": { "sockets": 61, "ips": 2, "channels": 70, "...": "hub counters" }
}
```

`db` is `ok|down`, `sentinel` is `ok|missing`, `floor` is `ok|low|unknown`.
`lastBackupAt`/`lastBackupAgeMin` are `null` when `$STATUS_DIR/last_backup`
is missing or unreadable. `backup` is `ok` (younger than `BACKUP_MAX_AGE_HOURS`,
36 h), `stale`, `unknown` (no readable `last_backup`) or `unchecked`
(`BACKUP_MAX_AGE_HOURS=0`); `stale` and `unknown` make `/health` 503. While the
backup is `stale` or `unknown` the daily storage sweep also **keeps every file
under `backup/`** (it logs `backup/ sweep PAUSED`), so the 30-day
rotation never deletes the only copies while the nightly snapshot is failing.
LAN `/health` keeps the old shape (`status: healthy`, `mode: local`, always 200).

Test WebSocket (browser console):

```javascript
const ws = new WebSocket('wss://backend.openvolley.app')
ws.onopen = () => console.log('Connected!')
ws.onmessage = (e) => console.log('Message:', e.data)
```

### Configure Frontend

Set `VITE_BACKEND_URL` so the frontend knows where to find the backend:

**For local dev**: Create `.env` in `escoresheet/frontend/`:

```env
VITE_BACKEND_URL=http://localhost:8080
```

**For CI/CD**: Add `VITE_BACKEND_URL` as a GitHub repository secret, then rebuild.

## Deployment Options

| Option | Use Case | Internet | Latency | Cost |
| --- | --- | --- | --- | --- |
| **Local network** | Gymnasium WiFi, tablet hotspot | Not needed | Very low | Free |
| **Render (cloud)** | Remote referee, multiple locations | Required | ~50-200ms | Free tier |
| **Hybrid** | Primary local, cloud fallback | Optional | Low | Free |

### Local Network Setup

1. Run backend on a laptop connected to the same WiFi as the tablets
2. Find the laptop's local IP (e.g., `192.168.1.100`)
3. Set `VITE_BACKEND_URL=http://192.168.1.100:8080` in the frontend

### Hybrid Setup

Deploy to Render for cloud backup, also run locally when available. The frontend tries local first and falls back to cloud automatically.

## Environment Variables

| Variable | Description | Default |
| --- | --- | --- |
| `PORT` | HTTP **and** WebSocket port (upgrades on the same port) | `8080` |
| `DATABASE_URL` | Postgres connection string. Set: self-hosted cloud mode. Unset (or `--local` on the command line): LAN relay mode, no database. | - |
| `STORAGE_ROOT` | Object storage root (`{root}/{bucket}/{path}`), must contain the `.ovdata` sentinel or every write gets 503. `STORAGE_DIR` is accepted as the older name. | `/data/storage` |
| `STATUS_DIR` | Read-only directory with `last_backup` (a UTC timestamp, e.g. `date -u +%FT%TZ`) reported by `/health`. | `/var/lib/openvolley-status` |
| `PUBLIC_ORIGINS` | Extra trusted browser origins, comma separated (CORS with credentials, writes, WebSocket upgrades, CSP connect-src), on top of the exact list in `lib/cors.js` (see "Origin rule"). A dev or preview site under `openvolley.app` must be listed here. | - |
| `OV_ALLOW_DEV_ORIGINS` | `1` on the test backend only: a cloud backend (IS_CLOUD / DATABASE_URL) drops every `dev-*.openvolley.app` and `*.pages.dev` entry of `PUBLIC_ORIGINS` at the start and logs it (SEC-60); with `1` it keeps them. | - |
| `TRUST_PROXY` | `cloudflare`: the client IP is `cf-connecting-ip` (only valid when the origin is reachable through Cloudflare only). Unset: the socket peer address. Any other value stops the server. **Required behind cloudflared/Traefik**: without it every per-IP limit (socket caps, PIN and restore buckets, `/api/db`, auth) keys on the proxy's address, i.e. one bucket for all clients (the server warns at startup). | - |
| `TRUST_PROXY_FROM` | Comma list of CIDRs (e.g. the tunnel/Traefik network `172.30.0.0/24`). With it, `cf-connecting-ip` is honored only when the socket peer is inside one of them, so a caller that reaches the origin port directly cannot forge its address. Needs `TRUST_PROXY=cloudflare`; a bad entry stops the server. Without it the origin port must be reachable through the proxy only (no published host port, own Docker network). | - |
| `BACKUP_MAX_AGE_HOURS` | Max age of `$STATUS_DIR/last_backup` before `/health` says `backup: stale` (503) and the `backup/` sweep pauses. `0` disables both (dev only). | `36` |
| `IS_CLOUD` | Strict cloud CORS/HSTS/CSP without a database (relay-only cloud). Implied by `DATABASE_URL`. | - |
| `PG_POOL_MAX` | Max Postgres connections of the one shared pool (pgQuery + auth). | `5` |
| `CONTACT_EMAIL` | The support mailbox (FreeScout reads it): the only recipient of `/api/contact`; also named in the "password reset unavailable" message | `support@openvolley.app` |
| `SES_REGION`, `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY` | Amazon SES over its HTTPS API for the account mails (`lib/mailer.js` `sesFromEnv`); all three, or none. For a Region without an SMTP endpoint (eu-central-2). `SMTP_*` then stays the support form's account | none: the mails go over `SMTP_*` |
| `OV_PIN_SECRET` | Secret (at least 32 characters) for the PINs at rest: `game_pin` and every `connection_pins` value are stored as an HMAC with it (`lib/pinHash.js`). Unset: stored in plaintext as before (the server warns at startup). **Never change or lose it** while matches stored with it are in use (see "Security model"). | - |
| `OV_SIGNUP_LICENCE` | `optional`: sign-up takes an account without a licence number (the e2e test servers). Anything else, or unset: sign-up needs the licence number, 4 to 7 digits (owner 23.11.2026; 422 `licence_required` without one). | required |
| `ADMIN_PASSKEY_REQUIRED` | `on`: admin rights need a passkey proof on the session (db/072; the admin roles grant nothing to a session without one). Off by default; deploy off, switch on once every admin has a passkey, see `docs/scorer-accounts-deploy.md` section 8 | `off` |
| `OV_PIN_ONLY_LOOKUP` | `on` \| `beach` \| `off`: which sports still get the referee and bench PIN checks that name no match ("lookups without a match" under the rate limits below); a refused one answers 409 `match-required`. Anything else stops the start. | `on` |
| `OV_SIGN_IN_CEILING_SLOTS` | `account` \| `lane`: past an address's ceiling of failed sign-ins, one try per interval for all its unknown sources, or one per client lane ("Account-wide ceiling" below). | `account` |
| `OV_MATCH_TOKEN_SECRET` | Secret (at least 32 characters; a shorter one stops the start) for the match access tokens the PIN checks answer with (`lib/matchAccess.js`). Unset: derived from `OV_PIN_SECRET`; both unset: a random one per process (tokens end with a restart; the apps re-check their stored PIN on reload). | derived / random |
| `STORAGE_BACKUP_MIN_FREE_MB`, `STORAGE_SCORESHEETS_MIN_FREE_MB`, `STORAGE_MAX_FILE_MB`, `STORAGE_BACKUP_ACCOUNT_MAX_MB`, `STORAGE_SCORESHEETS_ACCOUNT_MAX_MB`, `STORAGE_OWNER_SCOPE`, `STORAGE_OWNER_SCOPE_BUCKETS` | See "Self-hosted storage" below | |
| `OV_GLOBAL_CLOUD_MAX_MB`, `OV_GLOBAL_CLOUD_MAX_ROWS` | The Global cloud copies' ceiling (`public.global_matches`, db/046 and db/053, `lib/globalMatches.js`): past it a new copy answers 507 `OV_GLOBAL_FULL` unless a network over a tenth of the table gives room (a copy that exists may still grow 25% above, each network by 32 MiB a day). Keep it far below the database volume, which holds the official records too. A bad value stops the server. | `2048` / `50000` |
| `OV_GLOBAL_CLOUD_WRITE_MB_DAY`, `OV_GLOBAL_CLOUD_WAL_MAX_MB` | What all Global cloud saves may write a day (an hour a quarter of it, a minute 1/64; counted as Postgres stores it, since every byte becomes WAL the archive keeps on the database volume until the hourly backup), and the WAL waiting for the next backup run (since `STATUS_DIR/last_backup`) beyond which cloud saves are refused (503 `OV_BUSY`), as they are while `pg_stat_archiver` shows the archiving failing. A bad value stops the server. | `1024` / `1024` |
| `OV_RELAY_MAX_MB` | Memory the relay's stored match bundles and live states may take in all (half of it per address); syncs beyond it are refused with `relay-full`. A bad value stops the server. | 35% of V8's heap limit (about 106 MB with compose's `--max-old-space-size=256 --max-semi-space-size=16`) |
| `RENDER` | Auto-set by Render (legacy) | - |
| `RESEND_API_KEY` | Resend API key: the match-info and game PIN mails (`/api/match/send-info`, `/send-pin`) of a backend **without** the SMTP settings below; with them, those go over SMTP and the key is not used | - |
| `RESEND_FROM` | Sender address for Resend | `eScoresheet <escoresheet@openvolley.app>` |
| `SMTP_HOST` | SMTP server of the account emails ("Account emails"), e.g. `smtp.migadu.com`. With `SMTP_PASS`: reset and confirmation links are mailed, and so are the match-info and game PIN mails; without either: none, reset answers 503 and sign-up confirms at once | - |
| `SMTP_PORT` | `465` implicit TLS, any other port STARTTLS (required; `587`). Certificates are always verified | `465` |
| `SMTP_USER` | SMTP username (the mailbox, e.g. `noreply@openvolley.app`) | - |
| `SMTP_PASS` | SMTP password (secret; never logged) | - |
| `MAIL_FROM` | Sender of the account emails | `OpenVolley <SMTP_USER>` |
| `MANAGER_URL` | Base of the links in the account emails (`#reset?token=`, `#confirm?token=`); https only | `https://manager.openvolley.app` |
| `MAIL_FROM_BEACH` | Sender of the OpenBeach account emails (requests with `app: 'beach'`); the same mailbox. Set but without an address: the mails are off | `OpenBeach <address of MAIL_FROM>` |
| `MANAGER_URL_BEACH` | Base of the links in the OpenBeach account emails; https only (set but unusable: the mails are off) | `https://manager-beach.openvolley.app` |

`SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` are no longer read, nor are the
`POCKETBASE_*` variables (the PocketBase relay snapshot backup was removed).

Rate limits in cloud mode (per minute unless noted; sized for a venue NAT).
"Per IP" is per address bucket on the cloud: IPv4 as is, **IPv6 by /64** (one
subscriber holds a whole /64; a venue relay counts per address, as its socket
cap does). Each category has its own counters, at most 10,000 keys each (a
flood of new addresses evicts the oldest windows). `/api/scoresheet/test-mail`
10 per user.
`/api/db` 1200 per IP before the body is read, then reads 600 per IP, writes
600 per user (and 1200 per IP before the token lookup); `/api/storage/*` 600 per
IP plus the per-user write quota of `lib/storage.js`; `validate-connection-pin`
60 per IP and 20 per IP + PIN type, plus at most **20 failed guesses per IP in
10 minutes** (a success is refunded; 429 with `Retry-After: 600`);
`/api/match/restore` 30 per user, at most 2 bodies parsed at once per process
(4 queued, then 503 `OV_BUSY`); `/api/match/restore-by-pin` 60 per IP plus the
attempt limiter (20 failed per caller / 5 per caller and game in 10 min); auth
buckets live in `lib/auth.js`; `/api/match/claim` shares the restore-by-pin
buckets; `/api/match/upload-roster` shares the validate-connection-pin per-IP
and failed-guess buckets; a wrong `X-OV-Match-Pin` on `GET /api/match/:id`
counts as a failed guess too, and a wrong `subscribe-match` PIN 5 per socket /
20 per IP and minute. `/api/db` reads without a checked session (no token,
or a read that needs none) and those of an account without any role (anyone
may sign up for one): `count` counts at most 1000 rows, the select ends after
3 s, at most `PG_POOL_MAX` - 2 run at once (40 queued, each at most 5 s, then
503 `OV_DB_BUSY`; a read whose caller left while queued is not run), so two
pool connections stay for sign-in and the scorers' writes, and `events` /
`sets` without an `eq` / `in` filter on `id`, `external_id` or `match_id`
return at most 100 rows. Role sockets: 200 per IP in cloud mode (50 on
the LAN), 2000 in total; `?purpose=live` sockets: 500 per IP, 3000 in total.
Role-socket frames (`lib/relayLimits.js` `createFrameBudget`, before a frame
is parsed): 120 a minute per socket; a socket that owns no room (no proved
scoreboard claim) may send 4 frames over 64 KB a minute (its claim), together
at most 32 MB per IP; on the cloud, a socket whose rooms no database row
proved (anyone may sync a made-up room id; a signed-out scorer's room is one
too) sends at most 32 MB of frames over 64 KB a minute, and all such sockets
of an IP together, claims included, 64 MB; a socket that owns a room whose
game PIN the database proved, or any room of a venue relay, has no limit of
its own for large frames; any socket at most 128 MB a minute. A refused
frame answers `too-large`; the third in a minute closes the socket (1009).
What the relay keeps of a socket's syncs (`lib/relayLimits.js`, both modes):
the PINs it compares must be text (at most 64 characters) or numbers (else
`bad-request`; `matchPin`, which it never compares, only has to be text or a
number); the PIN fields it only keeps and carries over into later syncs that
leave them out (`connection_pins`, `connectionPins`, `matchPin`) at most 16 KB
each as counted below (else `too-large`; an app's are a few hundred bytes);
the status, the scheduled time and the team names (which the match
list, landing page and PIN check turn into a string or a date) must be text, a
number or missing (else `bad-request`, so one crafted room cannot make those
answer 500 or refuse correct PINs for everyone); at most 20000 events, 20 sets
and 200 players per list, 8 MB per room (counted as an upper bound on the heap
V8 can keep for it: every number boxed, every object and array at its largest
layout, the hidden classes V8 may build and rebuild for each key order, and the
stored PINs a sync that continues the room carries over, so no layout can hide a
bundle's real size; a take-over or reclaim carries nothing over, nor the room's
live state, so what the room's last holder stored never counts against it;
`tests/relayLimits.test.js` measures it along the relay's
own path) and 300,000 JSON values per frame (else `too-large`); a live state at most
256 KB as JSON (`too-large`); all rooms together `OV_RELAY_MAX_MB`, one address
half of it (`relay-full`). When the relay fills, a room it does not hold yet is
refused first (at 80% of the total / of an address's share), so the matches in
play keep the headroom they grow into; on the cloud the rooms the database does
not know as official matches (anything an anonymous socket syncs) hold at most
60% of the total together, so a flood cannot take the memory an official match
needs. A long five-set match with all its signatures counts 0.7-1.8 MB.
Rooms: at most 500 in all and 64 per address (its /64 on the cloud); on the
cloud the rooms the database does not know as official matches at most 64 per
/56 and 300 together (`room-limit`). At a cap the room no connected socket owns
whose scorer left first is ended for the new one: its watchers wait for its
next sync, and its claim (game PIN, scoring device) is held for the rest of its
take-over grace.
`/api/admin/*` and `/api/saved-teams*` 300 per user; `/api/match/official-check`
120 per user; `/api/account/requests` 30 per user
and minute (429, `Retry-After: 60`), and at most **10 failed attempts per
account and 50 per IP (/64) in 10 minutes** (only a refused code counts: a
success, a refused call and a server error are refunded; 429
`OV_TOO_MANY_ATTEMPTS` with `Retry-After: 600`; PERM-14).
Across address buckets (`lib/matchRestore.js` `createPinFailureBudget`;
owner decision 1 of the 2026-11 audit, SEC-05 / SEC-06: lock the guessers
only), wrong PINs are counted per match and PIN type (game, referee, a bench,
an upload PIN; every PIN check above counts, claim included; a relay check of
all the match's PINs counts against each type it compared), per **game
number** of restore-by-pin, and per lookup that names no match (sport and PIN
type), each twice:
- **per address range of the caller** (`pinRangesOf`): an IPv4 address and
  an IPv6 /64 may make **20 wrong PINs in 10 minutes**, an IPv6 /56 30, an
  IPv4 /24 and an IPv6 /48 40 (`OV_PIN_RANGE_FAILURES` sets the first, the
  others follow). A range past its share is refused that check for 10
  minutes, the right PIN too (no oracle for the guesser), with one
  `[PIN] match …`, `[PIN] game number …` or `[PIN] … lookups without a
  match` line per lock that names the range by its width and a pseudonym
  (`IPv4 /24 #kqtbwmzd`, `pinRangeLabel`: an HMAC with a key made at random
  per process and never stored; the same range has the same name until a
  restart), never by its address (privacy policy section 14). Every other
  range goes on, and the right PIN from there passes.
- **from all callers together**: **30 wrong PINs per match** (any of its PIN
  types) or game number (`OV_PIN_MATCH_FAILURES`) and **100 per lookup
  without a match** (`OV_PIN_SEARCH_FAILURES`) in 10 minutes raise one ops
  alert per window: a `[PIN] … from all callers …` line and an error-tracker
  event (`view` `pin budget match|game|search`, the digest and its push):
  the match key, PIN types, counts and the callers' widest ranges (up to 8,
  by their pseudonyms), never a PIN or an address. Nobody is refused for it: a hard refusal for every caller let 30
  anonymous guesses from two addresses lock out a match's referee, benches
  and scorer, and 100 every OpenBeach referee.
- **lookups without a match** (`OV_PIN_ONLY_LOOKUP`, `lib/matchAccess.js`
  `pinOnlyLookupFromEnv`): a referee or bench check that names no match
  (validate-connection-pin without `matchExternalId`, the relay's
  validate-pin without `matchId` or `gameNumber`) tests one guess against
  every open match of its sport, and with the per-range rule above a guesser
  gets one share per address range it holds (2611 review,
  SEC06-RESIDUAL-PIN-ONLY). `on` (empty, the default) serves them for both
  sports, as OpenVolley 3.x and the current OpenBeach release need; `beach`
  only for OpenBeach; `off` for none. A refused one answers **409
  `match-required`** before any PIN is compared or counted (the apps ask for
  the game in the list, as for a PIN two matches share), with a
  `[PIN] lookup without a match … refused` line. When to switch: the
  post-release checklist in `deploy/README.md`.
A scoreboard's claim on the relay counts for the database match whose game
PIN it compares (the rows its room key and synced match name), whatever room
key it names; a relay room re-pointed at a database match it never proved
makes one counted comparison before its live state is published there. Not
refused by a range lock, and not counted across buckets: the room's own
scoring device re-proving it on the relay (the device the database names as
the match's scorer, or the device of the room's last sync for a match the
database does not hold, the venue relay included) and subscribing to it;
match tokens already issued (subscribe-match `{ token }`, `X-OV-Match-Token`:
no PIN is compared); a relay room already bound to its match; and on claim
a signed-in admin, the creator or an editor of the match, or on
restore-by-pin the device the database names as the scorer of an open match
(`device`; `trustedIds`), each for that match only: from a range refused a
game number, restore-by-pin compares the PIN only with the matches of the
number the caller is trusted for (all of them for an admin) and answers
anything else 429, as for the rest of the range (owning one match of a game
number, a test match of one's own included, trusts nobody for the others;
2026-11 review, PL-R1). A scoreboard that
names no device (older apps) is refused with its range. A new PIN written by
the scorer (`/api/db`, `/api/match/restore`, the relay sync) starts that
PIN's counts again. restore-by-pin compares one PIN with every match of the
game number, so its wrong PINs count once for the game number, never against
each match's game PIN; a match whose game PIN is locked for the caller's
range is never proved by it (answered as a wrong PIN). A lookup that names
no match (`validate-connection-pin` without `matchExternalId`, the relay's
`validate-pin` without `matchId`) never proves a match locked for the
caller's range (404, as a wrong PIN) and is logged as `[PIN] lookup without
a match: <sport>:<type> on <path>: found|wrong` (60 lines per PIN type in 10
minutes, then one line that the rest is not logged; never a PIN or an
address). OpenBeach referee tablets (up to 3.0.2 at least) look up their PIN
without naming the match; the lookup stays until the OpenBeach build that
names its match is out. The OpenVolley apps name their match (the link, the
game picked, or the one cloud match of the game number picked). In memory,
per process (a restart forgets them), at most 50,000 range counts and 20,000
all-caller counts per family (about 80 MB with every table full). A full
table never stops counting: a new key takes the place of what counts least,
a narrow range (an IPv4 address, an IPv6 /64 or /56) first, then the lowest
count of a widest range (whose count the new key carries on, so no
guesser's count drops), a lock last; one `[PIN] the … counts are full` alert
per window. A full table used to count no new key, so a fresh range was
neither counted nor refused (2026-11 review, PL-R2). Only a flood of about
the table's size times 40 wrong PINs in 10 minutes makes a fresh range
start near its share (refused after its first wrong PINs).
Writes (`/api/db` insert/update/upsert/delete and `/api/match/restore`) need
the request header `X-OV-Proto: 2` (426 `OV_CLIENT_TOO_OLD` otherwise); CORS
allows that header.

### Origin rule

One rule for every OpenVolley server and relay (`lib/cors.js`; tests:
`tests/cors.test.js`, no database needed). The backend applies it; the LAN
relays (`frontend/server.js`, `frontend/electron/lanRelayCore.cjs`, the desktop
app's `src-tauri/src/relay.rs`) are to apply the same rule (the LAN relay and
Tauri relay work of the rollout fixes) and do not yet. A browser origin is
trusted when it is

1. in the exact list of `ALLOWED_ORIGINS`: the sites (`openvolley.app`,
   `www.openvolley.app`, `app`, `referee`, `bench`, `livescore`, `roster`,
   `scoresheet`, `manager`, `manager-beach`, OpenBeach's `beach`,
   `beach-referee`, `beach-livescore`, `beach-scoresheet`, `beach-roster` and
   their `<function>-beach` names, all `https://…openvolley.app`), the native
   shells (Capacitor `https://localhost`, `capacitor://localhost`; Tauri
   `tauri://localhost`, `http(s)://tauri.localhost`; the desktop windows on
   `http://localhost:5173` / `5174`) and local development; or in
   `PUBLIC_ORIGINS`. **No wildcard**: any other host under `openvolley.app`
   (the support desk, the download host, a dev build, a forgotten DNS record)
   is a stranger. Cloudflare Pages previews and dev sites are trusted only
   when listed in `PUBLIC_ORIGINS`;
2. the server's own pages: the origin's host is the request's `Host`, by a
   name no outside party can point at the server: an address, `localhost`, a
   `.local` or single-label name (`scoretable`), or one of the server's
   public names (`backend.openvolley.app` and the hosts of `PUBLIC_ORIGINS`).
   The sign page, a venue server reached by its address or its `.local` or
   bare name. A DNS-rebinding page (an outside name such as
   `rebind.example` re-pointed at a venue server's address, which the browser
   sends as the `Host`) is not the server's own page;
3. on a venue server (not cloud) only: an `http(s)` page of the hall's
   network, the host **parsed as an address**: `localhost`, loopback
   (127/8, `::1`), private (10/8, 172.16/12, 192.168/16, fc00::/7) and
   link-local (169.254/16, fe80::/10) addresses, and `.local` names. A name
   such as `10.example.test` or `192.168.example.test` is not an address.

What follows from it: the CORS answer names a trusted origin (with
credentials) or else `https://openvolley.app` (an untrusted origin is never
reflected, on the cloud or on a venue server); an API write (POST, PUT, PATCH,
DELETE under `/api/`) from an untrusted origin is refused with 403
`OV_ORIGIN_REFUSED`, and one whose body is not `application/json` with 415
`OV_UNSUPPORTED_MEDIA_TYPE` (the support form `/api/contact` also takes
`multipart/form-data`; the phone-sign API answers its own 400), both before
any rate bucket is charged, so a web page cannot spend a hall's PIN, sign-in
or `/api/db` budgets from its visitors' browsers; a WebSocket upgrade (role and
`?purpose=live` sockets) from an untrusted origin is refused with 403. A
request without an `Origin` (the native apps' sockets, scripts, the board
bridge) is no browser page and is not refused for it. The counts are in the
internal `/health` body (`transport`). DNS rebinding: rule 2 trusts no
outside name, so a rebinding page's writes and sockets are refused like any
other foreign page's (a browser sends the page's `Origin` with both). Its GET
reads are same-origin for the browser and are answered: what any device on
the hall network reads without a PIN. A venue server reached by a dotted name
of the hall's router (`scorer-pc.fritz.box`) is no own page either: open it
by its address or `.local` name.

**Plain http on the cloud** (`lib/plainHttp.js`, SEC-61): Cloudflare's
`cf-visitor` names the visitor's scheme. A page, a script or any address
opened in a browser (`Sec-Fetch-Mode: navigate`, also under `/api/`) that came
over http gets 301 (GET, HEAD) or 308 to the same address on https. API calls
(`/api/*`), CORS preflights and ws:// upgrades are answered as before: 3.x apps
set to `http://backend.openvolley.app` (a typed bare address became `http://`
before 13.11.2026) would fail a redirected preflight, arrive with
`Origin: null` after a redirected call, and cannot follow a redirected socket.
They are counted (`plainHttp` in the internal `/health`) and logged as
`[HTTP] plain http answered (SEC-61) kind=api|preflight|ws route=... origin=...`,
one line per kind and app origin a minute. The health checks, a request
without `cf-visitor` and a venue server are not touched. The Cloudflare side
(no zone-wide Always Use HTTPS while such apps are in the field): deploy
`RUNBOOK-hetzner.md`, "Edge and mail domain".

## Security model (Phase 7 security release)

What protects what, in cloud mode (`DATABASE_URL`) and on the LAN. Tests:
`tests/security.e2e.test.js` (the matrix below against a real Postgres and a
LAN relay), `tests/pgQuery.ownership.test.js`, `tests/matchAccess.test.js`,
`tests/hashPins.test.js`, the frontend's `lanRelayProtocol.test.js` (every relay
runtime; the Tauri one with `OV_TAURI_RELAY_BIN`, built and run on every relay
change by `.github/workflows/relay-contract.yml`).

### Who may write a match (cloud)

Writes to `matches`, `sets`, `events` and `match_live_state` (through `/api/db`)
and `/api/match/restore` need one of:

| Caller | How it is recognised |
|---|---|
| **Creator** | `matches.created_by`, set by the server to the session's user on the row's first insert (`db/005_match_ownership.sql`). A client value is dropped; an upsert never changes it; an `update` of it is refused. |
| **Editor** | a `match_editors` row, added only by the server when a signed-in caller proves the match's **game PIN**: `POST /api/match/claim {externalId, pin}`, or `POST /api/match/restore-by-pin` with a session (a new scoring device restoring the match). The scorer app calls `claim` itself when a write comes back `OV_NOT_MATCH_OWNER` (another account signed in on the scoring device), using the game PIN it holds. |
| **Admin** | `profiles.roles` contains `admin` or `super_admin`, read from the database (cached 30 s), never from the request. Writes any match (legacy ones included); a match an admin creates records it as creator. `roles` cannot be written through `/api/db` (denylist) or sign-up (dropped). |

Everyone else gets **403 `OV_NOT_MATCH_OWNER`** and nothing is written (a batch
with one foreign row is refused whole); no session is 401 as before.
`user_matches` ("My Matches") grants nothing: any account can write a link for
any `external_id`, and the scorer writes it before the match row exists, so it
proves nothing about who scored a match.

**Reads follow ownership too.** A signed-in caller reads full `matches` and
`events` rows only of the matches it created or edits (admins: all); rows of
other matches come back like an anonymous read (public columns, no rosters,
dates of birth, signatures, officials, approvals, pending rosters, event
payloads; the rosters of one match with its match token, see below), and a
filter or order on a non-public column only matches the caller's own rows, so
hidden values cannot be probed (`pgQuery` `opts.readOwner`). A referee or coach
whose My Matches lists someone else's match therefore sees that match like the
public scoresheet archive. The referee directory (`referee_database`) is read
only by admins and accounts that can score indoor or beach (`server.js`
`fillsOfficials`; 401 without a session, 403 `OV_REFEREE_DIRECTORY`
otherwise). **No dates of birth (db/048):** the dob columns that stay until
db/049 (`profiles.dob`, `referee_database.dob`, `svrz_games.referee_1_dob` /
`referee_2_dob`; installed apps still select them) are answered as `null` to
every caller (`lib/publicColumns.js` `withoutDobColumns`), a filter or order
on one is refused with 400 `OV_DOB_FILTER` (`dobColumnFilter`), and
`WRITE_DENYLIST` drops a `dob` that a profile or referee write sends.
`profiles.license_number` (db/048, 4 to 7 digits, a CHECK) is the owner's to
write like the rest of the profile.

**Rows that existed before `005` have no owner** (`created_by` NULL): nobody
can tell who scored them, so they are **read-only for everyone except admins**
until a scorer proves the game PIN. That happens without the app's help: a
match insert/upsert through `/api/db` that is refused only for ownership and
carries the stored match's own `game_pin` makes the account an editor and is
retried at once (a counted PIN guess, like `claim`), so scorer apps that are
already open (cached PWA) keep syncing the matches running on deploy day.
Writes that carry no game PIN (sets, events, live state, plain updates) wait
until that first match upsert, or until the app's own `claim` (the sync queue,
and since this release the direct set-end / match-end syncs too, try it once a
minute per match and requeue the match's parked jobs). A deleted account leaves
its matches ownerless the same way (`ON DELETE SET NULL`; see "Deleting an
account").

**Reference tables:** `svrz_games` (the official schedule, written by the
server's vm-sync job) is read-only for every account but admins (403
`OV_READ_ONLY_TABLE`). In `referee_database` an account may add referees and
change `sport_type` of one row by id (Match Setup's referee history); any other
update, an upsert or a delete is for admins. Only an account that can score
(or an admin) writes it, and never a date of birth (db/048).
`beach_competition_matches` is not
on the `/api/db` allowlist (no client uses it).

The **officials' devices** keep working: referee and bench tablets only read
(relay, live sockets, anonymous `/api/db`); the coaches' roster upload no longer
writes `matches` with a session but goes through
`POST /api/match/upload-roster {matchExternalId, team, pin, roster, coachSignature?, captainSignature?}`,
authorised by that team's upload PIN of that match, which writes only
`connections.pending_{home|away}_roster` and the team's coach/captain signatures
where the match has none yet, and only while the match is in `setup` (409 after
the coin toss). A second scorer takes over with the game PIN as above.

### Approved scorers, official games and closed matches (`db/007`)

The rules of `db/007_scorer_accounts.sql` (design: `../docs/scorer-accounts-spec.md`).
Roles live in `profiles.roles` and are read from the database (`lib/access.js`,
cached 30 s per process; a role change through the API takes effect at once),
never from the request: sign-up drops client `roles`, `/api/db` cannot write
them, and only the admin roles endpoint and the approval of sign-up requests (lib/accountRequests.js) and SQL change them.

| Role | Grants |
|---|---|
| (none) | **Pending.** New accounts get no role. They score **test matches** only: a non-test match (or its sets, events, live state) is refused with **403 `OV_SCORER_REQUIRED`**, and so is a scoresheet upload (backups stay allowed). Official matches stay on the device until the account is approved. |
| `scorer` | Writes official (non-test) matches, uploads scoresheets, reads saved teams. Given by an admin (`POST /api/admin/accounts/:id/roles`) or by the approval of a sign-up request (`POST /api/admin/accounts/:id/requests`, `POST /api/club/:id/requests/:userId`). |
| `referee` | Recognised (not pending); no extra rights yet. |
| `competition_manager` | Reads and writes saved teams (`/api/saved-teams*`). |
| team manager (no role, db/023) | Not a role: a `team_managers` row per club team, from an approved team-manager request (`/api/team/:id/requests`) or as a manager of the team's club. Edits that team's saved team and sends the roster of each of its games (`/api/team/:id/*`, `docs/team-managers-spec.md`). Scores nothing. |
| `admin`, `super_admin` | Everything above plus `/api/admin/*`. Only a super admin changes a super admin's roles; `super_admin` itself is SQL only; nobody removes their own `admin` (409 `OV_SELF_DEMOTE`). |

**One cloud match per official game.** Key: (beach or not, `game_n`, season),
season = the Europe/Zurich year of `coalesce(scheduled_at, created_at)` minus
one before July. VolleyManager numbers repeat across seasons, so `game_n`
alone would block next season's game. A partial unique index enforces it for
non-test matches with `game_n > 0` that are not `official_game_exempt`; the
server checks first and answers **409 `OV_GAME_TAKEN`** with
`error.claim = { game_n, season, sport, status, scorer_name, mine, scheduled_at }`
(never PINs, emails, ids or `external_id`). The second scorer joins with game
number + game PIN (`restore-by-pin` with a session makes it an editor), or an
admin adds it as editor or releases the game. Matches without a game number
(friendlies) are not covered. The migration exempts and reports pre-existing
duplicates (the first created match keeps the claim) instead of failing.
An exemption (release game, or a duplicate the migration exempted) holds for
the key it was given for only: a write that changes the match's key (game
number, season, beach or not, test) ends it, so the index applies again.
`created_at` of a match is the server's (`/api/db` drops a client value), and
the server also checks updates that touch the key. For an indoor game
VolleyManager knows (`svrz_games`), a match that takes a new key in another
season than VolleyManager's kick-off is also checked against that real
season, so shifting the date cannot open a second match. This check is a
friendly server check (the index covers the declared key only), and a match
sent without `game_n` is simply not an official game for the server.

**Closed matches are read-only.** The first write that puts a non-test match
into `approved` or `final` stamps `closed_at` / `closed_by` (the acting account,
`ov.user_id` of the write's transaction) and writes a `match.close` audit
entry. From then on the match, its sets and its events refuse every change,
for admins too (**409 `OV_MATCH_CLOSED`**, SQLSTATE `OVC01`); allowed are a
no-op rewrite (a resent job) and `approved` -> `final`. The stored
`match_live_state` row is locked as well (livescore reads it), and the
relay's `live-state-update` -> `db-change` publishes nothing for a closed
match. Only `POST /api/admin/matches/:id/reopen`
(reason required, audit-logged) lifts it; the old client reopen password and
`/api/verify-reopen-password` are gone. A restore of a backup that is already
`approved`/`final` writes the match as `ended`, then its sets and events, and
sets the closing status last, in one transaction.

**Audit log** (`public.audit_log`, read through `GET /api/admin/audit`):
`account.roles`, `account.request_ask`, `match.claim_game`,
`match.claim_pin`, `match.game_taken` (once per account, game and season a
day), `match.close`, `match.reopen`, `match.editor_add`, `match.release_game`,
and the later ones; the full list is `AUDIT_ACTIONS` in `lib/accounts.js`
(the manager's Audit log has a name for each, checked by
`frontend/src/components/__tests__/AuditPanel.test.jsx`). Each listed entry
also carries `club_name`: today's name of the club in `details.club_id` (an
club the approved request names), `null` once the club is deleted
(`club.delete` keeps the name in its details). The `invite.*` entries of
earlier years stay as history.

**No invite codes** (owner decision 19.12.2026): codes and links are gone, and
so are their tables (db/070 drops `invite_codes` and `invite_redemptions`).
Access comes only from a sign-up request an admin, a regional admin, a club
manager or a team manager approves. The old paths answer **410
`OV_INVITES_REMOVED`** before any session check (`INVITES_REMOVED_RE` in
`lib/manageApi.js`, answered in `server.js`): `/api/account/redeem-invite`,
`/api/account/invite-preview`, `/api/admin/invites*`,
`/api/admin/clubs/:id/manager-invites`, `/api/club/:id/invites*` and
`/api/club/:id/teams/:teamId/invites`. Beach co-manager invitations
(`/api/beach/invites`) are a different thing and stay.

**Saved teams** (competitions, teams, players with licence numbers, officials;
no dates of birth since db/048: a `dob` sent is dropped, none is answered) are served by `/api/saved-teams*` only: never on the
`/api/db` allowlist, never anonymous, never in a public projection. Since
`db/009` they cover indoor and beach (`competitions.sport`; the OpenVolley
console manages both, OpenBeach only reads `?sport=beach`; see
`../docs/beach-saved-teams-spec.md`).

### Match data before and after the PIN step (cloud and LAN)

Before a PIN is proved, every relay (this server in both modes,
`frontend/server.js`, the Electron and Vite relays through
`electron/lanRelayCore.cjs`, the Tauri `relay.rs`) and `GET /api/match/:id`
hand out the **public summary** only (`access: "summary"`: match id, status,
game number, team names/colours, set scores, live state; no rosters, no events,
no match actions). The bundle (`access: "full"`, still without PINs and personal
data) needs one of the match's PINs: the referee PIN while the referee
connection is on, a bench PIN while that bench is on, or the game PIN.

What the bundle holds depends on the PIN (or match token) that opened it
(`lib/publicColumns.js` `relayBundleView`; this server only, the LAN relays do
not apply it yet). The match in the `validate-pin` answer is that bundle's
match row (`relayMatchView`):

- referee PIN and game PIN (the scorer's own devices): both rosters by name and
  the remarks (the referee's live scoresheet prints them), with the dates of a
  date-of-birth correction taken out (`redactRemarkDobs`, on the remark text
  of the events too);
- a bench PIN: its own roster by name, the other team's shirt numbers only (its
  officials by role only), no remarks and no remark text on the events; while
  the other team's first line-up of a set is covered (only that line-up is in
  and no point has been scored, FIVB 7.3), none of that team's events of the
  set and not its game captain on the match row;
- every PIN: team rows as name, short name and colours; never a date of birth,
  nationality or contact data, the officials, a signature, the account
  approvals, the manual-change log or a pending roster.

The scorer sends none of those private fields in the first place
(`frontend/src/utils/serverDataSync.js` `relayMatchPayload`,
`relayTeamPayload`, `relayPeoplePayload`) and its live state carries a covered
line-up as null (`frontend/src/domain/lineupPrivacy.js`). For an older scorer
app the projection here does it: the bundles as above, and its live state
(`live-state-update`, the summary, the live hub's `match_live_state` change)
without a covered line-up (the set at 0:0 and only one team's line-up in) for
every socket but the referee, the game PIN and that team's bench
(`relayLiveStateView`). The `match_live_state` row an older scorer app writes
to the database itself still carries it, until that app is updated.

- Relay: `subscribe-match { matchId, pin }` (or `join_match` with a pin), or
  `{ token }` on this server. The `role` / `device` / `team` fields only label
  the socket; a role grants nothing. A PIN offered before the scorer synced the
  match is checked once it arrives. Wrong PINs: `{code:'pin-invalid'}`; over 5
  per socket and minute, or over the brute-force budget every PIN check of this
  server shares (`validate-connection-pin`, `validate-pin`, `GET /api/match/:id`
  with a PIN, the relay's subscribe PINs and scoreboard game-PIN claims, the
  inline take-over: **20 wrong PINs per 10 minutes per address**, IPv6 by /64;
  right PINs are refunded), nothing is compared
  (`rate-limited`). The LAN relays keep their own per-socket/per-IP limits.
  `match-action` goes only to sockets with access; `live-state-update` to every
  subscriber (it is what Livescore shows anyway), and the summary keeps
  `data.liveState` for the LedBox bridge.
- Scoreboard claims (cloud): a socket syncing a room it does not own yet is
  checked against the database first. When the room key (`external_id`), or
  the row the synced match points at (`externalId` uuid / `seed_key`), is
  stored with a game PIN, the synced game PIN must be that one
  (`not-match-owner` otherwise, a counted guess); a correct one also takes the
  room back from a squatter. The relay's `live-state-update` -> `db-change`
  publishes to a row only when the synced game PIN is that row's, so a socket
  owning some room cannot speak for another match's Livescore or alarm, and
  never for a closed match. Sockets carry no session: the relay is gated by
  the game PIN only, so the approved-scorer rule does not apply to it (it
  stores nothing).
- HTTP: `X-OV-Match-Pin` or `X-OV-Match-Token` on `GET /api/match/:id`.
- Tokens: `validate-pin` and `validate-connection-pin` answer `token`, an HMAC
  capability for that one match (`lib/matchAccess.js`, 6 h; none for the
  upload PINs). It is bound to the role it was issued for and carries a
  fingerprint of that role's PIN: it stops granting as soon as the role's
  connection is switched off or (on the relay, which holds the PINs) its PIN is
  regenerated, not only when it expires. On anonymous `/api/db` reads
  `X-OV-Match-Token` unlocks the **rosters of that match only** while the
  role's connection is on (the referee/bench fallback when the relay has no
  copy); without it anonymous `matches` reads have no roster columns, and
  anonymous `events` reads never carry payloads, lineups or state snapshots.
  The secret is `OV_MATCH_TOKEN_SECRET`, else derived from `OV_PIN_SECRET`, so
  tokens survive a restart without an extra setting.
- The apps remember the PIN and token of a successful PIN check in memory
  (`serverDataSync.rememberMatchAccess`) and send them with every subscribe and
  fetch of that match (the relay keeps the PIN next to a token, so an expired
  token falls back to the PIN). When the API fallback reads the match without
  its rosters (token expired), the app renews the token with the remembered PIN
  once a minute at most. On the LAN nothing needs setting up.

The game list stays anonymous and keeps `external_id`: the roster-upload app
needs it before the PIN step (its PIN check is bound to that match), the live
sockets publish it anyway, and since the relay no longer hands out the bundle
for a known key it is an identifier, not a capability.

### Live state: what every viewer gets (the scoreboard contract)

The scorer's live state (`match_live_state` row, relay `live-state-update`,
the summary's `liveState` and its `data.liveState` copy for the LedBox
bridge) is built in `frontend/src/components/Scoreboard.jsx`
`syncLiveStateToSupabase`. Team A / B are the coin toss's (fixed for the
match); `side_a` says where Team A stands. A viewer without the match's PIN
(Livescore, Point Hub and other scoreboards, TV pages, anonymous `/api/db`,
the public API) gets every column but `LIVE_STATE_PRIVATE_COLUMNS`
(`lib/publicColumns.js`: line-ups, `subs_a` / `subs_b`, sanctions,
`last_event_data`, the alarm). Two public fields stand in for what a
scoreboard needs of those (scorer apps after 3.3.6, `frontend/src/domain/livePublicFields.js`):

| Field | Meaning |
|---|---|
| `subs_count_a`, `subs_count_b` | Regular substitutions of Team A / B in the set `current_set` names, a number. Exceptional substitutions (FIVB 15.7) are not counted, as they are not among the 6 of a set. `0` from the set end's push on (it names the next set), so the count starts again with every set; the match end's push stays on the last set and keeps its count. An undone substitution is gone from the next push. |
| `set_results` | The finished sets, oldest first: `[{ set, home, away, a, b }]`. `set` is the stored set index (a best-of-3 decider is `5`, shown as set 3), `home` / `away` as the match row's `set_results`, `a` / `b` the same points by Team A / B. `[]` before the first set ends. Read from the scorer's sets at every push: a set end adds its set with that push, an undone set end, a reopened set or a corrected score is gone or changed with the next one. |

Both are absent (or `null` in the database row) from a scorer app up to
3.3.6: read a missing `subs_count_*` as "unknown", a missing `set_results` as
"no finished set known" (the livescore then falls back on the match row's
`set_results`). `subs_a` / `subs_b` (who came in for whom, by shirt number)
stay PIN-only. Every relay passes both fields: the cloud relay's PIN-less
summary and room broadcast (`publicLiveState`, a denylist), the realtime
hub's `match_live_state` changes (`LIVE_COLUMNS`) and its summary channels,
anonymous `/api/db` (`ANON_DB_COLUMNS`), and the LAN relays, which forward
the live state as it came. The columns are `db/047_live_state_public_counts.sql`;
before it runs, `/api/db` writes the live state without them (pgQuery drops
unknown columns), so the order of deploy and app release does not matter.

### PINs at rest

- **Database:** with `OV_PIN_SECRET` set, `game_pin` and every
  `connection_pins` value written through `/api/db` or `/api/match/restore` is
  stored as `h1:` + HMAC-SHA256(secret, `kind:pin`) (`lib/pinHash.js`). The PIN
  checks (validate-connection-pin, upload-roster, restore-by-pin, claim) accept
  the hashed and the older plaintext form. Rewrite old rows once with
  `node scripts/hash-pins.mjs --apply` (dry run without `--apply`; idempotent).
  A plain or salted hash would not do: 6 digits are a million values, cracked in
  minutes from a dump; the HMAC secret is not in the database or its backups.
  Losing or changing the secret makes every stored hash unverifiable (referees,
  benches, roster uploads and restores by PIN fail for those matches until the
  scorer writes the PINs again), so keep it in the secret store with the
  database credentials.
- **What stays plaintext, and why:** the relay's in-memory copy of the
  scorer's match (it must compare typed PINs, on the LAN with no database at
  all); the scorer's own IndexedDB (it shows the PINs to hand them out); and
  the database values until `OV_PIN_SECRET` is set and `hash-pins.mjs` ran.
- **Never returned or logged:** PIN columns are redacted from every `/api/db`
  answer, `db-change` and relay message and can never be filtered on; the PIN
  checks answer the match, never a PIN; the server logs no PIN (asserted by the
  e2e suites).

### Approval PINs (removed 27.11.2026)

Approval with an account and a personal PIN (`db/011`) was removed: officials
sign by hand. `/api/approvals*`, `/api/account/approvals`,
`/api/account/approval-pin*` and `/api/admin/approvals` answer 410
`OV_APPROVAL_REMOVED`, with or without a session. `db/061` deleted the stored
PINs; the tables `auth.approval_pins` and `public.match_approvals` stay until a
later migration drops them. `OV_PIN_SECRET` stays required (game PINs, match
tokens). The design is in `../docs/account-approval-spec.md`.

### Backups (`backup/` bucket)

Each account sees only its own backup objects: `STORAGE_OWNER_SCOPE=prefix`
with `STORAGE_OWNER_SCOPE_BUCKETS=backup` (the defaults) stores them under
`backup/{user id}/…` transparently, so list, download and restore work for the
uploader and show nothing to anyone else. Restore by game number + game PIN
(`/api/match/restore-by-pin`) is the PIN-gated path for everyone else: the
restore screen's cloud search (game number + game PIN) runs it next to the
backup list and offers the cloud match itself ("From Database"), so a
replacement tablet signed in with another account still restores the match
(and, signed in, becomes its editor). Restore in place from the scoreboard's
options lists the current account's backups only. Files
stored before this change (`backup/backups/…`, no user folder) are no longer
reachable through the API; the 30-day sweep still removes them. The sweep
covers all of `backup/`: every account's backups, logs and any other file in
its folder older than 30 days. Writes need an account with a role (scorer,
referee, manager or admin, either sport; 403 `OV_STORAGE_FORBIDDEN`
otherwise: a pending account, which scores test matches only, keeps its
backups on the device and in the desktop / Android backup folder, and its
log lines are not uploaded), and one account holds at most
`STORAGE_BACKUP_ACCOUNT_MAX_MB` (507 `OV_STORAGE_ACCOUNT_FULL` above it), so
no account can fill the volume to the free-space floor every account's
backups share.

### Deleting an account

`POST /api/auth/delete-account` (Profile > Delete account) removes the
account's personal data on the server and keeps the match records, which
belong to the clubs and the federation, not to the scorer's account. It needs
the password or a passkey besides the session (`reauth`), refuses the last
super admin (409 `OV_LAST_SUPER_ADMIN`) and writes an `account.delete` audit
entry, as an admin's delete does. Both run the refusal rules under their row
locks before any file is removed (lib/auth.js `eraseAccount`).

| Deleted | Where |
|---|---|
| the account (email, password hash) | `auth.users` |
| every session (all devices signed out) | `auth.app_sessions` |
| the profile (name, licence number, roles) | `public.profiles` |
| My Matches links | `public.user_matches` |
| editor rights on other accounts' matches | `public.match_editors` |
| the approval PIN | `auth.approval_pins` (FK cascade) |
| match backups and interaction logs | storage `backup/{user id}/` (whole folder; the same for any other owner-scoped bucket, except the uploader-only `scoresheets`, whose files stay even with `STORAGE_OWNER_SCOPE_BUCKETS=all`) |
| the right to read the scoresheets it uploaded | the account's entry in every `.owners/scoresheets/*.json` record (a record left without owners is deleted) |

| Kept | Why |
|---|---|
| the matches it created (`matches`, `sets`, `events`, `match_live_state`), with `created_by` set NULL | official match records (results, rosters, officials, signatures) that the clubs and the league rely on; a match is not the scorer's personal data. Without an owner they are read-only except for admins and editors, like the rows that predate `005` (see "Who may write a match"). |
| the officials list of those matches, including the scorer's own name and licence number (or a date of birth typed on that sheet) | it is part of the match record, exactly as on the paper scoresheet |
| the scoresheet files it uploaded (`scoresheets/…`) | the approved scoresheet is the match's official record. With no owner left nobody can read it through the API; an operator can grant it to the club or federation account (`scripts/storage-owner.mjs grant`). A PDF recorded for its match (`match_scoresheets`, `stored_by` set NULL) stays in the manager's Scoresheets tab. |
| beach competition matches it created or claimed, with `created_by`/`claimed_by` NULL | competition records, same reasoning |
| the account approvals it gave or sent (`match_approvals`), with `user_id`/`requested_by`/`revoked_by` NULL and the name snapshot kept | the approval of a result is part of the match record, like a drawn signature; also on closed matches |
| anything on the user's devices (IndexedDB matches, cached profile) | not the server's to delete; the app clears the stored session and cached profile |
| copies in the host backups, until they expire (see below) | they exist to restore the service after a loss; they are GPG-encrypted to a key that is not on the server and cannot be edited row by row |

**Host backups still hold a deleted account until they rotate out.** The
account's rows (email, password hash, profile with licence number,
sessions, user_matches, match_editors) are in every database dump taken before
the deletion, and its `backup/{user id}/` files are in the nightly storage
snapshots (`deploy/backup-openvolley.sh`). Retention:

| Copy | Kept |
|---|---|
| hourly database dumps on the server (`db-*.dump.gpg`) | 48 h (`OV_DB_KEEP_MIN`) |
| nightly `scoresheets-*`/`snapshots-*.tar.gpg` on the server | 7 days (`OV_FILES_KEEP_DAYS`) |
| NAS pull (`deploy/nas-pull.sh`): dumps / file archives | 30 days (`NP_KEEP_DB_DAYS`) / 90 days (`NP_KEEP_FILES_DAYS`) |
| NAS btrfs snapshots of that folder (Synology Snapshot Replication) | 7 daily, 4 weekly, 6 monthly |

So the last copy is gone about 6 months after the deletion (owner decision
2026-11-20, as the privacy policy says, section 18: the monthly NAS snapshots
are kept 6 months; one taken shortly after the deletion can still hold a dump
from before it). A restore from one of these backups brings the account back:
after restoring, delete it again (or re-run the deletion for every account
deleted since the dump was taken). The delete dialog says this in one line
(`auth.deleteAccountWhatGoes`).

Order (`lib/auth.js` `eraseAccount`, which `deleteAccount` calls): the files go first
(`storage.deleteUserData`); when that fails the answer is 503 and **no row is
deleted**, so the user can retry with the same session. Then one transaction
revokes the sessions, deletes the rows above, detaches the matches and deletes
`auth.users`. The file clean-up runs once more after the commit (an upload that
was in flight). Tests: `tests/accountData.e2e.test.js`, `tests/auth.test.js`,
`tests/storage.test.js`.

**An admin can delete an account too** (manager, Accounts: "Delete account",
or "Reject" next to "Approve as scorer" on a sign-up without any role):
`POST /api/admin/accounts/:id/delete {email}` / `.../reject {email}`
(`lib/accounts.js` `deleteAccount`). Exactly the same deletion
(`eraseAccount`: the same tables, files and kept records as above), for a
request that reaches support (privacy policy section 19) or a sign-up nobody
approves. The rules, checked before the files go and again inside the
transaction under a lock of the caller's, the target's and every super
admin's profile rows:

- admins only (`admin`, `super_admin`); `email` must be the account's address
  (the admin types it as the confirmation; 400 `OV_CONFIRM_MISMATCH`);
- never the caller's own account (409 `OV_SELF_DELETE`: that is Profile >
  Delete account);
- a super admin only by a super admin (403 `OV_FORBIDDEN`), and never the last
  super admin that can still sign in (not banned or marked deleted; 409
  `OV_LAST_SUPER_ADMIN`);
- reject only an account without any role of any app (409 `OV_NOT_PENDING`:
  delete it instead).

The audit log gets one `account.delete` / `account.reject` entry per app the
account was a member of, in the same transaction, actor = the admin, no
target (the account is gone), and **no address or name**: `{ account_id,
email_sha256, roles, apps, created_at, matches_kept }`. `email_sha256` is
sha256(`'ov-account-email:' + the lower-case address`), so support can confirm
from an address it is given that its account was deleted. Entries written
before (the account's own, or about it) stay, with `actor_id` /
`target_user_id` NULL; their `details` are not rewritten (an editor's address
in `match.editor_add` stays, `docs/legal/data-map.md` F5). The admin lists
(`/api/admin/matches`, `/api/admin/official-games`, `/api/scoresheets`) add
`sheet_scorer_name`, the scorer named on the match's scoresheet
(`matches.officials`), which the manager shows when the match has no account
any more. `GET /api/admin/accounts` says `can_delete: true`, so a manager
built for this server shows the buttons only when the backend has them. Tests:
`tests/accountDelete.e2e.test.js`, `tests/manageApi.deleteAccount.test.js`.

### Sign-up

The form is on `manager.openvolley.app/#signup` only (the scorer apps sign in
and link there). With account emails configured ("Account emails"): the address stays
unconfirmed, a 24-hour confirmation link is mailed, and the account may sign
in right away, but gets no role (no admin approval) until it
has confirmed the address. Without them: confirmed at once, as before.
Limits: 5 per hour per IP (/64), 3 per hour per delivered inbox (across IPs;
`name+tag@` counts as `name@`, and for Gmail `n.a.me@` as `name@`), and 300 created
accounts per hour in total (requests for existing addresses or that fail are
not counted, so nobody can use the budget up without creating that many
accounts); client `roles` in the metadata are dropped and `profiles.roles` is
never writable by a client. A new account has no role: it is pending until an
admin approves it or its sign-up requests are approved (see "Approved scorers").

### Retention of match records and requests about one person (`db/042`)

A match is kept for its season (July to June; `official_season`, else the
season of `coalesce(scheduled_at, created_at)`) and
`public.app_settings.retention_years` seasons after it (default 2, 1 to 30;
privacy policy section 16 names the number). `lib/retention.js` sweeps 20
minutes after start and then daily, as `ov_app` with `ov.allow_closed`: the
expired matches with everything that cascades from them and their activity log
(db/043 keeps their external_id, so an app that still holds one gets
`OV_MATCH_DELETED`), the `scoresheets/` day folders before the cutoff day with
their `match_scoresheets` rows, and `svrz_games` / `svrz_games_removed` rows of
games before it. At most 2,000 matches a run, 100 per transaction; a run that
removed anything is audited as `retention.sweep` (counts only).
`RETENTION_SWEEP=off` skips it (a dev copy of production data). Change the
number with `UPDATE public.app_settings SET retention_years = <n> WHERE id;`
(read on every run). Tests: `tests/retention.pg.test.js`.

A data subject's erasure (privacy section 19) goes through
`scripts/redact-person.mjs`, on the host as the owner role
(`OV_MIGRATE_DATABASE_URL`, as for `scripts/migrate.mjs`), dry run first:
`--first --last [--match <external_id>]...` (the person by name; `--dob` and
`--set-dob` went with db/048: no dates of birth to tell namesakes apart or to
correct, so `--match` narrows a namesake's records), `--drop-files` to remove the touched matches' scoresheet files
(made again from the corrected record), `--actor <admin uuid>` for the audit
entry, `--register FILE` (kept outside the database, next to the backups'
keys) and, after a restore from a backup older than a request,
`--reapply FILE`. See the script's header for what it reaches and what not:
since the audit of 26.11 (PERM-05) also the approving account's name in
`match_approvals` (`[redacted]`, slot, time and hash kept; a superuser owner
role, the table being append-only), the tournament's referee and scorer
(`beach_tmatches`) and the Global tool's readable cloud copies
(`global_matches`: redacted, their PDF dropped; the copy's key hash also
leads to the Global store's folder, whose plain scoresheet PDFs, `scoresheet`
and `scoresheet-final`, are listed and with `--drop-files --apply` removed,
while the encrypted backup stays). `--global-key <backup code>`
deletes a Global match's cloud copy by its code (alone, or with a name), and
with `--drop-files --apply` the Global store's files of that code; the
register keeps the code's hash only, and `--reapply` finds the store's folder
by it. A Global match without a cloud copy is reached by its code only.
A request without `--match` also registers the person for the schedule sync
(`db/052`, `public.redacted_people`): the daily VolleyManager sync rewrites
every game from yesterday to 14 days ahead and would otherwise write an erased
referee's name and licence number back while VolleyManager still lists them
(data-map F27). The register keeps keyed hashes only (HMAC-SHA256 with a key
derived from `OV_PIN_SECRET`, HKDF info `ov-redacted-person-v1`,
`lib/redactedPeople.js`): of the normalised first and last name and of every
licence number the run erased. The sync writes NULL for a registered 1st or
2nd referee (names and licence number) and line judge, and takes their names
out of `convocations`; namesakes stay empty too, as the run erased them. So
`--apply` without `--match` needs the backend's `OV_PIN_SECRET` in the
environment (refused with exit 2 without it; a dry run says so). With
`--match` the schedule is not touched and nothing is registered. The register
file's line carries the keyed hashes, so `--reapply` puts them back after a
restore without the secret (a line written before db/052 has none: run that
request again by name). Rotating `OV_PIN_SECRET` makes the entries
unmatchable: run each request again by name. The sync fails (writes nothing)
when the register has entries and it has no `OV_PIN_SECRET`; the backend
always has one in database mode. Tests: `tests/redactPerson.pg.test.js`,
`tests/redactedPeople.test.js`, `tests/vmSync.run.test.js`,
`tests/vmSync.pg.test.js`.

### Still open (accepted, with impact)

- **A relay room that is not in the database** (LAN, or a cloud match the
  scorer has not synced over HTTP yet) is claimed by its first scoreboard and
  proved by its game PIN from then on, as before.
- **Session tokens stay in localStorage** (httpOnly cookies are a later change).
- **Rolling out:** deploy the cloud backend and the desktop/LAN relays outside
  match hours, and run `db/005_match_ownership.sql` before the new backend
  starts. Referee and bench tablets opened before the update run the old app:
  it sends no PIN on subscribe and does not know `access`, so the relay's next
  update (the summary) empties their lineups and rosters until the page is
  reloaded and the PIN entered again. Make sure those apps take the service
  worker update (UpdateBanner) before the next match.

### Cutover: frontend and backend ship together

This frontend and this backend only work with each other, in both directions:

- The frontend sends `X-OV-Proto` on every `/api/db`, `/api/storage/*` and
  `/api/match/*` call, reads included. The old Supabase-proxy backend allows
  only `Content-Type, Authorization` in CORS, so every cross-origin preflight
  fails: reads, writes, storage and restore all break. Its realtime shim
  (`supabaseClient.js` -> `?purpose=live` sockets) needs this backend's hub.
- This backend answers 426 to every write from a cached old PWA (no
  `X-OV-Proto: 2`) until the service worker updates it.

So the frontend deploy (auto-deploy on merge to `main`, if enabled) and the
switch of the backend URL to the `DATABASE_URL` backend are **one step**: do not
merge to `main`, or pause the frontend auto-deploy, until the new backend
answers at the same backend URL. Optional, to decouple the two: first ship a
backend-only change to the current production backend that adds `X-OV-Proto`
to `Access-Control-Allow-Headers`.

Match-info and game PIN email (`/api/match/send-info`, `/api/match/send-pin`) go over the SMTP settings of the account emails ("Account emails" above); without them over Resend (`RESEND_API_KEY`); with neither they answer 503. The support form (`/api/contact`) needs the SMTP settings, nothing else.

## Self-hosted storage (`lib/storage.js`)

Replaces Supabase Storage behind `POST /api/storage/upload`, `/download`, `/list` and `/remove` (buckets `scoresheets` and `backup`). Objects live at `{STORAGE_DIR}/{bucket}/{path}`. The request and response shapes are the ones `apiStorage` in `frontend/src/lib/apiClient.js` already uses; `signed-url` is gone (404, it had no caller).

| Variable | Description | Default |
| --- | --- | --- |
| `STORAGE_DIR` | Storage root. Must contain the sentinel file `.ovdata`, or every write is refused with 503 (protects against an unmounted volume). | `/data/storage` |
| `STORAGE_BACKUP_MIN_FREE_MB` | `backup/` writes are refused (507) when free space would drop below this, so the space above the scoresheets floor stays for scoresheets. | `2048` |
| `STORAGE_SCORESHEETS_MIN_FREE_MB` | Smaller floor for `scoresheets/` writes, so the volume never reaches ENOSPC. | `256` |
| `STORAGE_MAX_FILE_MB` | Per-object size cap (413 above it). server.js must read the body with `storage.maxBodyBytes` (base64 + 64 KiB) for this to hold. | `5` |
| `STORAGE_BACKUP_ACCOUNT_MAX_MB` | What one account may hold in `backup/` (its `{user id}/` folder, counted on disk; 507 `OV_STORAGE_ACCOUNT_FULL` above it). `0` turns it off. Sized from the backups themselves: the scorer uploads the whole match once a minute, about 50 MB for a three-set match and 100-250 MB for a long five-set one, kept 30 days; set it from the largest `backup/{user id}/` folders measured on the server. An account past 80% of it, and a bucket that grows by more than 2 GB (`backup/`) or 1 GB (`scoresheets/`) in an hour, write a `❌ [Storage] ALERT` line (and `storage.health().alerts`). | `6144` |
| `STORAGE_SCORESHEETS_ACCOUNT_MAX_MB` | What the objects one account created (the first owner of each owner record) may hold in `scoresheets/`; 507 `OV_STORAGE_ACCOUNT_FULL` above it, the 80% alert as for `backup/`. `0` turns it off. Uploads into a day folder more than 7 days ahead are refused (400 `OV_STORAGE_INVALID_PATH`), and the retention sweeps day folders more than 400 days ahead (audit 2026-11-23 SEC-16). | `4096` |
| `STORAGE_OWNER_SCOPE` | `off`, `require` (first path segment must be the caller's user id) or `prefix` (user id prepended transparently), on the buckets of `STORAGE_OWNER_SCOPE_BUCKETS`. Any other value stops the server at startup. | `prefix` |
| `STORAGE_OWNER_SCOPE_BUCKETS` | Buckets the owner scope applies to: a comma list or `all`. With the default every account sees only its own `backup/` objects (see "Security model"). | `backup` |
| `STORAGE_UPLOADER_READ_BUCKETS` | Buckets whose objects only the account that created them may read, replace or list (see "Who can read a scoresheet" below); `none` turns it off. Any bucket other than `scoresheets`/`backup` stops the server at startup. | `scoresheets` |

Guarantees: paths are NFC-normalised and validated (no `..`, no absolute paths, no backslashes, no C0/C1 control, bidi, zero-width or line-separator characters, no dot-names, no look-alikes that NFKC-normalise to `.` or `/`, no slash look-alikes such as U+2215; and, so the same data works on the Windows desktop app, no `:` `<` `>` `"` `|` `?` `*`, no trailing dot or space, no device names such as `CON` or `nul.json`); every directory on the way is checked with `lstat`, so symlinks are never followed; writes go to `{STORAGE_DIR}/.tmp` and are renamed into place (`upsert:false` uses `link()` so it is atomic too); only `application/json`, `text/plain` and `application/pdf` are accepted. A per-user write quota hook (`checkQuota`, with a ready-made `createWriteQuota()`), a total per account and owner-scoped bucket (`maxOwnerBytes`) and `sweep()` for the 30-day `backup/` retention are included (`sweepAppLogs()`: the app's uploaded console logs, `backup/<account>/logs/`, also after 30 days; server.js runs both daily). The quota is charged only for writes that would otherwise succeed; approved scoresheets (`{YYYY-MM-DD}/game{n}_final.json` in `scoresheets/`) skip the write count but still count against a byte budget of their own (32 MiB a minute). server.js reads every body with an idle time (30 s) and a total time (a download, list or remove body 20 s and 256 KiB at most; an upload 2 min plus its size at 20 KB/s, at most 280 s, and after its first 10 s at least 1 KiB/s on average; 408 beyond), at most 4 bodies of a kind (upload, read) per account at once with 16 queued, then 503 `OV_BUSY` (SEC-18). The bodies being read hold their account's slot and a share of a byte budget per kind (112 MiB of uploads, 4 MiB of small bodies; 503 `OV_BUSY` past it), not one of the process's 16 slots, which the checks and the write take after the read: accounts that trickle bodies cannot hold up anyone else's uploads (GCS-R5). An `ownerScope` function returns `true` (allow as is), a path string (use that path), or anything else (403).

A download of a missing object answers **200** `{ data: null, error: { code: 'OV_STORAGE_NOT_FOUND' } }` rather than 404: the scorer reads its log file / backups before the first write, and a 404 made every browser log a console error. `apiStorage` returns it as `{ data: null, error }` exactly as before.

### Who can read a scoresheet

JSON files of the `scoresheets` bucket are stored gzipped (a match record repeats the whole match state with every event: about 16x smaller) whenever that is smaller, and unpacked on every read (`download`, `readTrusted`), so clients get the bytes they uploaded; files stored before this change stay plain JSON and read as before. `scripts/compress-scoresheet-json.mjs` (dry run unless `--apply`) gzips those in place (atomic rename, mode and times kept). The `backup` bucket and PDFs are stored as sent. The render service compacts its vector PDF losslessly with qpdf (object streams, about 45% smaller, pixel-identical).

Scoresheets (`scoresheets/{YYYY-MM-DD}/game{n}_{key}[_final].{json,pdf}`) carry players' and officials' names, licence numbers (or dates of birth a scorer typed on that sheet; those of before db/048 are taken out by the deploy step `scripts/scrub-sheet-birthdates.mjs`) and signature images. **Only the signed-in account that created a file can read, replace or list it through `/api/storage`.** Everyone else gets 401 (no session) or 403 `OV_STORAGE_FORBIDDEN`. The bucket is never public. The one kind of link is the manager's 10-minute view link below (owner decision 2026-10-13); there are no lasting share links.

- **The manager's Scoresheets tab** (`lib/scoresheets.js`, the one exception): admins and the competition managers of a sport (`competition_manager` for indoor, `beach:competition_manager` for beach) list that sport's matches with `GET /api/scoresheets?app=indoor|beach&state=closed|open|all&q=` and open a match's stored **PDF** with `GET /api/scoresheets/:id/pdf[?download=1]` (the role of the MATCH's sport is checked). The server takes the newest PDF stored for the match (`public.match_scoresheets`, next bullet) and reads it past the owner check. A match without one (files stored before `db/033`) is found by the name as before (the scheduled UTC day's folder, `beach/` for beach; for indoor `game{game_n or external_id}_k…pdf`, for beach `game{n}_{external_id}.pdf`; the newest when there are several), but only a file without any record, and whose owner record names the match's creator, the account that closed it, an editor it had at the close or an editor an admin added (`POST /api/admin/matches/:id/editors`, `match_editors.granted_via = 'admin'`: a deliberate grant). A record stays when its match is deleted (`match_id` NULL; the app's sync queue deletes open and test matches), so a file stored for one match never becomes another's by its name. An account that proves the game PIN after the close becomes an editor (a shared tablet's next account sends the approval's PDF so), but its files of the name without a record are never the closed match's served sheet for that. A file such an account stored within 6 hours of the close, after it became an editor (`LATE_EDITOR_WINDOW_MS`: a shared tablet before `db/033`), keeps other files out of a match that has no file of its own accounts (no other PDF is stored for it, admins excepted, until an operator records one); its files of any other time hold nothing. The names also find a PDF stored since `db/033` whose record is gone (a database restored from an older dump) or was never written (an older backend put back). The deploy step below records these files, so the names are left for a closed match the step cannot record (a file the names give to two closed matches); the server logs each such match once (`[scoresheets] closed match <id> has no recorded PDF: served by its file name`). Every opening is written to the audit log first (`scoresheet.read`, with the match, `download` and the file's time, never the file name); without that entry no file is sent. The JSON files and the listing of folders stay uploader-only.
- **The manager's view link** (owner decision 2026-10-13): **View** in that tab opens the PDF in the browser's own viewer, which shows and saves it under its name (`game402397_1L-D_2026-10-10.pdf`). A `blob:` URL saved it as `<uuid>`, and a new tab cannot send the session's `Authorization` header. So `POST /api/scoresheets/:id/view` reads the PDF exactly as `GET …/pdf` (same role check, same `scoresheet.read` audit entry, written before the link exists) and answers `{ path, filename, expires_at }`, with `path` = `/api/scoresheet-view/<token>/<file name>`. `GET` of that path serves the PDF inline (`Content-Disposition: inline; filename=…`, `Cache-Control: no-store, private`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`) without a session; anything else under `/api/scoresheet-view/` is 404 (rate-limited per IP). The token is 32 random bytes and is the capability. Its limits:
  - it lasts 10 minutes (`VIEW_LINK_TTL_MS`);
  - it is kept in the server process only, so a restart ends every link;
  - at most 50 are kept, and the oldest goes first;
  - it answers only with its own file name;
  - whoever holds it within those 10 minutes can open that one PDF, which is the trade-off the owner accepted for the viewer's name.

- **A match's PDF is the one stored for it** (`db/033_match_scoresheets.sql`, `lib/scoresheets.js` `storePdf`). Game numbers, external ids and days are public, so the name alone proves nothing: any approved scorer could add a newer `game{n}_k…pdf` to the match's day, and that file was what the managers opened and the final mail sent. A `.pdf` upload to `scoresheets/` is therefore stored only for a match the caller may write (the creator, an editor, an admin: `assertMatchWritable`), and recorded for it in `public.match_scoresheets` (path, match, account, SHA-256, time). The match is the one the app names (`match_external_id` in the upload body, OpenVolley since this change) or else the one its path names (older apps, OpenBeach); the name must fit that match. A beach name `game{n}_{seed}.pdf` is one match's: the seed is everything after the first `_` (OpenBeach's `n` never has one) and must be that match's external id, path-safe, so a match made with a tail of a real seed (`match_<time>_<random>`) does not fit. An indoor name can fit several matches (game numbers repeat), but each upload has its own random path and is recorded for the match found: the caller's own matches first (creator or editor), then those of the path's day, so matches others add under the name cannot push the caller's out; then a closed match still without its approval's PDF (none recorded since its last reopen, none on disk by its name; an older app sends the PDF of the approval that closed it, which can come after the game was entered again in a new match); then a match an admin has not released as a duplicate (`release-game`: the game was entered again), the newer first. Answers: 403 `OV_NOT_MATCH_OWNER` / `OV_SCORER_REQUIRED`; `OV_MATCH_NOT_FOUND` while the match is not in the cloud yet: 404 for the match the app names (the app retries), 503 with `Retry-After` and `retryable: true` for a path no match fits (older apps and OpenBeach park a 4xx for an hour; the final mail would go out without the PDF in the meantime); 400 for a path or match that do not fit; 415 `OV_STORAGE_CONTENT_TYPE` for bytes that do not start with `%PDF-`. After the close a match's PDF is stored once per approval: the approval's PDF (queued with the approval, whose write closes the match, so it arrives just before or after the close), unless a PDF was already stored since the match's last reopen (`match.reopen` in the audit log): one recorded, or, for a match closed before `db/033` without a record, the file the Scoresheets tab serves by its name. It may come from the match's creator, the closing account, an editor it had at the close or an editor an admin added (the admin console's **Add editor**, `POST /api/admin/matches/:id/editors`; also for an account that was already an editor by the game PIN, which is then one by the admin's grant) at any time, and from an account that became an editor by the game PIN after the close only for 6 hours after the close (`LATE_EDITOR_WINDOW_MS`, owner decision): a club tablet may send it under the next account signed in there, which takes the match over with the game PIN. Within those 6 hours whoever proves the game PIN can therefore store the first PDF of a closed match that has none yet (the trade-off for the shared tablet); later such an account gets 409 `OV_MATCH_CLOSED`. An admin who adds that account as an editor lets its later uploads through (an older app or OpenBeach retries a refused one hourly; the new app drops it), or stores the PDF itself. The window bounds only that first store: a file stored within it is replaced as any uploader's (below), also past its end. That file stays the closed match's also when an upload is for another match of the same name the same scorer writes (a test match, a later match that day, a released duplicate; also for an old match row without an external id): 409 `OV_MATCH_CLOSED` at its path, and a new file of that other match is that one's, never served for the closed match, also once that match is deleted (its record stays, without the match). With `db/033` deployed, `scripts/scoresheet-records.mjs` records each such file for its match ("Files stored before this change" below). The same bytes again (a resent job) answer 200 and change nothing. That same file may be replaced by its uploader or the closing account for 10 minutes after the close, or after its first store when that came later (`CLOSED_REPLACE_GRACE_MS`; a replacement does not extend it): the queue sends every approval file in turn, and after a reopen and a new approval an older app or OpenBeach sends the first approval's PDF just before the corrected one (the new app drops the older unsent files when it queues the new approval's, and when the match is reopened). Any other file, and that file later, is 409 `OV_MATCH_CLOSED` until an admin reopens the match (then the next close takes the corrected PDF); the new app drops an upload refused so. Indoor JSON files are not tied to a match (nobody but their uploader reads them); an OpenBeach JSON is ("The path cannot be claimed in advance" below).
- **Ownership comes from creating the file, not from uploading to its path.** The first upload of a path records its account as the owner in `{STORAGE_DIR}/.owners/{bucket}/{sha256(path)}.json` (`{"key":"<path>","owners":["<user uuid>"]}`, written atomically). An upload to an existing file by anyone else is refused with 403 and changes nothing: there is no way to add yourself to someone else's file. The one exception is the server's own (`lib/scoresheets.js`, never a request field): a match's own name (an OpenBeach seed, an indoor random part) is written by an account that may write the match also when another account created that file first; the match's creator, editors and closing account stay owners, every other owner loses the file. A file without any owner record stays as it is. Owner check, record and commit of one path run under one lock in the server process, so a download never sees a file under an older record. (One server process per `STORAGE_DIR`.)
- **The path cannot be claimed in advance.** Game numbers and dates are public (`/api/db` reads), so a key-less name could be squatted by anyone who uploads first. The scorer app therefore names the files with `{key}` = `k` + 128 random bits that it keeps on the scoring device (localStorage, never on the match record, which is synced and backed up). `n` is the game number, or the external id of a match without one (no shared `unknown` name). OpenBeach's names have no random part (`beach/{day}/game{n}_{seed}[_final].{pdf,json}`, the seed = the match's external id, public too), so the server ties them to the match instead: a beach PDF as every PDF (above), and a JSON of a seed whose match is in the cloud is written only by an account that may write that match (403 `OV_NOT_MATCH_OWNER`; `lib/scoresheets.js` `storeBeachJson`). Before the match's insert (OpenBeach's coin toss copy can come first) it is stored as before: the seed is not public until then. A file another account created at such a path, also before this rule, goes to the match's scorer with the next upload (previous bullet). Uploads to `scoresheets/` go only to the apps' paths, of every version: `{day}/game….{pdf,json}` and `beach/{day}/game….{pdf,json}`, `{day}` = `YYYY-MM-DD` (`lib/scoresheets.js` `isScoresheetUploadPath`; any other path 400 `OV_STORAGE_INVALID_PATH`). `lib/storage.js` never replaces a folder with a file or the other way round, so a file at a day folder's name (`2026-11-15`, `beach/2026-11-15`), or one below a scoresheet's name (`…/game7_<seed>.pdf/x.json`), turned every later upload of that day or match into 409 `OV_STORAGE_CONFLICT`. Such entries stored before this rule are removed by `scripts/scoresheet-paths.mjs` (below).
- **Finding your own file.** `list` in an uploader-only bucket shows the caller only its own files (folders are always shown), so the random part never leaks. The viewer (`/scoresheet/?date=…&game=…`, opened from **My Matches**) lists the date folder and opens the caller's newest approved file of that game. The session lives in the browser per origin, so the standalone archive site (scoresheet subdomain, `frontend/src/ScoresheetApp.jsx`) has its own email/password sign-in: its View links ask for it and then open the scoresheet for its uploader; nobody else can open it there either.
- **Deleting.** `POST /api/storage/remove {bucket, paths:[…]}` (1-100 paths) deletes the caller's own objects only: in `scoresheets/` an owner of the object, in `backup/` the caller's own folder; any other bucket is 403. The object's owner record (`.owners/{bucket}/{sha256}.json`) is deleted with it, under the same lock. Answer `{data:[{name}]}` with the paths removed (missing ones are skipped). So the uploader of a scoresheet may withdraw it while the match is open, just as it may replace it with a new upload: "kept as the official record" (see "Deleting an account") means the server never deletes it on the uploader's behalf, not that the uploader cannot. The PDF of a closed match (recorded for it, or, for a closed match without a record, the file its name gives it, see above) is not removed: 409 `OV_MATCH_CLOSED` for the whole request, admins excepted; a removed PDF's `match_scoresheets` row goes with it. No app screen calls `remove` today.
- **Clean-up.** `sweep()` (5 min after start, then daily, with the backup sweep) removes owner records whose file is gone (after a few minutes' grace, under the same lock), in every bucket's `.owners` folder, so a stale record can never hand rights to a file written later at the same path. That is also what clears records left by objects deleted outside the API (a test clean-up with `rm`): the server log line `[Storage] sweep {…"ownerRecordsRemoved":N}` counts them. Uploads only ever record one owner; the list is capped at 16 for operator grants.

Why not a share link: a link is a bearer secret that keeps working for whoever it is forwarded to and ends up in browser history, chat logs and referrers. (The manager's view link is one too, which is why it lives 10 minutes, is made only after the audited role check, and is never sent as a referrer.) Why not "the match's owner": rows written before `db/005_match_ownership.sql` have no server-verified owner, and any account can write a `user_matches` row for any match, so they cannot prove who scored a match.

**Files stored before this change** (`game{n}_final.json`, `game{n}.json`, `game{n}.pdf`) have no owner record and are readable by nobody through the API (nor replaceable). There is no trustworthy source to seed them from (see above), so an operator grants them one by one, after confirming out of band who scored the match:

```bash
# on lenovoserver (production since 16.10.2026): sudo docker compose --project-directory /opt/openvolley exec ov-backend <command>
node scripts/storage-owner.mjs unowned 2026-05-12          # files without an owner (optionally one folder)
psql "$DATABASE_URL" -c "SELECT id FROM auth.users WHERE email = lower('scorer@example.ch')"
node scripts/storage-owner.mjs grant 2026-05-12/game4711_final.json <user uuid>
node scripts/storage-owner.mjs show  2026-05-12/game4711_final.json
node scripts/storage-owner.mjs set   2026-05-12/game4711_final.json            # nobody again
```

The script uses `STORAGE_ROOT` / `STORAGE_DIR` like the server and can run while it does. The viewer finds a granted legacy file too (its name parses without the key). The manager's Scoresheets tab shows a PDF without an owner record (or with one that names nobody who created, edits or closed the match) no longer (`db/033`, see above). Granted to the match's creator, an editor it had at the close (or one an admin added) or the account that closed it, it is found again. Once that account is deleted (the match's `created_by` / `closed_by` set NULL, its owner records gone), record the file for its match instead, which no account deletion undoes:

```sh
sha256sum /data/storage/scoresheets/2026-05-12/game4711_k….pdf; stat -c '%s %Y' /data/storage/scoresheets/2026-05-12/game4711_k….pdf   # bytes, file time
psql "$DATABASE_URL" -c "INSERT INTO public.match_scoresheets (path, match_id, sha256, size, stored_at, first_stored_at) VALUES ('2026-05-12/game4711_k….pdf', '<match uuid>', '<sha256>', <bytes>, to_timestamp(<file time>), to_timestamp(<file time>))"
```

Write the file's own time as `stored_at` and `first_stored_at`, as the deploy step below does: with the default (now) its uploader or the closing account could replace the file with other bytes for 10 minutes after the `INSERT` (`CLOSED_REPLACE_GRACE_MS` counts from `first_stored_at`).

**After `db/033` and the backend that reads it** (deploy steps, not optional; `db/033` and `apply-roles.sh` go before or with the backend, as every migration: a backend without the table answers PDF uploads with 503 and the apps send them again, and a PDF the previous backend stores after `db/033` ran is found by its name and recorded by the step). First remove what an upload of another path left where an app's folder or file belongs (`scripts/scoresheet-paths.mjs`: a file at a day folder's name, a folder at a scoresheet's name; it lists them, `--apply` removes each with everything below it and their owner records, nothing else; idempotent, safe while the server runs):

```sh
node scripts/scoresheet-paths.mjs              # dry run: the entries
node scripts/scoresheet-paths.mjs --apply      # remove them
```

Then record the PDF of every match closed before `db/033`, the one the Scoresheets tab finds by its name today (`lib/scoresheets.js` `recordOldPdfs`): its time is kept as `stored_at` / `first_stored_at`, and from then on the record holds it like every later match's PDF (the closed-match rules, no other match's name reaches it, an account deletion no longer hides it). A file that the names give to two closed matches is left to the names (`shared`; served and held as above, logged), and so is a match whose PDF the tab does not show (no owner record of its accounts: the manual steps above). A match whose only file of its name is from an editor added after the close by the game PIN, stored after it became an editor and within 6 hours of the close (a shared tablet before `db/033`), is counted (`only with a file of an editor added after the close`) and left: that file is not served, and it keeps other files out; once the club confirms who scored the match, record it with the manual `INSERT` above. Such an editor's file of any other time counts as none (`without a PDF`). Idempotent; it prints counts only and can run while the server does. Run it again after a database restore from an older dump, or after an older backend image served for a while: it records the PDFs stored since that have no record (until then they are found by their names, and logged):

```sh
node scripts/scoresheet-records.mjs            # dry run: counts
node scripts/scoresheet-records.mjs --apply    # record
```

**After `db/048` and the backend that reads it** (owner 2026-11-19: no birthdates outside a
match's own sheet, the past sheets scrubbed too; privacy 1.21). `db/048_no_birthdates.sql` runs
with `deploy/deploy.sh <image>` like every migration (it is safe for
the old backend: it adds `profiles.license_number`, NULLs the dob columns, strips the `dob` keys
of the account metadata and the sent rosters, and takes the date values out of the stored match
records, closed matches included). Then, in the new backend's container, the stored files:
`scripts/scrub-sheet-birthdates.mjs` clears what the old backend stored between the migration and
the switch, replaces every recorded PDF of a match recorded before db/048 in place with one vector
PDF of its scrubbed record ("Birthdates removed" printed as the rebuild's reason; needs
`OV_RENDER_URL` / `OV_RENDER_TOKEN`, `lib/scoresheets.js` `rewriteRecordedWithVector`: same paths
and owners, records and audit updated), takes the dates out of the JSON sheets, and lists, never
deletes, what it cannot rebuild (beach PDFs, no render service, a record that does not end as its
close says, a deleted match, a PDF without a record). Dry run first, show the owner the counts and
the list, then `--apply`; idempotent (a match rebuilt with that reason after its newest PDF is
skipped), `--limit N` for a run in parts:

```sh
docker compose exec ov-backend node scripts/scrub-sheet-birthdates.mjs           # dry run
docker compose exec ov-backend node scripts/scrub-sheet-birthdates.mjs --apply   # rebuild and replace
```

A count under `auth_users` in its first line (an account signed up through the old backend in the
deploy window) is cleared by the owner role:
`UPDATE auth.users SET raw_user_meta_data = raw_user_meta_data - 'dob' WHERE raw_user_meta_data ? 'dob';`.
**`db/049` drops the dob columns** (`049_drop_birthdate_columns.sql`: profiles, referee_database,
svrz_games referee_1/2, competition_players, competition_staff, club_licences; their indexes go with
them, the directory's unique (first_name, last_name, dob) index is not replaced; the ov_read views of
those tables are dropped for `apply-roles.sh` to rebuild). Installed apps still select some of them:
the backend reads them as NULL whether the table has them or not (`lib/pgQuery.js` `nullColumns` =
`publicColumns.js` `DOB_COLUMNS`), so **deploy a backend with `nullColumns` before the migration
runs**: an older backend's catalog still lists the columns while `deploy.sh` migrates before the
switch (its `*` selects fail until it reloads, its selects naming a dob column fail for good, its
schedule sync names referee_1_dob).

**The Swiss Volley Game Center (`VM_GAME_CENTER_REGIONS`, 27.11.2026).** The schedule sync can
read the public Game Center the regional sites show (`https://www.svrz.ch/game-center`, a separate
host from VolleyManager): `lib/gameCenter.js` calls the page's own server action (`POST
/game-center`, header `Next-Action: <id>`, body `["?region=SVRZ&includeCup=1&dateStart=…&dateEnd=…"]`,
`dateEnd` exclusive; one call per month of the window) and finds the action again in the page's
scripts when svrz.ch redeploys. `VM_GAME_CENTER_REGIONS` names the regions (`SVRZ`, `SVRA`, …; `SV`
= Swiss Volley's national competitions, NL still dropped). Set, it wins over the calendars and the
login, and runs like the calendars (daily 09:00 Europe/Zurich, no window). All 15 codes work through
svrz.ch's action (`SV SVRZ SVRA SVRBA SVRBESO SVRF SVRG SVRGSGL SVRI SVRJS SVRN SVRNO SVRTM SVRV SVRW`);
production reads them all (owner, 27.11). Groups in every region's wording become the league's
suffix ("Gruppe A", Vaud's "Groupe C-2", Bern's "Gruppe III").
`gameCenterGameToRow` writes what the login search wrote: **both referees with their SV numbers
(`referee_X_licence`)**, the group letter (1L: the bare letter), the street with its number. So
the register of people erased on request is read again (`OV_PIN_SECRET` needed once it has
entries). Not in the list: the number of win sets — the stored format, else the league's usual one,
else one game page per league is read for it (`fillGameCenterFormats`, at most 250 a run, remembered
for the life of the process; all regions, one week: 203 pages, 0 games left without a format) —
line judges (SVRZ has none), supervision marks. Only games of the
leagues and teams the answer covers are ever taken for removed (1L games of another source stay).
Live check against the stored schedule (27.11): 903 upcoming games, 0 team-name differences; the
VEL league reads "SVRZ VEL" (svrz.ch's name) instead of the calendar's "SVRZ Meisterschaft 1".

**League calendars instead of the login (`VM_ICAL_FEEDS`, 27.11.2026).** Since 25.11.2026
VolleyManager refuses the servers that used the shared login, and the schedule sync reads
VolleyManager's public league calendars instead (`/iCal/schedule/<token>`, one per league, no
login; `lib/vmIcal.js` parses them, `lib/vmSync.js` `fetchIcalFeeds` / `icalGameToRow` /
`mergeWithStored` write them). `VM_ICAL_FEEDS` lists the calendars (tokens or links, separated by
spaces, commas or new lines; not in the code, so any region can bring its own). Set, it wins over
`VM_USERNAME` / `VM_PASSWORD`: no login, no role switch, and no role window: it runs daily at 09:00
Europe/Zurich, its retries and catch-ups at any hour (the login keeps 22:30 UTC inside its window). The parser reads structured fields only
(UID `game-<n>`, `DTSTART` with `TZID`, `LOCATION`, the hall in `X-APPLE-STRUCTURED-LOCATION`
`X-TITLE`, the teams around the em dash of the description's first line), never the labels,
which follow the language of the account the link was made with. A calendar has no referees, line
judges, licences, supervision marks, group letter or number of win sets: referees and line judges
are written as NULL (a stale crew must not be pre-filled on an official sheet; scorers type them
or pick them from the referee directory); the group letter (`3L B`), the street's number, the
number of win sets (else the league's usual one) and the group / phase texts are kept from the
stored row (`mergeWithStored`). A complete run removes only games whose league has a calendar AND
one of whose teams that calendar lists: several leagues share a name (three "U23 ♀" in SVRZ), and
one whose link is missing keeps its games (a 1L or cup game the login sync stored stays until it is past); a calendar that fails makes
the run partial and removes nothing. Team-name translations (`followTeamRenames`, db/059) need the
login and do not run.

**`db/051`: the referees' licence numbers.** The schedule sync (`lib/vmSync.js`) stores the first
and second referee's licence (VolleyManager `person.associationId`, the SV number; else
`externalId`; 4 to 7 digits, else NULL) in `svrz_games.referee_1_licence` / `referee_2_licence`.
They are not public: `/api/db` answers them only to admins and indoor scorers (never anonymously:
not in `ANON_DB_COLUMNS`; any other session, and one whose roles cannot be read, gets the rows without them and 400 `OV_SECRET_FILTER`
on a filter or order), `GET /api/games/today` the same; Match Setup's "Load official match" fills
referee 1 / 2's value with them. The migration runs before the switch (the new sync names the
columns), and is safe for the old backend.

**`db/052`: the register of people erased on request.** `public.redacted_people` (`hash` bytea, 32
bytes, primary key; `kind` `'name'` or `'licence'`; `created_at`): keyed hashes that
`scripts/redact-person.mjs` writes and the schedule sync reads, so a referee erased on request is
not written back from VolleyManager ("Retention of match records and requests about one person"; `lib/redactedPeople.js`).
`ov_app` may only read it (the migration and `roles.sql` take INSERT, UPDATE and DELETE back), the
Data tab lists it read-only (`lib/dataAdmin.js` `READ_ONLY_TABLES`), the hash column is out of the
SQL browser's views (the `...hash` rule), and it is not on the `/api/db` allowlist. Kept as long as
the service runs (no retention). A new, empty table: safe for the old backend, which never reads
it; `deploy.sh` runs it before the switch like every migration, and the new backend's schema check
expects it.

**`db/059`: a club team's former names (audit LOG-24).** The schedule holds Romandie and Ticino
team names in their region's language; each sync renames a club team still under its German name
to the region's (`lib/vmSync.js` `followTeamRenames`), so the club rule, the final mail and the
take-over of a held game match the schedule again. The team keeps the old name in
`club_teams.former_names` (text[], oldest first, at most 10): the matches its scorers stored before
carry it, and the club API's `/matches` and the public `?club=` list pick a club's matches by its
team names and these (`lib/publicApi.js` `clubTeamNames`; a former name another club's team has
today is that club's). Each rename is one audit row (`club.update`, no account, `details.by`
`'vm-sync'`, `renamed: { from, to }`). A new column with a constant default: safe for the old
backend; without it the sync renames nothing and the lists read `team_name` alone.

**`db/060`: the devices of a deleted match (2611 review, SR-1).** `deleted_matches.devices` (text[]):
the installation ids of the devices that scored the match when it was deleted (its scoring
device, db/019, and its event revisions' devices, db/015; at most 20), filled by db/056's trigger
function. `POST /api/match/known` and the `/api/db` update of one match the server lacks answer
"deleted" (`OV_MATCH_DELETED`) also to a request whose `device` is one of them, whoever is signed
in on it: another scorer on the club tablet that scored the match, or after the creator's account
was deleted, heard "unknown", and the app sends a match it is told is unknown again (an admin's
deleted match came back as that scorer's). The apps send `device` with every `/api/db` write and,
from this release on, with `/api/match/known`; older ones get the owners rule as before. A nullable
column: the old backend ignores it, and a record of before keeps NULL.

Rosters sent ahead with a signature before db/048 lose it once, at their next send (the roster
hash no longer has the `dob` key). Tests: `tests/migration048.pg.test.js`,
`tests/scrubSheetBirthdates.pg.test.js`.

Wired in server.js (cloud mode): one `/api/storage/*` block, session required,
the body read with `storage.maxBodyBytes`, an oversized body answered with
`storage.bodyTooLarge()` (413; the request is drained, not destroyed, so the
answer arrives), then `storage.handle(action, body, { userId })`. `STORAGE_ROOT`
(or `STORAGE_DIR`) is the root. `sweep()` runs 5 min after start and then daily.

Preparing a root by hand (dev, staging):

```bash
mkdir -p ~/ov-storage && touch ~/ov-storage/.ovdata
STORAGE_DIR=~/ov-storage node server.js
```

Tests: `npm test` (or `node --test tests/storage.test.js`). They use a temp directory only, no Postgres and no Docker.

## Global tool store (`lib/globalStore.js`)

The Global tool (any tournament, no account) keeps nothing in the database. A
match's backup and its finished scoresheet go to `{STORAGE_ROOT}/global/`,
under a random key the app made (128 bits, kept in the match on the device,
shown as the "backup code"):

- `POST /api/global/save` `{ key, kind, contentType, fileBase64 }`, kind `backup` (JSON), `scoresheet` or `scoresheet-final` (PDF, must start with `%PDF-`). The newest file of a kind replaces the last.
- `POST /api/global/load` `{ key, kind }` (a missing file answers 200 with `OV_GLOBAL_NOT_FOUND`).
- Anonymous, 120 requests per IP and minute. The key is the only way to a file: no listing, no search. Needs the `.ovdata` sentinel of the storage root.
- A backup must be the app's encrypted backup file (`format: openvolley-encrypted-backup`, its own fields only, a ciphertext and a key slot): anything else answers 400 `OV_GLOBAL_NOT_SEALED`, so names and birth dates are never kept in the clear.
- Caps: 12 MiB a file, 40 MiB a key, 20000 keys and 4 GiB in all, counted on every write (a key that grows too), and never below the storage volume's free-space floor (the highest `STORAGE_*_MIN_FREE_MB`, 2 GiB by default) plus a 1 GiB reserve, so a full Global store never stops the official backups, which stop at that floor. A store at its key or byte cap evicts the keys of the networks (IPv6 /48, IPv4 /24) that created more than a tenth of its keys or bytes since the start, the newest created first, never the key being saved (GCS-R2: never by size or by loads, which a flood of tiny files used to delete genuine final PDFs); it answers 507 for such a network's own new keys, and for everyone when no network is over its share (who created what is known in memory only, so not for keys from before a restart) or the volume is at its floor; the app keeps the match on the device. Each network (IPv6 /64, /56 and /48, an IPv4 address and its /24) may add 200 / 500 / 1000 keys and 1 / 2 / 2 GiB a day, an IPv4 address as much as its /24 (a hall behind one NAT; SR-4) (429 `OV_GLOBAL_QUOTA` with `Retry-After` the rest of that network's day, in memory only). The error tracker is alerted when the store passes half, when it evicts and when it is full (SEC-17).
- The opt-in cloud copy (`POST /api/global/cloud/*`, `lib/globalMatches.js`, in the database): a ceiling for the table (`OV_GLOBAL_CLOUD_MAX_MB`, `OV_GLOBAL_CLOUD_MAX_ROWS`) and daily budgets per network (IPv6 /64, /56, /48, an IPv4 address and its /24: new copies and bytes added, 429 `OV_GLOBAL_QUOTA` with `Retry-After` the time until that network's day ends) (SEC-01). One IPv4 address (a sports hall behind its NAT) has its /24's budget, 1000 copies and 512 MiB a day, in the file store too (1000 keys, 2 GiB), as a tournament day of 100 matches needs (2611 review, SR-4). A full table evicts the newest copies of the networks that created more than a tenth of it since the start, never anyone else's; otherwise 507, and `scripts/global-cloud-purge.mjs --from <time> --to <time> [--max-kb n] [--no-pdf] [--delete]` counts or removes the copies of a creation window (junk from before a restart) (GCS-R4). What all saves write is sized to the WAL archive: 16 MiB a minute, 256 MiB an hour, 1 GiB a day (`OV_GLOBAL_CLOUD_WRITE_MB_DAY`), counted as stored, a network a quarter of each and the last quarter kept for networks that wrote little (503 `OV_BUSY` / 429 `OV_GLOBAL_QUOTA`); no save while 1 GiB of WAL waits for the next backup run (`OV_GLOBAL_CLOUD_WAL_MAX_MB`) or the archiving fails (GCS-R1). Size the day's budget from production before a deploy: `scripts/global-cloud-usage.mjs [--days n] [--write-mb-day n]` (read-only, as ov_app or the owner) estimates a match's charge from the stored rows and Postgres's save counters and prints the matches a day the budget serves and the budget the busiest day needs (2611 review, GLOBAL-CLOUD-WRITE-BUDGET-SIZING). Every 10th wrong PIN of a copy locks it for the networks that guessed (15 min, doubled, a day at most: 429 `OV_GLOBAL_PIN_LOCKED`), the right PIN from elsewhere still works (SEC-30); a copy keeps up to 64 guessing networks, and a guesser with more finds every network it does not know held off during the lock, except the scorer's (networks that gave the right PIN in the last day) (GCS-R3). Only a complete PDF is kept, and share links serve it as a download (PERM-15). Its writes and its anonymous reads have rate categories of their own, the reads per address and kind of page (SEC-42).
- Saves and loads have a gate each: at most 2 bodies read at once (6 wait up to 15 s, then 503 `OV_BUSY`), each within the restore's idle and total read limits, and one address holds one slot at a time (its next requests wait in a queue of its own, 3 deep), so a client that trickles its bodies does not hold every slot. A load's body is at most 4 KiB. Every file is fsynced in `.tmp` and renamed. Keys untouched for 180 days are deleted (a sweep at most hourly: on any request and on server.js's timer, so also when nobody uses the Global tool).
- Tests: `tests/globalStore.test.js`, `tests/globalStore.quota.test.js`, `tests/global.e2e.test.js`, `tests/globalMatches.pinMemory.test.js` (no Postgres needed); the cloud copy: `tests/globalMatches*.test.js` (`.writes.pg`, `.evict.pg`, `.quota.pg`, `.pinBudget.pg`, ...), `tests/globalShare.pdf.test.js`, `tests/globalRateCategories.e2e.test.js`.

## API Endpoints

### `GET /health/live`

Liveness for the container healthcheck: `{"status":"ok","uptime":...}`, always 200, never touches the database.

### `GET /health`

Health check. In cloud mode see "Verify a deployment" above (503 when db, catalog, sentinel or floor is not ok). LAN mode:

```json
{
  "status": "healthy",
  "mode": "local|cloud",
  "uptime": 123.45,
  "connections": 2,
  "activeRooms": 1
}
```

### `GET /api/server/status`

Detailed server status.

```json
{
  "status": "online",
  "mode": "local|cloud",
  "wsPort": 8080,
  "connections": 2,
  "matches": 1,
  "rooms": 1,
  "uptime": 123.45
}
```

### `GET /api/server/connections?matchId=abc`

Connected dashboard clients (referee, bench, livescore), for the scorer's
tablet status and the LAN server dashboard.

- **LAN relay:** the full list as before: `clients[]` with `id`, `ip`, `role`,
  `team`, `proved`, `matchId`, `connectedAt` (one entry per socket and match it
  watches or waits for), and `matchSubscriptions` (watchers per room).
  Optional `matchId` filter.
- Both modes: `role` is `referee` or `bench` (with `team`) only for a socket
  that proved that role's PIN or match token (`proved: true`, also in
  `referees` / `benches`); a socket that only named the role
  (`subscribe-match { device }`, `join_match { role }`) is `subscriber` (or
  `livescore`), `proved: false`.
- **Cloud** (`DATABASE_URL` or `IS_CLOUD`), anonymous: counts only.
  Without `matchId`: `{access:"counts", totalClients, dashboardClients,
  referees, benches, clients: []}`, no list of rooms (`dashboardClients`:
  the watching sockets, each once however many matches it follows). With `matchId`: the same
  counts for that match and one entry per watching tablet carrying only
  `{role, team, proved, matchId}` (what the scorer's tablet status reads; no
  id, IP or connect time).
- **Cloud with proof:** `X-OV-Match-Pin` (a PIN of that match, as for
  `GET /api/match/:id`; a wrong one counts as a failed guess) or
  `X-OV-Match-Token` with `matchId`: `access:"detail"`, the entries of that
  match with `id` and `connectedAt` (`ip` stays null).

### `GET /api/match/list`

Every scheduled or live match a scorer currently publishes on this relay,
newest `scheduledAt` first, whatever its referee connection: display devices
(the point-hub LedBox bridge) pick their match here and need no PIN. Rows are
public: `{ id, gameNumber, homeTeam, awayTeam, scheduledAt, dateTime, status,
sportType, test, refereeConnectionEnabled, homeTeamConnectionEnabled,
awayTeamConnectionEnabled }`, never PINs or people (`dateTime` is a display
string, or `null` on the Tauri relay: clients format `scheduledAt`;
`sportType` is `'beach'` for an OpenBeach court, `'indoor'` otherwise, so each
app lists its own sport's matches). Not
listed: a match whose scoreboard left more than 10 minutes ago, and on the
cloud a test (rehearsal) match, which belongs to the venue's relay (the cloud
also drops its `live-state-update`). Same rule on every LAN relay
(lanRelayCore, Tauri). The cloud lists a match whose referee connection is off
only to a caller on the same public address as its scoreboard (the venue's
own displays behind its NAT; needs `TRUST_PROXY=cloudflare` behind the proxy),
so the room keys of official matches are not handed out worldwide. The
referee and bench apps offer only the matches they can join
(`refereeConnectionEnabled`, `home`/`awayTeamConnectionEnabled`).
openbeach's `team1Team` / `team2Team` are taken as the home / away team.
`?finished=1` lists finished matches too (status `ended`, `final`,
`completed`, `finished`; same row): the livescore served by a venue relay
(frontend `src/utils/relayLivescore.js`) keeps a match that just ended. It
then subscribes to each match without a PIN and gets the public summary and
every `live-state-update`.

### `GET /api/match/:matchId`

The relay's copy of the match. Without a PIN: the public summary
(`access: "summary"`, no rosters or events). With `X-OV-Match-Pin` (a referee,
enabled bench or game PIN of the match) or `X-OV-Match-Token` (from a PIN
check): the bundle (`access: "full"`: match, teams, players, sets, events; never
PINs or personal data).

### `POST /api/match/validate-pin`

Validate a 6-digit PIN for referee/bench access against the relay's copy. The
answer carries the match (no PINs) and `token`, the match access token.

```json
{ "pin": "123456", "type": "referee|homeTeam|awayTeam", "sport": "indoor|beach", "matchId": "match_…", "gameNumber": "12" }
```

`matchId` (the room key, the match's seed key) or else `gameNumber` names the
match the tablet picked: the PIN is compared with that match only (404
otherwise). Without either (older apps) every live match of the sport is
searched; a PIN two of them share is refused with 409
`{ code: "game-number-required" }` and no token, the tablet asks for the game.

`sport` (default `indoor`) limits the search to rooms of that sport: a room is
`beach` when its scoreboard syncs `team1Team`/`team2Team`/`team1Players`/
`team2Players` (openbeach) or names `sportType`/`sport_type` `beach`. A beach
answer carries `match.sportType: "beach"`; the indoor answer is unchanged. Any
other `sport` is 400, any other `type` 400 `Invalid PIN type` (as on the LAN
relays).

### `POST /api/match/claim` (cloud, session)

`{ "externalId": "match_…", "pin": "<game PIN>" }` -> 200 `{ data: { id, external_id, role: "creator"|"editor" } }`;
404 `OV_NOT_FOUND`; 429 `OV_TOO_MANY_ATTEMPTS`. The caller may write the match afterwards.

### `POST /api/match/upload-roster` (cloud, upload PIN)

`{ matchExternalId, team: "home"|"away", pin, roster, coachSignature?, captainSignature? }` ->
200 `{ success: true }`; 400 `Invalid roster (<field>: <problem>, …)`; 403 wrong PIN or match;
409 match no longer in setup.

The roster passes the scorer app's own rules first (`lib/uploadedRoster.js`, a
copy of `frontend/src/domain/uploadedRoster.js`; `tests/uploadedRoster.test.js`
compares the two): `players` and `bench` are lists of plain objects (at most 30
players, one official per bench role), names are text of at most 80 characters,
dates of birth are dates, shirt numbers 1 to 99 or empty and never twice (7 and
"7" are one number), one captain at most, each libero slot once, and the coach's
and captain's signatures are the signature pad's PNG data URLs (`lib/teams.js`
`SIGNATURE_RE`). It is stored in that shape (other keys dropped). The status is
read again with the row locked in the write: a coin toss between the PIN check
and the write answers 409, and two teams uploading at the same moment both
keep their signatures. An upload fills only signature keys the match does not
have (empty or absent): it never replaces the scorer's or an earlier upload's.
A match update through `/api/db` whose `status` leaves `setup` for `live` (the
coin toss) or `ended` also sets both `connections.pending_*_roster` to null, so
a device that restores the running match finds no roster to accept. A closing
write (`approved`, `final`) is passed on as sent: `db/007` lets a closed match
take nothing but approved -> final or a no-op rewrite.

Upload Roster apps older than these rules (installed or cached) can build
rosters the rules refuse (two captains, a libero slot twice, two officials left
on the role Coach, a number above 99 from the old PDF reader) and show the 400
as "the scoresheet could not be reached": the coach updates the app or hands
the roster to the scorer.

The upload PINs reach the server with the match: Match Setup's Create match
sends the full `connection_pins` (referee, benches, both upload PINs) with the
match insert, and a regenerated upload PIN through the sync queue, stored as
HMACs ("PINs at rest"). The roster lands in `connections.pending_{team}_roster`
of the match row; the scorer reads it with "Check server for rosters" (its own match
row, by `external_id`), and Accept / Reject clears it on the server. The
Upload Roster app calls the relay's `PATCH /api/match/:id` only on a LAN
relay: this backend has no `PATCH /api/match/:id` route.

### Accounts, admin console and saved teams (cloud, session)

`lib/manageApi.js` routes these; `lib/accounts.js` and `lib/savedTeams.js`
answer. JSON envelope `{ data, error }` (snake_case), `Cache-Control: no-store`.
Errors: 401 no session, 403 `OV_FORBIDDEN` (role), 400 `OV_INVALID_REQUEST`
(`details: '<field>: <reason>'`), 404 `OV_NOT_FOUND`, 503 `OV_DB_UNAVAILABLE`
(retryable, `Retry-After: 5`). `X-OV-Proto` is not required.

| Route | Who | Answer |
|---|---|---|
| `POST /api/account/requests {requests}` | any signed-in account | asks for roles after sign-up (the sign-up's `requests` parts, lib/accountRequests.js `askForAccount`); grants nothing, an approver decides. `{ added, requests }` (200); 409 `OV_EMAIL_UNCONFIRMED` (address not confirmed yet), 422 for a part it may not ask for. The old invite paths answer 410 `OV_INVITES_REMOVED` (see "No invite codes") |
| `POST /api/match/official-check {game_n, scheduled_at, sport_type, external_id}` | scorer | `{ taken: false }` or `{ taken: true, claim }`, plus `club`: `{ ok: true }` or `{ ok: false, code, home_team, clubs }` (db/018, `docs/scorer-clubs-spec.md`); 403 `OV_SCORER_REQUIRED` |
| `GET /api/admin/accounts?filter=pending\|all&q=&limit=` | admin | `{ accounts: [{ id, email, first_name, last_name, roles, pending, created_at, last_sign_in_at, email_confirmed, clubs }], can_delete }` |
| `POST /api/admin/accounts/:userId/delete {email}`, `POST /api/admin/accounts/:userId/reject {email}` | admin | `{ id, deleted: true }` (reject: also `rejected: true`); 400 `OV_CONFIRM_MISMATCH`, 403 `OV_FORBIDDEN` (a super admin, by an admin), 404 `OV_ACCOUNT_NOT_FOUND`, 409 `OV_SELF_DELETE`, 409 `OV_LAST_SUPER_ADMIN`, 409 `OV_NOT_PENDING` (reject of an account with a role). "Deleting an account" |
| `PUT /api/admin/accounts/:userId/clubs {club_ids}` | admin | `{ clubs }` (the account's whole list, db/018); 404 `OV_CLUB_NOT_FOUND` |
| `GET /api/admin/clubs`, `POST /api/admin/clubs {name, teams?}`, `PATCH`/`DELETE /api/admin/clubs/:id` | admin | clubs with their VolleyManager teams and scorer count, and `rule`; 409 `OV_CLUB_EXISTS`, 409 `OV_TEAM_TAKEN` |
| `GET /api/admin/club-teams?q=` | admin | `{ teams: [{ name, club_id, club_name }] }` (VolleyManager team names) |
| `PUT /api/admin/club-rule {enabled}` | admin | `{ rule }`: scorers score the home games of their clubs only (off until switched on) |
| `POST /api/admin/accounts/:userId/roles {add, remove}` | admin | `{ id, roles }`; 400 `OV_INVALID_ROLE`, 403, 404, 409 `OV_SELF_DEMOTE`, 409 `OV_EMAIL_UNCONFIRMED` (adding a role to an account that has not confirmed its address) |
| `GET /api/admin/official-games?from=&to=&q=` | admin | `svrz_games` rows (default Zurich today -1 .. +14, at most 120 days) with the claiming match, if any |
| `GET /api/admin/matches?state=closed\|open\|all&q=&limit=` | admin | non-test matches with scorer, editors, `closed_at`, `closed_by_name` |
| `POST /api/admin/matches/:id/reopen {reason}` | admin | `{ match: { id, external_id, status: 'ended', closed_at: null } }`; 409 `OV_NOT_CLOSED` |
| `POST /api/admin/matches/:id/editors {email}` | admin | `{ role: 'editor'\|'creator' }`; the editor is one by the admin's grant (`granted_via = 'admin'`, also when it was one by the game PIN before): it may store a closed match's first PDF at any time ("A match's PDF is the one stored for it") |
| `POST /api/admin/matches/:id/release-game {reason}` | admin | `{ match: { id, official_game_exempt: true } }` (closed matches too) |
| `GET /api/admin/matches/:id/pin`, `GET /api/games/match/:id/pin` | admin, or a regional admin of its region; the second: a member of the home club, while the match is open | `{ pin, stored: 'plain'\|'hashed'\|'none', game_n }`: the game PIN the scorer app's Restore match asks for with the game number. A PIN stored as its HMAC (`OV_PIN_SECRET`, every PIN in production) is worked out with the secret (every 6-digit PIN tried in a worker, a second or two); `pin` is `null` when that fails, then a new one is the way. Every read is audited (`match.pin_viewed` `{ external_id, game_n, shown }`, never the PIN); no audit row, no answer. No list or other read carries a PIN |
| `POST /api/admin/matches/:id/pin` | admin | `{ pin, stored, game_n }`: a new random game PIN, answered once, stored as every PIN (closed matches too). As a game PIN change by the scorer: the editors by the old PIN are editors no more (an admin's stay), the old PIN's failure count ends, a device with the old PIN needs the new one. Never one of the match's connection PINs. Audited `match.pin_reset` `{ external_id, game_n }` |
| `GET /api/admin/audit?limit=&before=&action=` | admin | `{ entries, next_before }`, newest first |
| `/api/approvals*`, `/api/account/approvals`, `/api/account/approval-pin*`, `/api/admin/approvals` | anyone | 410 `OV_APPROVAL_REMOVED` (approval with a PIN removed 27.11.2026, "Approval PINs") |
| `GET /api/saved-teams?sport=indoor\|beach\|all` | scorer, competition manager, admin | `{ version, fetched_at, sport, competitions, teams: [{ …, sport, players, staff }] }` (archived competitions included). Owner decision 1: an account without the indoor competition manager right (a scorer) gets of indoor only the teams of its own matches in the current season, of competitions that are not archived: its clubs' teams, the teams they meet at home (`svrz_games`), the teams of the official games of the matches it created or edits (`lib/savedTeams.js` `getBundle` `scope`). No `sport` (or `''`) = **indoor only**, so a 2.1.0 client never sees a beach row; any other value is 400. `version` is the newest `updated_at` of the filtered rows (`'0'` when none). Every competition and team carries `sport`, every player `country` (`null` for indoor). |
| `POST /api/saved-teams/competitions`, `PATCH`/`DELETE …/competitions/:id[?confirm=<name>]` | competition manager, admin | `{ competition }` (201 on create) / `{ deleted: true }` (cascades; a competition with teams only with its name as `confirm`, else 400 `OV_CONFIRM_NAME`; audited `saved_teams.competition_delete` with the name and the counts). Create takes `sport: 'indoor'\|'beach'` (absent/`null` = indoor); it is fixed: any `sport` in a PATCH is 400 `sport: cannot be changed`. Season: indoor `'2026/27'` (consecutive years), beach `'2026'` (2000-2100). `vm_leagues` (VolleyManager) is indoor only: a non-empty list on beach is 400. |
| `POST /api/saved-teams/teams`, `PATCH`/`DELETE …/teams/:id[?confirm=<name>]` | competition manager, admin | `{ team }` (201; 409 `OV_DUPLICATE` for a name already in the competition) / `{ deleted: true }` (a team with players or officials only with its name as `confirm`; audited `saved_teams.team_delete`) |
| `GET /api/club/:id/teams`, `DELETE /api/club/:id/teams/:teamId/managers/:userId` | club manager of the club, admin | db/023. `{ teams: [{ id, name, managers }] }` / `{ removed }` |
| `GET /api/team/:id`, `GET`/`PUT /api/team/:id/squad`, `GET /api/team/:id/games`, `GET`/`PUT`/`DELETE /api/team/:id/roster?game=<n>` | team manager of the team, club manager of its club, admin | db/023. The squad is the team's saved team of the current season (`PUT {players, staff}`, saved-team rules; the first save creates it in the season's competition of the team's league, made when there is none). Games: the team's `svrz_games` from today, each with `side`, `locked` (kick-off passed) and a roster summary. A game roster `{players, staff, coach_signature?, captain_signature?}`: at most 14 players, each with a number, one captain, at most 2 liberos, at most 5 officials with each role once; signatures PNG data URLs (≤ 200,000 characters; the coach's needs a Coach, the captain's a captain); no lock (any time); 404 `OV_GAME_NOT_YOURS` for a game the team does not play. No date of birth (db/048): a `dob` in the squad or a roster is dropped; the roster hash changed with it, so a signature given ahead before db/048 is dropped once, at the next send. The content is deleted when a scorer accepts it; rows go 14 days after the game. Admins see every team (`/api/me` `managedTeams`). |
| (no route: after every `matches` write) | the server (`lib/rosterSaveBack.js`) | db/048, owner 2026-11-19 (`docs/team-managers-spec.md` "Filled from official matches"). After every successful write of a `matches` row (`/api/db`, `/api/match/restore`), off the response path, coalesced per match (60 s quiet, at most 10 min; at start the matches written in the last 6 h; `OV_SAVE_BACK_TEST_MS` shortens the wait outside production): an official indoor match of the current season once it is CLOSED (owner decision 2026-11-23 no. 2, PERM-04: approved / final with `closed_at`; not a test, `game_n > 0`, not exempt, its game in `svrz_games`) fills, for the side whose team is of a club its writer (`closed_by`, else `created_by`) is a member of (another club's team: a `roster_suggestions` row, db/058, for that team's managers to confirm or reject at `GET` / `POST /api/team/:id/roster-suggestions[/:sid]`; a team of no club: add-only, review CR-2, the writer the actor: new people and empty fields only, no number, active or role change, no suggestion), per side (mapped to the schedule's team by name, straight or swapped), the team's saved team of the season (made as a squad's first save when there is none, under its lock): the same person by licence, else name; the match's shirt number wins, the old holder loses it (only the team's latest official match sets numbers); licences filled in; new people added; nobody removed; captain and libero flags kept; a player of the other gender, a duplicate, more than 40 players or 10 officials left out, never the whole save. A club's team: its people with a licence join the club's lists (`source = 'match'`, players and coaches, never over a row the club has, within the 300 rows per club no upload brought). Audited `team.squad.match` (game, side, ids, counts; no name or licence) when anything changed. |
| `GET /api/game-rosters[?games=<n>,<n>]` | indoor `canReadTeams` (scorer, competition manager, admin) | db/023. `{ fetched_at, games: [{ game_number, season }], rosters: [{ game_number, season, side, team_name, kickoff, players, staff, updated_at, updated_by_name }] }`: without `games` the home games of the caller's clubs from today to +7 days, with `games` those (at most 50). `games` lists every game covered, so the scoring tablet drops a roster the team deleted or a scorer accepted. Accepted rosters are left out. |
| `POST /api/game-rosters/used {game_number, side, season?, updated_at}` | indoor `canReadTeams` | db/023. Accepted in Match Setup: players, officials and signatures are deleted at once (`used_at`, `used_by` stay). `{ used: true }`, or `{ used: false, reason: 'changed' }` when the team sent a newer version (left alone), `'gone'` when there is none. Audited `team.roster` `used: true`. |
| `PUT /api/club/:id/licences/:list {people}` (`list`: `players`, `scorers`, `coaches`), `GET /api/club/:id/licences` | club manager of the club, admin | db/024 (`docs/club-licences-spec.md`). A licence list from VolleyManager's club administration, read in the browser: `people` = `[{ sv_number (4-7 digits), last_name, first_name, gender ('m' \| 'f' \| null) }]`, at most 2000, any other field refused (a `dob` older clients send is accepted and dropped, db/048); replaces the uploaded rows of that list in one transaction and keeps those added by hand (db/026; one the upload has becomes uploaded); `[]` deletes the whole list. `{ list, count, manual, imported_at }`. db/037: the rows have the upload's season; only the current season is served, the club's past seasons go with its next upload and every day (server.js). `GET`: `{ season, lists: {<list>: { count, manual, imported_at, imported_by_name }}, people: [{ id (the person page's key, db/037), ..., manual, lists, teams: [{ id, name }], hand_rows: [{ id, list }] }] }` (`count` every row, `manual` those by hand, `imported_at`/`imported_by_name` the last upload's; teams: the club's teams whose saved team of the season has that licence). Audited `club.licences` (list and count only). |
| `POST /api/club/:id/licences/people {people}`, `POST /api/team/:id/club-people {people}` | club manager of the club, admin / team manager of the team, club manager of its club, admin | db/026 (`docs/club-licences-spec.md` section 8). People typed in by hand added to the club's lists (the team's club): `people` = `[{ list ('players' \| 'scorers' \| 'coaches'), sv_number, last_name, first_name, gender }]`, 1 to 30, any other field in the body or a person refused (400; a `dob` is accepted and dropped). New rows only (`source = 'manual'`), a licence number any list of the club has is left as it is (db/037); at most 300 rows by hand per club and 100 per account a day (409 `OV_MANUAL_LIMIT`). `{ club_id, added, already }`; 404 for an unknown club or team. Audited `club.licences.manual` (club and team ids, counts per list only). `DELETE /api/club/:id/licences/rows/:rowId` (club manager, admin): one row by hand or from an official match (db/048; 409 `OV_NOT_HAND_ADDED` for an uploaded one), audited `club.licences.manual_delete`. |
| `GET /api/team/:id/club-players`, `GET /api/team/:id/club-people?q=` | team manager of the team, club manager of its club, admin | db/024, owner decision 2. `{ team, gender: 'm' \| 'f' \| null, age_class, players, people }`: for "Add from club", `players` is the club's players list of the team's gender (filtered here; `age_class` is shown only, the age-class filter went with db/048) and `people` the people of the team's saved team and those players, with `lists`; no dates of birth (db/048). An official (anyone of the club, either gender): `club-people?q=` (a licence number whole, or words each beginning a part of the name, the longest at least 3 letters) answers `{ people, more, limited? }`, at most 10, at most 50 different people per account in 24 hours (owner decision 7; audited `club.people_search`; a club manager of the club and admins have no budget); a budgeted answer names people only when at most 5 match (review CR-1: a broader one is `{ people: [], more: true }` and costs nothing), and one the budget cut says `limited: true` with `more: false`. Each person has `manual` (db/026: only by hand, in no upload); the team's gender from its `svrz_games`. `PUT /api/team/:id/squad` and `/roster` answer 400 `OV_WRONG_GENDER` (`index`) for a player of the players list with the other gender; officials are never checked. |
| `GET /api/public/clubs` | anyone (no session; 30 per minute per IP, cached 60 s) | db/025. `{ clubs: [{ id, name, teams: [{ id, name }] }] }`: the sign-up form's clubs and their teams, ids and names only (no person, no count). |
| `GET /api/public/sponsor-regions` | anyone (no session; 60 per minute per IP, cached 300 s) | db/069. `{ data: { yes: [region] } }`: the regions whose schedule games ask "Sponsors on clothing" (default `SVRI`); the scorer app keeps it for offline and stores the answer on the match (`match_info.sponsors_asked`). |
| `GET /api/admin/region-settings` | admin, regional admin | db/069. `{ yes: [region], editable: [region] \| null }`: `editable` is a regional admin's own regions, `null` for an admin (every region). |
| `PUT /api/admin/region-settings` `{ region, sponsors_on_clothing }` | admin (any region), regional admin (its own; else 403 `OV_NOT_YOUR_REGION`) | db/069. Sets the region's "Sponsors on clothing"; audited `region.sponsors` `{ region, before, after }` when it changes. `{ region, sponsors_on_clothing, yes }`. |
| `POST /api/auth/sign-up {…, requests?}` | anyone | db/048: the metadata's optional `license_number` (4 to 7 digits, else 422 `validation_failed`) goes to `profiles.license_number`; a `dob` (older apps) is dropped, never stored or answered. db/025. `requests: [{ kind: 'scorer'\|'referee'\|'team_manager'\|'club_manager', club_id?, team_id? }]` (at most 20; scorer and club manager a club, team manager a team, referee neither; OpenBeach's sign-up none): stored in the sign-up's transaction, nothing granted; 422 `validation_failed` for a bad part or a club / team that is gone. `GET /api/me` adds the account's own open `requests`. |
| `POST /api/admin/accounts/:id/requests {approve: [{id, club_id?, team_id?}], reject: [id]}` | admin | db/025 (`docs/account-approval-spec.md` section 8). Approves (scorer: the role and the club; referee: the role; team manager: the team; club manager: the club) and rejects parts of the account's sign-up request, a part's club or team changed first if need be. `{ approved, rejected, requests }`; 409 `OV_REQUEST_GONE` (decided meanwhile), 409 `OV_EMAIL_UNCONFIRMED` (approving). `GET /api/admin/accounts` gives each account its `requests`, `managed_clubs`, `managed_teams`; Pending also lists accounts with an open part, and an account that manages a club or team is no longer pending (and is deleted, not rejected). Audited `account.request_approve` / `account.request_reject`. |
| `GET /api/club/:id/requests`, `POST /api/club/:id/requests/:userId {approve: [{id, team_id?}], reject}` | club manager of the club, admin | db/025. `{ requests: [{ user: { id, email, name, created_at, email_confirmed }, parts }] }`: the club's parts (scorer, team manager of its teams, club manager); a team part may move to another team of the club. Referee parts are admins' only. |
| `GET /api/team/:id/requests`, `POST /api/team/:id/requests/:userId {approve: [{id}], reject}` | team manager of the team, club manager of its club, admin | db/025. The team's team manager parts, approved as asked. |
| `GET /api/saved-teams/vm-teams?q=` | indoor competition manager, admin | `{ teams: [{ name, club_id, club_name }] }`: the schedule's team names (`svrz_games` home and away, at most 1000), for the saved team editor's VolleyManager name. |
| `GET /api/club-licences` | indoor `canReadTeams` | db/024. `{ fetched_at, clubs: [{ club_id, club_name, team_names, team_genders, players, people }] }`: per club of the caller its players list (`players`, all that release 3.0.15 reads) and every person of its three lists once (`people`, with `lists`, for the bench officials), kept on the scoring tablet for Match Setup (offline first), without dates of birth. `GET /api/club-licences/dob?club=<id>&sv=<n>,…` (asked by apps before db/048): always `{ club_id, people: [] }`, nothing looked up or audited. |
| `PUT /api/saved-teams/teams/:id/roster {players, staff}` | competition manager, admin | `{ team }`. At most 40 players and 10 officials; `last_name` required; numbers 0-99 unique among active players; one active captain; a `dob` is dropped (db/048, none stored or answered); staff roles `Coach`, `Assistant Coach 1/2`, `Physiotherapist`, `Medic`; `country` must be empty. Rows keep their `id`; an id of another team is 400. **Beach team** (its competition's sport): a pair, at most 2 players numbered 1 and 2 (unique), no `is_libero`/`is_captain` `true` and no `active: false` (stored `false`/`false`/`true`), optional `country` of 3 letters (stored upper-case, `'CHE'`), staff at most one `Coach`. Every rule violation is 400 `OV_INVALID_REQUEST` with a `details` string. |

### `POST /api/match/send-info`

A signed-in scorer's `{ externalId, gamePin }`: the game number, teams, date and venue of a match the account created or edits (built from the stored match) and its game PIN, to the account's own confirmed address. The PIN is checked against the stored (hashed) one as in send-pin: 409 `OV_PIN_MISMATCH` when it is not the match's PIN (also when the match has none), 400 for a missing or malformed PIN (4 to 12 digits). The PIN is never logged. Sent over the account-email mailbox (`lib/mailer.js` `sendUser`: plain text from `MAIL_FROM`, the hourly `user` budget, 5 an hour per inbox), else over Resend (`RESEND_API_KEY`); 503 with neither. 429 `OV_MAIL_LIMIT` when a mailer limit holds the mail back (nothing is sent; the address is the caller's own, so the answer says so instead of a "sent" for a mail that never comes); 409 `OV_EMAIL_UNCONFIRMED` for an unconfirmed address, 404 for a match the account does not edit. A failed send logs the request id and a value-free reason only (`mailErrorReason`: `timeout`, `EAUTH`, `EENVELOPE/550`, ...).

Without a `gamePin` (apps up to 26.12.11 send none) the mail goes out without the PIN; a malformed one is 400, a wrong one 409, nothing sent.

### `POST /api/match/send-pin`

A signed-in scorer's `{ externalId, gamePin }` (the PIN notice before the coin toss, "Send to my email"): the game PIN of a match the account created or edits, with its game number, teams, league, date and time from the stored match, to the account's own confirmed address only (an address in the request is never read; `lib/matchPinMail.js`). The game PIN is stored hashed (`lib/pinHash.js`), so the app sends the PIN it shows and the mail goes out only when it matches the stored one: 409 `OV_PIN_MISMATCH` (also when the match has no stored PIN), 400 for a missing or malformed PIN (4 to 12 digits). Otherwise as send-info: the account-email mailbox, else Resend (503 with neither, or without a database), 429 `OV_MAIL_LIMIT` over a mailer limit (the app shows "too many emails, use your mail app"), `EMAIL_RATE_LIMIT_MAX` (3 a minute) per address and per account in counters of its own, 403 for an account that cannot score, 404 for a match the account does not edit (or not uploaded yet), 409 `OV_EMAIL_UNCONFIRMED`. The log line of a failed send carries the request id and a value-free reason only, never the PIN or the address.

### `POST /api/errors` and the Errors tab (`lib/errorTracker.js`, `lib/errorAlerts.js`, `db/050`)

The error reports of every page and app, signed in or not, and the server's own errors (`captureServerError` in `server.js`: the route catches, `sendLayerError`, the manage catch, failed jobs, unhandled rejections and uncaught exceptions). `{ events: [<= 20] }` as JSON, or as `text/plain` from `navigator.sendBeacon`; ≤ 64 KB. A valid Bearer session names the account; the body never does. No IP address is stored (the rate limits keep it in memory: 60 requests a minute per address here; in the tracker 120 events per 5 min per address and 300 an hour per device, counted first, then 5000 checked events per 5 min per product, of which reports without a session may use 4000; over them 202 `{ dropped }`, and the apps send the dropped reports again later, for at most a day). A report without a session opens at most 20 new groups an hour per address and 200 in total (signed in: 60 per account). Over the caller's own window (its address, its account) it is counted, not stored; over the shared one (all reports without a session) it is answered as dropped (202 `{ accepted, rejected, dropped }`: the apps keep it and send it again), and a server error says so once an hour. The two tables stop storing reports at `OV_ERRORS_MAX_BYTES` (default 512 MB), and reports without a session at 60 % of it, so signed-in reports and the server's own errors keep the rest; past it only counts grow, a report that would open a group is answered as dropped, and a server error says so once an hour. While a ceiling is reached the volume is read again every 5 minutes, and at once after a delete in the Errors tab. Every field is checked and sanitized again (PINs, long numbers, addresses, dates, tokens, URL queries, Postgres key values); a report is one line, a link to a host other than openvolley.app becomes `[link]`, and frames, breadcrumbs and data are trimmed to fit the 16 KB the database takes (a report it still refuses is answered `OV_ERROR_TOO_LARGE` for that uid).

- **Groups**: one per distinct error (product, source, kind, error name, message with ids and numbers masked, top frame without the build hash), with counts, first / last seen and version, and the triage state. At most 500 events are stored per group and day; past that only the count grows.
- **Alerts** (every minute, cloud only): a new group, a resolved one seen again in its fix version or later (a regression), or an open one still happening a day after its last alert. A burst waits 2 minutes and goes out as one digest. Each group alerts at most once an hour, and there are at most 6 digests an hour; groups only reports without a session fed (`error_groups.anonymous`, db/054) come last, at most 4 a mail and only in the first 3 digests of an hour. The subject says the count, the kind and the tool, never the reported text. A failed mail is retried the next minute; the state is in the database, so a restart loses nothing. Channels: the mail to `ERROR_ALERT_EMAIL` (roles and clubs only, never a name or an address), the ntfy push (`NTFY_URL`, `NTFY_TOPIC`; `NTFY_ADDRESS` connects to that address and keeps the name for TLS, for a tailnet name the server's DNS does not resolve) and the bell of every super admin. `ERROR_ALERTS=log` sends nothing and logs instead; `off` stops the job.
- **Fix requests** (`lib/errorFixRequest.js`, `docs/error-autofix.md`; off by default): with `ERROR_FIX_URL` and `ERROR_FIX_TOKEN` set, the new errors and regressions of a sent digest start a Claude Code task that opens a pull request with a fix. At most 10 a day. What is sent is made anonymous first: only known forms pass (`fixReport`).
- **Errors tab** (manager, `/api/admin/errors*`, super admins only): the groups, one group's 14 days and breakdowns (OS, browser, version, tool, runs as, view), its reports with the member (name, address, roles, clubs; reading them is audited as `errors.read`), resolve (now or in a version), mute (a day, a week, 30 days, for good), important, note and commit (`errors.update`), delete on request by device or account (`errors.delete`), and delete the errors only reports without a session fed, unless marked important (`errors.delete` with `anonymous`; after a flood of junk reports).
- **Retention**: events 90 days, and of a group only its newest 7,000; groups with no events are deleted 180 days after they were last seen, whatever their status. Account deletion takes the account's events.
- **Readable stacks** (`lib/sourceMaps.js`): the web builds Cloudflare Pages makes carry hidden source maps (`scripts/build-subdomains.js`, `CF_PAGES=1`). The Errors tab's reports and the digest show `src/…/File.jsx:line:col (fn)` beside each minified frame. The map is fetched from the tool's own site (never a URL from a report), at most 20 MB, without `sourcesContent`, at most 4 kept, and a missing one is remembered for 10 minutes. The desktop and phone apps' bundles have no map on the web. `ERROR_SOURCE_MAPS=off` turns it off.
- Every answer carries `X-Request-Id`; a report names the request it failed on, and the server's own report carries the same id.

### The technical log: `POST /api/click-log` and `POST /api/support/logs` (`lib/supportLogs.js`, `db/068`)

Owner, 2026-12-08: always on for signed-in devices, "Send to support" on every device, both kept 90 days, only for finding and fixing bugs (privacy 1.34; `docs/diagnostics-mode.md`).

- **`POST /api/click-log`** (signed in): `{ device_id, app, tool, app_version, platform, lines: [<= 500] }`, ≤ 512 KB; the device's light log lines (`ui.click`, `ui.key`, `dialog.open|close`, `action.*`, `page.load|hide|show|reload_request|error|rejection|resource_error`; other kinds and lines older than 90 days are dropped and counted). `d` is masked again (`cleanData`). A line is kept once (account, `sid`, `seq`), so a batch sent again is harmless. 240 requests a minute per address, 30 per account, 30,000 lines a day per account. Answers `{ taken, dropped }`. Admins read them in the Activity tab: `GET /api/admin/activity?what=clicks|all` (and `device=`; the export and the delete on request take the same filters).
- **`POST /api/support/logs`** (anyone; a valid Bearer names the account): `{ text, note, device_id, app, tool, app_version, platform }`, ≤ 7 MB; the newest 20,000 lines / 3 MiB of `text` are stored gzipped as sent, never parsed, with the note (≤ 500 characters). 6 requests a minute per address here; 5 uploads an hour per address, 10 per account, 60 an hour without an account in all; 507 `OV_SUPPORT_FULL` past 1 GB stored. Answers `{ reference, lines }` (`K7QF-3MXA`, the person quotes it).
- **Errors tab › Support logs** (super admins): `GET /api/admin/support-logs?before=&limit=` (a page naming accounts is audited `support_log.read`), `GET /api/admin/support-logs/:id/download` (the `.jsonl`, audited `support_log.read`), `DELETE /api/admin/support-logs/:id` (`support_log.delete`).
- **Retention**: 90 days (click lines from when they happened, support logs from the upload; daily `purge`). Account deletion takes both.

### `POST /api/contact`

The support form of the app (Support & feedback) and of openvolley.app/support (`lib/contact.js`). `multipart/form-data` (a JSON object is still read, without files):

| Field | |
| --- | --- |
| `contactType` | `support` \| `feedback` \| `request` (required) |
| `email` | the user's address (required; one address, no display name) |
| `comments` | the message (required, at most 5000 characters) |
| `area` | a section id of the help: `home`, `setup`, `coin-toss`, `scoring`, `subs-timeouts`, `sanctions`, `set-end`, `match-end`, `corrections`, `connections`, `referee`, `bench`, `livescore`, `handover`, `sync-offline`, `install-updates`, or `other`. The app's older area names (`mainPage`, `scoreboard`, ...) are mapped; anything else is `other` |
| `supportType`, `severity` | `bug` \| `help`, `1`-`4` (optional; only a `support` message keeps a severity) |
| `matchRunning` | `1`: a match is being scored right now (the app ticks "A match is running right now" itself when this device scores one in progress; the user can untick it). Anything else, or none: not running |
| `source`, `language`, `appVersion`, `platform`, `url`, `userAgent`, `timestamp` | context (`source`: `app` \| `website`, default `app`); a value that does not fit its pattern is left out. `url` loses its query and fragment (tablet links carry `?pin=`) |
| `diagnostics` | JSON text, at most 32 KB: the short diagnostics of the app versions before the report (still read and put in the mail's text); the app sends it only when the user ticks "Include diagnostics" (since the report, only when the report could not be made) |
| `diagnosticsFile` | the app's diagnostics report (`frontend/src/utils/diagnosticsReport.js`), sent only when the user ticks "Include diagnostics" (unticked at first for every kind of message; the dialog shows exactly the text that is sent): one part, with a filename or without, of UTF-8 text without NUL, at most **3 MB** (413 `diagnostics_too_large`; anything else 415 `diagnostics_type`). It is **not** one of the 5 files and not part of their 10 MB. Attached to the mail as `.txt` (`openvolley-diagnostics-<YYYYMMDD-HHMM>[-g<game>].txt`), with the body row `Diagnostics: attached (N lines, X KB): <name>`. Its content (summary, the open match, the timeline of the last two hours from the activity and interaction logs, errors with stacks) is redacted by the app (no PINs, tokens, emails, phone numbers, typed text) |
| `website` | honeypot: filled in, the answer is 200 and nothing is sent |
| `files` | 0-5 attachments, 10 MB together (body at most 14 MB: the files, the 3 MB diagnostics report and 1 MB of fields): PNG, JPEG, GIF, WebP, HEIC/HEIF, AVIF, PDF (by their first bytes), and UTF-8 text without NUL named `.txt`, `.log`, `.csv`, `.json` or `.ndjson` (JSON starting with `{` or `[`). The type comes from the bytes, never from the name or the client's Content-Type; a PNG named `x.txt` goes out as `x.txt.png` |

It sends ONE mail: From `MAIL_FROM`, To `CONTACT_EMAIL`, **Reply-To the user**, a plain-text body with the priority first and then every field and the diagnostics, the attachments with their checked types (the diagnostics report last).

**Priority** (`priorityOf`, the owner's scheme): **P1** a match running (`matchRunning=1`) or severity 1; else **P2** severity 2; else **P3** severity 3, a help question (`supportType=help`) or support without a severity; else **P4** (severity 4, feedback, a feature request). It is in the subject, in the header `X-OpenVolley-Priority: P1` (nodemailer writes the name `X-Openvolley-Priority`; header names are case-insensitive), and in the body's first line with its reason (`Priority: P1 – match running`, `P2 – severity 2`, `P3 – help question`, `P4 – feedback`, ...).

**Subject**: the priority, the area id and the type, never a word the user typed: FreeScout's auto reply can quote the subject to the Reply-To address, which nobody has verified. `[P1 – match running] [scoring] Support – Bug report` (" – match running" only with `matchRunning=1`), `[P1] [scoring] Support – Bug report` (severity 1), `[P2] [scoring] Support – Bug report`, `[P3] [connections] Support – Help / question`, `[P4] [home] Feedback`, `[P4] [other] Request`. The user gets no mail from the backend: FreeScout's auto reply of the mailbox is the acknowledgement. FreeScout makes the Reply-To address the customer of the new conversation (it prefers Reply-To over From for an incoming mail), so the agents' replies go to the user. The mail carries no `Auto-Submitted` / `Precedence` header, which FreeScout reads as an auto-responder (no auto reply then). From and To are fixed by the server, so the route relays to nobody.

Answers: 200 `{success: true}`; 400 `invalid_body` \| `invalid_type` \| `invalid_email` \| `missing_comments` \| `field_too_large` \| `too_many_parts` \| `too_many_files`; 413 `files_too_large` \| `diagnostics_too_large`; 415 `file_type` (with `file`) \| `diagnostics_type`; 429 (3 per minute per IP) \| 429 `rate_limited` (5 messages an hour per account, and per network, an IPv4 address or an IPv6 /56, for a sender that is not a trusted account); 503 `unavailable` (no SMTP settings) \| `busy` (30 mails per hour for all senders, so the form cannot use up the mailbox quota of the account mails: a sender that is not a trusted account, i.e. a confirmed address with a role, may use 15 of them, 20 for a P1 message, and the rest is kept for trusted accounts; or 10 requests already in flight, 8 for senders that are not trusted and 2 per address: each holds up to 14 MB of body in memory for up to 2 minutes, a body idle for 15 s gives up, and the next one is answered at once, its body drained and discarded; SEC-31); 502 `send_failed`. The mail's `Reply-To:` row and its `X-OpenVolley-Reply-To` header say whether the address is the signed-in account's own confirmed one (`verified`) or only typed into the form. Errors are `{success: false, code, error}`. The app offers to send the message by email (mailto) after a 5xx or without a connection. Logs name the type, area and priority, the number of attachments and whether diagnostics came, mask the address and never hold the message or the diagnostics. A request keeps its slot until it is answered, however it ends (answered, refused, timed out, the client gone). Tests: `tests/contact.test.js` (nodemailer `streamTransport`, nothing is sent) and `tests/contact.e2e.test.js` (server.js without mail settings).

### `GET /api/official-matches?federation=SV&league=1LD`

Fetch upcoming matches from Swiss VolleyManager iCal feeds. Cached for 5 minutes.

### `GET /api/official-matches/leagues`

List all available leagues across federations (SV, SVRZ).

## Auth module (`lib/auth.js`, self-hosted Postgres)

Replaces Supabase GoTrue behind `/api/auth/*` once the backend runs against its own Postgres (`DATABASE_URL`). Users stay in `auth.users` with their Supabase UUIDs and bcrypt hashes (`$2a$`/`$2b$`/`$2y$`), so old passwords keep working. Sessions are opaque 32-byte tokens; only `SHA-256(token)` is stored, in `auth.app_sessions`.

**Database.** `scripts/migrate/restore.sh` runs the whole bootstrap (see "Database bootstrap" below). By hand: run `db/002_app_sessions.sql` as the owner role after `000_prelude.sql` and before `roles.sql`. It is idempotent. It stops with a clear error if restored `auth.users` rows have emails that differ only in case, or if an index named `users_email_lower` exists that is not unique on `lower(email)`; sign-up depends on that unique index to detect concurrent duplicates.

**Endpoints** (all `POST /api/auth/<action>`, JSON in, `{data, error:{message, code}}` out):

| Action | Behaviour |
|---|---|
| `sign-in` `{email, password}` | 200 `{user, session:{access_token, token_type, expires_in, expires_at, user}}`; 400 `invalid_credentials`; 429 `account_locked` / `rate_limited` |
| `sign-up` `{email, password, metadata}` | Creates `auth.users` + `profiles` in one transaction (the `handle_new_user` mapping; client `roles` are dropped and the account gets **no role**: pending, see "Approved scorers"). 200 `{user}`, no session; 422 on duplicates or bad input |
| `get-user` `{access_token}` | 200 `{user, session:{expires_at, expires_in}}`; **401 `invalid_token`** when unknown, expired or revoked |
| `sign-out` `{access_token}` | Deletes the session; always 200 |
| `delete-account` `{access_token, password \| passkey}` | Needs the session **and a confirmation** (see `reauth`). Deletes the account's personal data (user, sessions, profile, user_matches, match_editors, backups, scoresheet owner entries) and keeps its matches with `created_by` NULL; see "Deleting an account". The admin path's rules in the same transaction (lib/accounts.js `selfDeleteIn`): 409 `OV_LAST_SUPER_ADMIN`, an `account.delete` audit entry with `self: true`. 503 and nothing deleted when the files cannot be removed |
| `profile` `{access_token}` | Read-only; `updates` is ignored |
| `update-user` | 501: the address is changed by an admin (PATCH /api/admin/accounts/:id); the profile shows it read-only |
| `reauth` `{access_token, password \| passkey}` | Confirms it is the account's owner: the password (`verifyPassword`, counted in the sign-in lockout) or `passkey` `{challengeId, response}` (an answer to `passkey/login-options` with a key **of this account**). The session counts as confirmed for 5 minutes (`REAUTH_FRESH_MS`, in this process). `delete-account`, `passkey/delete` and `sign-out-everywhere` with `remove_passkeys` take the same fields inline, or use that window; without either: 403 `reauth_required`; 401 `invalid_password`, 429 `account_locked`, 401 `passkey_unknown`/`passkey_invalid`. 200 `{fresh_until}` |
| `change-password` `{access_token, password, new_password}` | The current password, then the new one as a reset sets it: **every** session and passkey of the account go; this device gets a new session (200 like `sign-in`). 400 `password_required`, 401 `invalid_password`, 422 `weak_password`, 429 `account_locked`; audit `account.password_changed` |
| `session/list` `{access_token}` | Where the account is signed in: `{sessions:[{id, created_at, last_seen_at, expires_at, current}]}` (`id`: a short digest, no device is recorded) |
| `sign-out-everywhere` `{access_token, remove_passkeys?, password \| passkey}` | Every other session ends (this one stays); with `remove_passkeys: true` (confirmed, see `reauth`) every passkey goes too, so a lost or shared device that holds one cannot sign straight back in. 200 `{revoked_sessions, removed_passkeys}`; audit `account.signed_out_everywhere` |
| `reset-password` `{email, lang}` | With account emails: always 200 `{requested: true}` for a valid address, known or not (no enumeration; the lookup and the mail happen after the answer); 422 `email_address_invalid`; 429 per client / per address. Without: 503 `reset_unavailable` "temporarily unavailable. Contact CONTACT_EMAIL" |
| `reset-password/confirm` `{token, password, lang, keep?}` | Sets the password (policy as at sign-up), marks the address confirmed, revokes **all** sessions, spends the link and every other open reset link, mails a "password changed" notice. When the address was not confirmed yet (a sign-up, maybe with someone else's address), only what `keep` `{name, licence, requests: [id]}` keeps of the sign-up's details stays (none without `keep`, so an older page keeps nothing), in the same transaction, and the approvers are told then (audit `account.email_confirmed`). 200 `{password_updated: true}`; 400 `invalid_link` (unknown, used, superseded or expired); 422 `weak_password` (the link stays valid) |
| `reset-password/details` `{token}` | What the sign-up of a not yet confirmed address gave, for the link's page to keep or drop: 200 `{signup_details: null \| {first_name, last_name, license_number, requests: [{id, kind, club_id, club_name, team_id, team_name}]}}` (null for a confirmed address or nothing given); 400 `invalid_link`. Spends nothing; per-client budget of the links |
| `confirm-email` `{token, password?}` | 200 `{confirmed: true, already_confirmed}` (a spent link of an address confirmed by now is not an error); 400 `invalid_link`. For an account made with a link and confirmed **without** its password (the clicker was not shown to be the one who signed up), whoever signed up loses the account (password, sessions, passkeys go) and the answer carries `set_password_token` (a reset token: the clicker chooses a password). The address is confirmed with that password (`reset-password/confirm`), whose page shows the sign-up's name, licence number and requests (`reset-password/details`) for the clicker to keep or drop; the approvers are told then. Until then the address stays unconfirmed, so nothing of it can be approved |
| `resend-confirmation` `{access_token, lang}` | A fresh 24-hour link for the signed-in, unconfirmed account (older ones spent). 200 `{sent}` / `{already_confirmed: true}`; 503 `confirm_unavailable` without account emails or when the send fails |
| `passkey/login-options` `{}` | Sign-in with a passkey, step 1: `{challengeId, options}` (WebAuthn request options, RP `openvolley.app`, no allow-list: the device offers its keys). 60 per 5 min per IP; 503 `passkeys_unavailable` without `auth.passkeys` |
| `passkey/login` `{challengeId, response}` | Step 2: the device's answer. 200 like `sign-in` (a session for the account the key is filed under); 401 `passkey_unknown` (removed, or a new password set since), 401 `passkey_invalid`, 400 `passkey_expired` (challenge unknown, used or older than 3 min) |
| `passkey/register-options` `{access_token, password}` | Setting one up needs the session **and the password** (`verifyPassword`, counted in the sign-in lockout), so a stolen session cannot add its own key. `{challengeId, options}`; 400 `password_required`, 401 `invalid_password`, 429 `account_locked`, 400 `passkey_limit` (10 per account). An admin with `ADMIN_PASSKEY_REQUIRED` also needs a session proven with a passkey (403 `passkey_proof_required`) or the `code` mailed by `passkey/setup-code` |
| `passkey/register` `{access_token, challengeId, response, lang, app}` | Files the public key (`auth.passkeys`, db/022), mails the account "a passkey was added" (`passkey_added`, links nothing). 200 `{passkey:{id, label, created_at, last_used_at}}`; 409 `passkey_duplicate`; 5 set-ups per account per hour |
| `passkey/list` `{access_token}` | The account's keys: `{passkeys:[{id, label, created_at, last_used_at, credential_id}]}` |
| `passkey/delete` `{access_token, id, password \| passkey}` | Removes one of the account's own keys (confirmed, see `reauth`) and ends every **other** session of the account: a session records no key, so the removed device's session goes with the rest. 200 `{removed: true, revoked_sessions}`; 404 otherwise |

Sessions last 30 days, slide forward when fewer than 15 days remain, and never live past `created_at + 90 days`. A database failure is a **503** `auth_unavailable`, never a 401, so clients keep their session.

**Protected routes** call `await auth.requireUser(req, res)` (writes the 401/503 itself) or `await auth.verifyToken(req)` (returns the user or `null`, throws on database errors).

**Limits** (in-memory, per process): sign-in 60/min per IP, 10 per 15 min per email, 5/s for all sign-ins together, and a lock for 15 min after 10 failures per email (attempts still being checked count towards it, so parallel requests cannot overshoot); sign-up 5/hour per IP, 3/hour per mailbox (plus-tags removed), 300 created accounts/hour in total; session checks 300/min per IP. Per-IP buckets key IPv6 clients on their /64 (`ipBucketKey`), so pass the raw client IP. Override with `createAuth({ limits, lockout, ipKey })`.

**Account-wide ceiling** (db/057 `auth.sign_in_failures`, survives a restart): every failed sign-in counts for its address, known or not (the table holds a SHA-256 of the address, no IP). Past 100 within 24 h a source that signed in to the account before (with its password or a passkey) or opened one of its reset or confirmation links (it holds the mailbox; 2611 review SIGNIN-CEILING-OWNER-LOCKOUT) still gets in as usual, also after a restart (db/057 `auth.sign_in_sources`: at most 20 per address, HMACs keyed with a key derived from `OV_PIN_SECRET`, no address and no IP; gone with the account or after 60 days); all other sources of that address together get one try per minute, doubling with each further 100 failures, at most one an hour (429 `account_locked` with `Retry-After` meanwhile; `accountCeiling.slots: 'lane'`, `OV_SIGN_IN_CEILING_SLOTS=lane`, gives each client lane its own try instead: the owner's choice, the deploy README's checklist). A try taken by a sign-in whose password was never checked (503 `auth_busy`) goes back. The account is mailed (`sign_in_attempts`, links nothing) and the admins told (`onSignInAttack`, the error tracker) once per window. A new password and the account's deletion clear the row; the hourly session sweep removes rows past their window. Without the table (or its grant) the in-memory counters work as before. `createAuth({ accountCeiling: { maxFailures, windowMs, newSourceIntervalMs, maxIntervalMs, slots }, signInSourceSecret })`, `null` turns it off.

**CPU guard.** bcryptjs runs in worker threads (`lib/bcryptPool.js`, `OV_BCRYPT_WORKERS`, default 1; 0 = on the main event loop, which also serves the live-scoring relay, as before; the bundled hall server always runs it there). The bcrypt gate is fair between clients (`createFairGate`): at most one operation per worker thread (2 on the main thread), one per client lane (`ipLaneKey`: an IPv6 /48, an IPv4 address), the lane served least recently first and a source that signed in to the account before ahead of the rest, but at most one such job waiting per lane and per account, and a lane or account at most once per `bcryptPriorityGapMs` (5 s; any further one waits as a normal job), so correct sign-ins to an attacker's own accounts cannot keep everyone else waiting; up to `bcryptMaxQueue` (16) wait at most `bcryptMaxWaitMs` (3 s), a newcomer from a lane with fewer waiting takes the place of the longest lane's newest job, or of a job whose lane was served more recently than its own. Beyond that, and when the global sign-in bucket is empty, the answer is **503 `auth_busy`** with `Retry-After`. When sign-ins keep being turned away for 30 s the error tracker gets one alert (`onGateSaturated`, every 15 min at most). Existing sessions are unaffected.

**Unconfirmed emails.** Users whose `email_confirmed_at` is NULL (possible in a Supabase import) cannot sign in, as under GoTrue. The owner can confirm one with `set-password.mjs <email> --confirm-email`, and a reset link confirms it too; `createAuth({ requireConfirmedEmail: false })` turns the check off. **Exception:** accounts this server created with a confirmation link (`raw_app_meta_data.ov_email_confirmation = 'link'`) may sign in while unconfirmed. Decision (2026-10): blocking them would only add friction, because a new account is pending anyway until an admin approves it (no official scoring), the profile and the admin Accounts list show "email not confirmed", and whoever owns the mailbox can take the account over with a reset link at any time.

### Account emails (`lib/mailer.js`, `db/010_auth_tokens.sql`)

Password-reset links, confirmation links for new accounts and the "your password was changed" notice, over SMTP with nodemailer (pooled, 10 s connect / 20 s socket timeouts, TLS 1.2+, certificates verified; port 465 implicit TLS, otherwise STARTTLS is required). Plain text plus a minimal HTML part in en/de/fr/it (the request's `lang`, else `Accept-Language`, else English; `de-CH` -> `de`); no tracking, no remote images, one link. The server logs once at start whether they are on (`[Mail] account emails on: ...` / `off (<reason>)`); recipients are logged masked (`an***@example.ch`), links never, and a failed send as its error code, SMTP reply code and message with every address in it masked (an SMTP rejection quotes the recipient).

- **Volume** (per process, one-hour windows): two budgets of 50 mails each, `account` (reset, password changed) and `confirm` (confirmation links), so a burst of sign-ups can delay confirmations but never stops password reset; and at most 5 reset + confirmation mails per delivered inbox (`inboxKey`: plus-tags removed, Gmail dots ignored, `googlemail.com` = `gmail.com`), so one inbox cannot be flooded through spellings of its address. A mail over a limit is dropped and logged (`[mail] hourly ... budget ... used up` / `... mails per hour to one inbox reached`); the answer does not change. The counters (`used`, `dropped`, `exhausted`, `inboxDropped`, `failed`, no addresses) are in the internal `/health` body under `mail`; a used-up budget does not make the server unhealthy.
- **Scoresheet mails** (`lib/finalMail.js`, db/021 + db/040): the final scoresheets have their own budget (`scoresheet`, 300 an hour, `MAIL_BUDGET_FINAL`) and so have the test scoresheets scorers send themselves (`scoresheet_test`, 50, `MAIL_BUDGET_TEST`, and 5 per inbox), so test mails cannot use up the real ones; the sizes come from the environment (`budgetsFromEnv`; a value that is not a whole number above 0 keeps the default and logs a warning at start). A final scoresheet the budget holds back is not dropped: its close is deferred and the sweep sends it later to the addresses it missed (`match_final_mails.outcome` `deferred`, never `sent`); failed sends are tried again for about 3 hours and then recorded as `failed` / `partial`. The notices of a missing PDF and of an admin reopen go on the `notify` budget. A test mail goes only to an account that may score, at its confirmed address (403 `OV_SCORER_REQUIRED`, 409 `OV_EMAIL_UNCONFIRMED`), with a fixed subject (the caller's text in the body only). An address typed in the match setup that belongs to no confirmed account (nor is a club's contact) gets the official mail and the PDF with a fixed text, without the technical remarks, and the sweep mails at most 40 such addresses per closing account and day (an admin's closes are not capped; SEC-11); a close's typed addresses over that wait for the closing account's next day (its round stays `deferred`, the others get the mail at once, up to 7 days after the close; 2611 review, SR-2). The switch's `changed_at` moves only when it goes from off to on, and a close already on its way is finished whatever the switch did since (SEC-12).
- **Mails a scorer asks for** (`sendUser`: the game PIN and the match information, `POST /api/match/send-pin` and `/send-info`): rendered by server.js, plain text from `MAIL_FROM`, to the account's own confirmed address only. Their own budget (`user`, 100 an hour, `MAIL_BUDGET_USER`) and at most 5 an hour per delivered inbox (`inboxKey`), counted apart from the reset and confirmation mails, so asking for a PIN never uses up the inbox's password resets. Over a limit the route answers 429 `OV_MAIL_LIMIT` (the address is the caller's own: nothing to hide, and a silent "sent" would leave the scorer waiting for a PIN). Without SMTP they go over Resend (`RESEND_API_KEY`). (Until 23.11.2026 they went over Resend only, so production, which has no key, answered every one 503.)
- **Sign-in attempts notice**: the mail to an account whose address is past its ceiling of failed sign-ins (`sign_in_attempts`, once per 24 h window) has a budget of its own (`sign_in`, 50 an hour, `MAIL_BUDGET_SIGN_IN`): a guesser who knows many addresses could use up the `account` budget with these notices, and every password reset of that hour went without its mail (2611 review, SIGNIN-NOTICE-SHARES-RESET-BUDGET).
- **Sign-up notices**: A sign-up notice mails the admins and only the managers of the club of the sign-up's first part (at most 5, 3 sign-ups per club and day, 30 manager mails an hour; the others see it in the bell), and self-chosen names in these mails are letters, spaces, hyphens and apostrophes only (SEC-34).

- **Brands**: `sign-up`, `reset-password`, `reset-password/confirm` and `resend-confirmation` take an optional `app` (`'beach'` = OpenBeach; anything else or nothing = OpenVolley, as before). It chooses the sender (`MAIL_FROM` / `MAIL_FROM_BEACH`), the name in the texts and the link host (`MANAGER_URL` / `MANAGER_URL_BEACH`), never a URL from the client (`redirectTo` stays ignored). The OpenBeach reset and password-changed mails add "This changes the password of your account for OpenVolley and OpenBeach" (one login). On `sign-up`, a given `app` also records the account's first membership (`auth.app_memberships`, `joined_via = 'signup'`); without one no row is written and the account counts as indoor (docs/app-separation-spec.md). `app` grants no role. Budgets and inbox caps are shared by both brands. The tokens work on either manager (one backend).
- **Links**: `MANAGER_URL/#reset?token=<43 chars>&lang=de` and `#confirm?token=...` (the token sits in the fragment, so it reaches no server log; the manager page removes it from the address bar at once). 32 random bytes; only `SHA-256(token)` is stored in `auth.app_tokens` (`purpose` reset|confirm, `user_id`, `expires_at`, `used_at`). Reset: 60 minutes, single use; a new request and every password change (also `set-password.mjs`) spend all open reset links of the account. Confirm: 24 hours, single use, a new one replaces the older ones. Rows go with the account (FK cascade) and are swept hourly a week after they were used or expired.
- **No enumeration by reset**: `reset-password` answers a valid address with the same status, headers and body whether or not an account exists, is not blocked, or the mail fails; the work runs after the answer. With mail on, sign-up of a registered address answers as for a new one and mails the owner a reset link instead (without mail: 422 `user_already_exists`). A new account may still sign in before it confirms, so sign-up followed by sign-in can tell; the sign-up limits below bound that probing. `confirm-email` takes the sign-up `password`: without it the confirmation keeps no password, session or passkey of whoever signed up and answers `set_password_token` (a reset token) for the clicker.
- **Unconfirmed accounts get no role**: an account created with a confirmation link may sign in at once (test matches, profile), but an approval of its sign-up requests and an admin's role grant answer 409 `OV_EMAIL_UNCONFIRMED` until the address is confirmed (by the confirmation link, or by a reset link, which proves the mailbox too). So nobody becomes a scorer, referee or competition manager under an address they never proved. Removing roles stays possible. If the mails are switched off while such accounts are still unconfirmed, `scripts/set-password.mjs <email> --confirm-email` confirms one by hand (with a new password, which the owner then hands over; it also signs the account out everywhere).
- **Limits**: reset 10/hour per IP (/64), 3/hour per delivered inbox (`inboxKey`), counted for unknown addresses too; redeeming links (`reset-password/confirm`, `confirm-email`) 30 per 15 min per IP; `resend-confirmation` 3/hour per account and 10/hour per IP.
- **Audit log** (when `public.audit_log` exists): `account.password_reset_requested` (existing accounts only; never visible in an API answer), `account.password_reset`, `account.email_confirmed`.
- **Turned off** (no `SMTP_HOST`/`SMTP_PASS`, or `auth.app_tokens` missing): reset answers 503 `reset_unavailable` as before, sign-up confirms at once, `resend-confirmation` answers 503 `confirm_unavailable`. Links already sent stay redeemable while the table exists.
- `/api/match/send-info` and `/send-pin` use these SMTP settings (above); Resend only without them. The support form (`/api/contact`) uses them too, without that switch: its only recipient is `CONTACT_EMAIL`. **Amazon SES instead of SMTP:** with `SES_REGION`, `SES_ACCESS_KEY_ID` and `SES_SECRET_ACCESS_KEY` set, every mail of `lib/mailer.js` goes through the SES v2 HTTPS API (`sesTransport`: nodemailer builds the message, the request is signed with AWS Signature Version 4, no SDK), and `SMTP_*` is used by the support form only. A support mail that account does not take (its daily quota, an outage) then goes through SES instead, with a `[Contact]` warning; the startup lines `[Mail]` and `[Contact]` name both routes.
- **Tests**: `tests/mailer.test.js` (templates, settings, real SMTP sessions over implicit TLS and STARTTLS against `tests/helpers/fakeSmtp.js`, an `smtp-server` sink with a throwaway certificate), `tests/emailAuth.pg.test.js` (the flows against Postgres), `tests/emailAuth.e2e.test.js` (server.js end to end, links followed out of the captured mails). Never against a real mailbox.
- **Operations**: deploy/RUNBOOK-hetzner.md, "Account emails (SMTP)".

**Passkeys** (lib/passkeys.js, db/022, since 2026-11-02): sign-in with the device's fingerprint, face or PIN, as an extra way into an account that has a password. One relying party, `openvolley.app` (`WEBAUTHN_RP_ID`), so a key set up on any OpenVolley or OpenBeach site works on all of them; a page may run a ceremony only from the app's own sites: the exact https origins of lib/cors.js `ALLOWED_ORIGINS` under the RP ID, never any other host under openvolley.app (support desk, downloads, dev builds, other apps); `WEBAUTHN_ORIGINS` (comma list, deploy/compose.yaml passes it) replaces the list, e.g. for a local test. The installed apps (Capacitor `https://localhost`, Tauri, Electron) cannot hold a web passkey and keep the password; the frontend hides every passkey control there. A new password (`setPassword`: the reset link, the owner CLI) deletes the account's keys with its sessions; account deletion cascades. Challenges live in the process (single use, 3 min, at most 5000). Keys are ES256, EdDSA or RS256: ML-DSA stays off until Proton Pass can sign with the ML-DSA keys it makes (ProtonMail/WebClients#565). Without `auth.passkeys` every passkey action answers 503 and nothing else changes.

**Contact address** in the reset-password message: `contactEmail` option, else `CONTACT_EMAIL`, else the same fallback as server.js.

**Owner CLI.** Set a password and revoke all sessions (the password comes from a hidden prompt, or from stdin when piped, never from argv):

```bash
DATABASE_URL=postgres://ov_owner@.../openvolley node scripts/set-password.mjs someone@example.com
node scripts/set-password.mjs someone@example.com --generate     # prints a random password once
node scripts/set-password.mjs someone@example.com --revoke-only  # sign out everywhere: sessions and passkeys
node scripts/set-password.mjs someone@example.com --revoke-only --keep-passkeys  # sessions only
node scripts/set-password.mjs someone@example.com --confirm-email  # also mark the email confirmed
```

**Tests.** `npm test` runs the unit tests; the Postgres suite in `tests/auth.test.js` skips unless `PG_TEST_URL` is set. It creates and drops its own database, so the URL needs a role that may `CREATE DATABASE`:

```bash
docker run -d --rm --name ov-test-auth -e POSTGRES_PASSWORD=test -p 127.0.0.1:0:5432 postgres:17-alpine
PORT=$(docker port ov-test-auth 5432/tcp | head -1 | cut -d: -f2)
PG_TEST_URL=postgres://postgres:test@127.0.0.1:$PORT/postgres npm test
docker stop ov-test-auth
```

`tests/fixtures/synthetic_schema.sql` stands in for the real Supabase dump. With `PG_TEST_TEMPLATE=<database>` (same server as `PG_TEST_URL`, nothing connected to it) every suite copies that database instead, and `tests/vmSync.pg.test.js` then runs the sync as a member of the restored `ov_app`. **Only in a rehearsal or throwaway container, never on the production cluster**: the suites create cluster-wide login roles with fixed passwords, add `pgcrypto`, copy the template's users and hashes into scratch databases, and need the template idle. The helper refuses a template whose comment does not end in `(rehearsal, scrubbed)`, which `restore.sh --scrub-except` sets (`PG_TEST_TEMPLATE_UNSCRUBBED=1` overrides it for a template built from synthetic data). Against the production schema 13 tests fail on purpose-built fixture shortcuts, not on the schema: they insert sets/events/live states without the columns production declares `NOT NULL` (`sets.index`, `events.set_index/type/payload`, `match_live_state.match_id`), expect the synthetic `matches.sport_type` default `'indoor'` (production has none), or add `auth.users.deleted_at/banned_until`, which the real table already has.

## Database bootstrap (self-hosted Postgres)

Files in `db/`, all run as `ov_owner` (the cluster superuser, `docker exec` only):

| File | When | What |
|---|---|---|
| `000_prelude.sql` | fresh database, before `pg_restore` | UTC, database owner, `auth` schema, `auth.users` (Supabase columns incl. `banned_until`/`deleted_at`), `users_email_lower`, staging table `auth.users_import`. No extensions and no Supabase roles are needed (checked against the production schema). |
| `001_post_restore.sql` | once, after `pg_restore` | drops RLS/policy remnants, moves `auth.users_import` into `auth.users` (lower-cased emails, stops on case duplicates), re-creates the 4 FKs to `auth.users` after an orphan check (`created_by`/`claimed_by` of `beach_competition_matches` now `ON DELETE SET NULL`, so delete-account works) |
| `002_app_sessions.sql` | after 001 | `auth.app_sessions` |
| `003_svrz_games_local_time.sql` | after 002 | one-off: `svrz_games.date/time` in Zurich time, closes stuck `svrz_sync_log` rows (vm-sync port) |
| `004_live_state_best_of.sql` | after 003 | `match_live_state.best_of` (written by the scoreboard, missing on Supabase) |
| `005_match_ownership.sql` | after 004 | `matches.created_by` (FK `auth.users`, `ON DELETE SET NULL`) and `match_editors` (see "Security model"). Existing rows stay without an owner. Without it every guarded write answers 503 `OV_OWNERSHIP_UNAVAILABLE` (retryable), never an unguarded write. |
| `006_matches_updated_at.sql` | after 005 | `BEFORE UPDATE` trigger: `matches.updated_at` (and `sets.updated_at` when the column exists) = `now()` on every update. Idempotent; the trigger function is `SECURITY INVOKER`, so `ov_app` needs no EXECUTE grant. Not on `match_live_state` (the realtime hub orders it by the scorer's `updated_at`). Without it, updates through `/api/db` still get a fresh `updated_at` (`lib/pgQuery.js` drops the client's value; the column keeps its old value only for writes that bypass the API). |
| `007_scorer_accounts.sql` | after 006 | Approved scorers (`profiles.roles` default `'{}'`; existing roles untouched), `matches.closed_at/closed_by/official_game_exempt`, the official-game index (duplicates exempted and reported with NOTICEs), the closed-match triggers (existing non-test `approved`/`final` matches become closed), `audit_log`, `invite_codes`/`invite_redemptions`, and the saved-team tables. One transaction, idempotent; trigger functions need no EXECUTE for `ov_app`. Read its NOTICEs on production (duplicates) and check them in the admin page. |
| `008_live_state_tto.sql` | after 007 | `match_live_state.tto_active` / `tto_started_at` (openbeach's technical timeout, missing on Supabase; without them every beach live-state write fails). Idempotent. |
| `009_beach_saved_teams.sql` | after 008 | `competitions.sport`, season per sport, `competition_players.country`. Idempotent, no grants. Deploy order: 009, `roles.sql`, then the new backend, then the frontends (`../docs/beach-saved-teams-deploy.md`). |
| `010_auth_tokens.sql` | after 009 | `auth.app_tokens`: the one-time reset / confirmation links ("Account emails"), SHA-256 only, FK cascade to `auth.users`. Idempotent, new table only; grants itself to `ov_app` when the role exists, and `roles.sql` grants it too. Without it reset answers 503 even with SMTP configured. |
| `011_account_approvals.sql` | after 010 | `auth.approval_pins` and `public.match_approvals` ("Approval PINs"), the closed-match lock, the append-only rule (SQLSTATE `OVA01`) and the void-on-reopen trigger on `matches`. Idempotent, new objects only; grants itself to `ov_app` when the role exists, and `roles.sql` grants `auth.approval_pins` too. Safe under the running backend. |
| `012_app_memberships.sql` | after 011 | OpenVolley / OpenBeach separation: `auth.app_memberships` (backfill: every existing account becomes an indoor member, nobody gets beach), `invite_codes.sport`, `audit_log.app` (NULL = indoor), the sport lock on `matches.sport_type` (SQLSTATE `OVS01`), and db/007's close entry and db/011's void entry with the match's app. Idempotent; grants itself to `ov_app` when the role exists, `roles.sql` covers it too (`../docs/app-separation-spec.md`). |
| `013_beach_official_index.sql` | after 012 | The official-game index without beach rows: beach game numbers restart with every tournament (uniqueness per tournament in 014). Indoor keeps the same key. Idempotent; `lib/officialGame.js` answers "free" for beach from this backend on (`../docs/beach-tournaments-spec.md`). |
| `014_beach_tournaments.sql` | after 013 | OpenBeach tournaments: `beach_tournaments`, `beach_tournament_managers`, `beach_courts`, `beach_draws`, `beach_entries`, `beach_pools`/`beach_pool_members`, `beach_tmatches`, and `matches.tournament_match_id` (unique, beach only, server-only). None on the `/api/db` allowlist. Idempotent; grants itself to `ov_app` when the role exists, `roles.sql` covers it too. |
| `roles.sql` | after **every** restore or migration | `ov_app` (backend login): DML on every public table (incl. `svrz_games`/`svrz_sync_log`, written by the in-backend vm-sync; SELECT only on `redacted_people`, db/052; the logs append-only), sequences USAGE/SELECT, `auth.users` SELECT/INSERT/DELETE + UPDATE of 4 columns, `auth.app_sessions` DML, `auth.app_tokens` DML (when 010 ran), `auth.approval_pins` DML (when 011 ran), `auth.app_memberships` SELECT/INSERT/DELETE (when 012 ran), no DDL/TEMP/function EXECUTE, `statement_timeout=10s`; default privileges for future tables; ownership back to `ov_owner`. Password from psql variable `ov_app_pw` (unchanged when not set). |

**A database already running** gets a new `db/NNN_*.sql` file by hand, in number order, as `ov_owner`, then `roles.sql` (RUNBOOK-hetzner.md, "Apply a new db migration"). `restore.sh` only picks the files up on a restore. For `006`:

```bash
lenovo$ sudo docker compose --project-directory /opt/openvolley exec -T ov-postgres psql -U ov_owner -d openvolley -v ON_ERROR_STOP=1 \
          < escoresheet/backend/db/006_matches_updated_at.sql
lenovo$ sudo /opt/openvolley/apply-roles.sh < escoresheet/backend/db/roles.sql
```

`scripts/migrate/restore.sh [--force] [--expect-counts FILE] [--env-file FILE] [--db-user U] [--scrub-except EMAIL] <container> <export-dir>` loads the Phase-0 export (`public.dump`, `auth_users.csv`) through all of the above (every `db/NNN_*.sql` from 003 on, in order; two files with the same number stop it) with a filtered `pg_restore` list, then verifies (row counts, per table against `--expect-counts` when given, users vs CSV, FKs incl. `match_live_state_match_id_fkey_cascade`, no RLS, sequences, ownership, `ov_app` grants and TCP login). A restore list that leaves out a table's data is refused (`--allow-missing-data` overrides). It replaces the target database only when that is empty or left over from an unfinished run the app never used; otherwise it refuses unless `--force`, which renames the old database to `<db>_pre_restore_<UTC>` instead of dropping it. `--print-toc` shows the restore list. `--help` has the details.

```bash
# local rehearsal (a postgres:17 container with the default superuser)
OV_REHEARSAL_PW=... scripts/migrate/restore.sh --db-user postgres --scrub-except owner@example.com ov-rehearsal /dev/shm/ov-export/2026-10-05
# server (RUNBOOK-hetzner.md step 8), with the SQL files and restore.sh copied into the import directory
bash /data/openvolley/pg/import/restore.sh --env-file /opt/openvolley/.env \
  "$(docker compose -f /opt/openvolley/compose.yaml ps -q ov-postgres)" /data/openvolley/pg/import
```

## WebSocket Protocol

### Client to Server

#### Join Match

```json
{
  "type": "join_match",
  "matchId": "abc123",
  "role": "scoreboard|referee|bench",
  "team": "home|away"
}
```

#### Sync Match Data (Scoreboard)

```json
{
  "type": "sync-match-data",
  "matchId": "abc123",
  "match": {},
  "homeTeam": {},
  "awayTeam": {},
  "homePlayers": [],
  "awayPlayers": [],
  "sets": [],
  "events": []
}
```

#### Match Action (Scoreboard)

```json
{
  "type": "match-action",
  "matchId": "abc123",
  "action": "timeout|substitution|...",
  "actionData": {}
}
```

#### Subscribe to Match (Referee/Bench/Livescore)

```json
{
  "type": "subscribe-match",
  "matchId": "abc123",
  "device": "referee|bench|livescore",
  "pin": "123456",
  "token": "v1.…"
}
```

`pin` / `token` are optional: without one that grants the match the socket gets
the public summary and no match actions (see "Security model").

#### Leave Match

```json
{ "type": "leave_match" }
```

#### Ping (Heartbeat)

```json
{ "type": "ping" }
```

#### Clear / Delete Matches

```json
{ "type": "clear-all-matches", "keepMatchId": "abc123" }
```

```json
{ "type": "delete-match", "matchId": "abc123" }
```

### Server to Client

#### Connection Confirmed

```json
{
  "type": "connected",
  "clientId": "xyz789",
  "mode": "local|cloud",
  "timestamp": "2025-01-01T12:00:00Z"
}
```

#### Joined Match

```json
{
  "type": "joined_match",
  "matchId": "abc123",
  "role": "referee",
  "roomSize": 2
}
```

#### Match Data Update

```json
{
  "type": "match-data-update",
  "matchId": "abc123",
  "match": {},
  "homeTeam": {},
  "awayTeam": {},
  "homePlayers": [],
  "awayPlayers": [],
  "sets": [],
  "events": [],
  "timestamp": "2025-01-01T12:00:00Z"
}
```

#### Match Action Broadcast

```json
{
  "type": "match-action",
  "matchId": "abc123",
  "action": "timeout",
  "data": {},
  "timestamp": "2025-01-01T12:00:00Z",
  "from": "client123"
}
```

#### Client Joined/Left

```json
{
  "type": "client_joined|client_left",
  "clientId": "xyz789",
  "role": "referee",
  "roomSize": 3
}
```

#### Error

```json
{
  "type": "error",
  "message": "Error description"
}
```

#### Pong (Heartbeat Response)

```json
{
  "type": "pong",
  "timestamp": 1234567890
}
```

### Live sockets (`?purpose=live`, realtime database changes)

Replacement for Supabase Realtime, implemented in `lib/realtimeHub.js` (server)
and `frontend/src/lib/relayRealtime.js` (supabase-js style client). A socket
opened with `?purpose=live` is a separate pool (500 per IP, 3000 in total by
default) and may only send these three message types; anything else closes it
with 1008, a binary frame with 1003.

Live sockets are upgraded by the hub's own `WebSocketServer({ noServer: true,
maxPayload: 16384, perMessageDeflate: false })` (`hub.handleUpgrade`), not by the
role-socket server (10 MB frames, deflate). `ws` therefore refuses a frame above
16 KB while parsing it (close 1009) and no compression is negotiated, so an
anonymous client cannot make the server buffer or inflate megabytes per socket.
server.js must route upgrades itself (role wss as `noServer: true`):

```js
server.on('upgrade', (req, socket, head) => {
  if (isLiveRequest(req)) return realtimeHub.handleUpgrade(req, socket, head, { ip: getClientIp(req) })
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
})
```

```jsonc
// client -> server
{ "type": "subscribe-db", "id": "7:livescore-all-games",
  "subs": [{ "table": "match_live_state", "event": "*", "column": "sport_type", "value": "indoor" }] }
{ "type": "unsubscribe-db", "id": "7:livescore-all-games" }
{ "type": "ping" }

// server -> client
{ "type": "connected", "mode": "live", "protocol": 1 }
{ "type": "subscribe-db-ack", "id": "7:livescore-all-games" }
{ "type": "subscribe-db-error", "id": "...", "code": "invalid_sub", "message": "..." }
{ "type": "db-change", "id": "7:livescore-all-games", "schema": "public",
  "table": "match_live_state", "eventType": "UPDATE", "new": { ... }, "old": {},
  "commit_timestamp": "2026-10-05T12:00:00.000Z" }
{ "type": "pong", "timestamp": 1234567890 }
```

- Tables: `matches`, `sets`, `events`, `match_live_state`. Filter columns:
  `match_id`, `external_id`, `sport_type` (equality only). Both lists are hub
  options. At most 10 channels per socket and 10 subs per channel.
- A row is sent once per socket. When several channels of that socket match,
  `db-change` carries `ids: [...]` (all of them; `id` is the first).
- The `connected` hello with `mode: "live"` is the capability flag: the client
  treats any other first frame (LAN relays answer `mode: "local"`) as "no
  realtime here" and stops trying that URL.
- Changes are published by the server after successful `/api/db` writes and
  for accepted `live-state-update` relay messages. Rows pass through
  `lib/secrets.js` `redactSecrets` (the same function `/api/db` uses) before
  filters are evaluated, so PIN columns are never sent and cannot be used as
  filters.
- Write-through needs the written rows: `RETURNING *` (pgQuery) and, for
  upserts, `(xmax = 0) AS __inserted` so INSERT and UPDATE can be told apart.
  supabase-js writes without `.select()` return no rows and publish nothing;
  with `.select()` every upsert is published as UPDATE.
- `match_live_state` is ordered by `updated_at` per `match_id`: a row strictly
  older than the newest one published is dropped, so the HTTP copy and the
  relay copy of the same point cannot roll the score back.
- A `matches` DELETE also publishes a `match_live_state` DELETE with
  `old = { match_id, sport_type }`, because the database cascade is not
  returned by `RETURNING`.
- `live-state-update` messages: `matchId` is the relay room key (the
  scoreboard's local Dexie id), never a database key. The relay takes the
  scoreboard's last `sync-match-data` match for that room and resolves it the
  way Scoreboard.jsx does (UUID `externalId` -> `matches.id`, else `seed_key`
  -> `matches.external_id`; no seed key -> refused). Only the socket that
  currently owns the synced match may publish. This is NOT authentication:
  anyone can still become the scoreboard of an unowned match until owner/PIN
  binding lands.
- The server pings every socket every 30 s and terminates sockets that do not
  answer (Cloudflare drops idle WebSockets after 100 s). Sockets with more than
  256 KB unsent are terminated when the next change is published.

Tests: `npm test` runs `tests/realtimeHub.test.js` with real `ws` sockets on a
random port; it needs no database.

## Monitoring

### Local

Server logs to console with prefixed icons for easy scanning:

- `[API]` -- HTTP endpoint activity
- `[iCal]` -- Official match feed fetches
- `[Email]` / `[Contact]` -- Email operations
- `[CORS]` -- Origin validation

## Hosting

Deployed on Infomaniak at `https://backend.openvolley.app`.

## Troubleshooting

### Connection refused

- Check firewall settings and ensure port 8080 is open
- Verify the server is running (`curl http://localhost:8080/health`)

### WebSocket connection fails

- Use `ws://` for HTTP, `wss://` for HTTPS
- Production requires `wss://`
- Local dev uses `ws://`

### CORS errors

- Check browser DevTools for the blocked origin
- Both modes follow the "Origin rule": the exact sites and native shells of
  `lib/cors.js`, `PUBLIC_ORIGINS`, the server's own pages, and (venue relay
  only) pages of the hall's network. A new site (or a dev build) goes into
  `PUBLIC_ORIGINS` or the list
- An API write answering 403 `OV_ORIGIN_REFUSED` or 415
  `OV_UNSUPPORTED_MEDIA_TYPE`: the page's origin is not trusted, or the body
  is not sent as `application/json`

### Deployment fails

1. Check logs in your Infomaniak hosting dashboard
2. Verify `package.json` exists in backend folder
3. Ensure environment variables are set correctly

## Postgres data layer (`lib/pgQuery.js`, `lib/matchRestore.js`)

Replacement for the Supabase/PostgREST calls behind `/api/db`, used when
`DATABASE_URL` is set (wired into `server.js`). Both modules are plain
ESM with no side effects at import time. The catalog is read lazily from
`information_schema` on first use and retried with backoff while the database
is down.

- `createPgQuery(options)` returns `{ runQuery, execute, withTransaction, ensureCatalog, catalogStatus, ping, close, ... }`.
  `runQuery({table, action, params}, opts)` takes exactly what `apiClient.js` sends and
  returns `{ status, body: { data, error, count }, changes? }`. It never throws.
- `createMatchRestore(db)` returns `{ restoreMatch, restoreByPin }` for
  `POST /api/match/restore` and `POST /api/match/restore-by-pin`.

Error codes in `body.error.code`:

| Code | HTTP | Meaning |
|---|---|---|
| `OV_CLIENT_TOO_OLD` | 426 | write without `X-OV-Proto: 2` |
| `OV_SECRET_FILTER` | 400 | filter, order or onConflict on a secret column (also through an alias, cast or JSON path) |
| `OV_UNSCOPED_EXTERNAL_ID` | 400 | set/event `external_id` does not name its own match: `<match external_id>:…` (the text before the first `:`), or without `:` the older apps' backup form `<match>_set_<n>` / `<match>_event_<n>`. A match whose `external_id` is only a prefix of the id owns nothing (`lib/pgQuery.js` `childMatchKey`, db/032) |
| `OV_UNSCOPED_WRITE` | 400 | set/event update/delete without `eq` on `match_id` or on a non-numeric `external_id`; set/event upsert whose conflicting row belongs to another match (nothing is written) |
| `OV_MATCH_ID_LOCKED` | 409 | update/upsert that changes the `external_id` of a match that has sets, events or event revisions (db/032 trigger, SQLSTATE `OVI01`; also for an admin) |
| `OV_UNFILTERED_WRITE` | 400 | update/delete without a filter |
| `OV_NOT_MATCH_OWNER` | 403 | write to a match (or its sets/events/live state) the caller neither created nor edits; nothing written |
| `OV_OWNERSHIP_UNAVAILABLE` | 503 | `db/005_match_ownership.sql` has not run (`retryable: true`) |
| `OV_TABLE_NOT_ALLOWED`, `OV_INVALID_*` | 400 | request outside the contract |
| `PGRST204` | 400 | unknown column |
| `PGRST116` | 406 | `single`/`maybeSingle` row-count mismatch (writes are rolled back) |
| `OV_TOO_MANY_ATTEMPTS` | 429 | restore-by-pin: more than 20 failed attempts per caller in 10 min, or 5 per caller and game; or the game number is locked across callers (30 wrong in 10 min). claim: the same per caller, or the match's game PIN is locked across callers (30 wrong in 10 min) |
| `OV_DB_UNAVAILABLE` | 503 | database down or catalog not loaded yet (`retryable: true`) |
| `40001`, `40P01`, `55P03`, `57P0x`, `53300`, `08xxx` | 503 | serialization failure, deadlock, lock timeout, shutdown, connection trouble (`retryable: true`) |
| `57014` | 504 | statement timeout (`retryable: true`) |
| other SQLSTATEs (`22P02`, `23505`, `42P01`, ...) | 400 | Postgres error; the text stays in the server log |

5xx answers carry `error.retryable: true`; the sync queue keeps those jobs
queued. `23505` stays a 400: in a restore it means the payload collides with a
row of another match (or repeats an id), which a retry does not fix.

`POST /api/match/restore` drops keys that are not columns and lists them in
`data.dropped` (old backups and bundles send extra keys; backupManager's live
state `status` is renamed to `match_status`). Sets and events without
`sport_type` get the match's, else `indoor`. A null or empty `game_pin` /
`connection_pins` keeps the stored value, and `connection_pins` is merged into
the stored object. `changes` lists the old children as `DELETE` (keys only)
before the new rows.

### How `server.js` uses it

- `restoreByPin(body, { limitKey })` gets the client IP (`cf-connecting-ip`
  with `TRUST_PROXY=cloudflare`), IPv6 keyed by /64.
- `validate-connection-pin` scans setup/live indoor matches with
  `{ internal: true, maxRows: 20000 }`, newest `scheduled_at` first. With
  `sport: 'beach'` (openbeach) it scans the beach matches instead: types
  `referee`, `bench_team1` / `bench_team2` (flags `team1_bench_enabled` /
  `team2_bench_enabled`, PIN keys `bench_team1` / `bench_team2`, the old
  `team1_data` / `team2_data` keys accepted), `upload_team1` / `upload_team2`;
  the answer names the teams `team1Team` / `team2Team` and carries
  `sportType: 'beach'`. A PIN never finds a match of the other sport
  (`lib/matchAccess.js` `CONNECTION_PIN_TYPES`). The upload PIN types need
  `matchExternalId` (400 without it): they are checked against that match
  only, never looked up among all matches.
- Successful writes publish their `changes` to `?purpose=live` subscribers.
- `/api/db` writes on matches/sets/events/match_live_state and
  `/api/match/restore` pass `matchOwner: { userId }` (omitted for admins):
  only the creator or an editor may write (see "Security model"). A restore
  never changes `created_by`, and the PINs it writes are stored hashed when
  `OV_PIN_SECRET` is set.

### Running the Postgres tests

The suites in `tests/pgQuery.test.js`, `tests/matchRestore.test.js` and
`tests/pgQuery.leastPrivilege.test.js` need a throwaway Postgres. Without
`PG_TEST_URL` they are skipped; the `Backend tests` workflow sets it with a
`postgres:17-alpine` service. Each test file creates its own database from
`tests/fixtures/synthetic_schema.sql` and drops it. The least-privilege suite
also creates (and drops) a role with only DML grants.

```bash
docker run -d --rm --name ov-test-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:0:5432 postgres:17-alpine
docker port ov-test-pg 5432          # e.g. 127.0.0.1:32768
PG_TEST_URL=postgres://postgres:test@127.0.0.1:32768/postgres npm test
docker stop ov-test-pg
```

The synthetic schema mirrors the 2026-10 inventory, not the real dump. Once
`schema_public.sql` exists, run the suites against a scrubbed copy of it too.

`tests/server.e2e.test.js` boots `server.js` itself with `DATABASE_URL`, a temp
`STORAGE_ROOT` and `STATUS_DIR` on a random port, and drives sign-up/sign-in,
`/api/db` writes with namespaced set/event ids, a `?purpose=live` subscriber,
secret redaction, PIN validation, both restore endpoints, storage and
`/health`. It uses `PG_TEST_URL` like the other suites, or starts (and always
stops) its own `postgres:17-alpine` container with `OV_E2E_DOCKER=1`:

```bash
OV_E2E_DOCKER=1 node --test tests/server.e2e.test.js
```

Its second suite boots `server.js --local` without a database and needs neither.
