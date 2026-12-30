# OpenVolley / OpenBeach: data map (internal)

Internal working document behind the privacy policy and the legal notice
(Impressum). Not published, not legal advice. **Before the texts go live, have
them and this map reviewed by a Swiss lawyer and checked against the FDPIC
(EDÖB) guidance for private operators.** Written from the code, not from
memory. Where the code and an earlier list of "known facts" disagree, the code
wins, and the difference is noted.

Code read (2026-10-07):

| Repo | Worktree | Commit |
|---|---|---|
| openvolley (backend, frontend, desktop, Android, deploy) | `wt-legal` | `0399609b` |
| openbeach (read-only) | `wt-ob-release` | `009d458` |
| openvolley_home (openvolley.app) | `wt-home-legal` | `71306b2` |
| point-hub / LedBox bridge (read-only) | `~/repos/point-hub` | `0e70a23` |

Paths below are relative to `escoresheet/` in the openvolley repo unless they
say otherwise.

**No dates of birth outside a match's own sheet (db/048, privacy 1.21, owner
2026-11-19):** sign-up, the profile, the club licence lists, saved teams, sent
game rosters, the referee directory and the schedule (`svrz_games`) keep no
date of birth; the backend drops one that a client sends (`lib/auth.js`,
`lib/licences.js`, `lib/savedTeams.js`, `lib/teams.js`, `server.js`
`WRITE_DENYLIST`) and vmSync no longer reads VolleyManager's birthday. The
columns `profiles.dob`, `referee_database.dob`, `svrz_games.referee_1_dob` /
`referee_2_dob`, `competition_players.dob`, `competition_staff.dob` and
`club_licences.dob` are **dropped by db/049** (openvolley#293). Of these
tables `/api/db` serves `profiles`, `referee_database` and `svrz_games`: an
installed app that still selects their dob columns gets them as null
(`lib/pgQuery.js` nullColumns = `lib/publicColumns.js` `DOB_COLUMNS`,
openvolley#288), and a filter or order on them is refused (400
`OV_DOB_FILTER`); the other three are not served by `/api/db` (their own
endpoints drop a `dob` sent, see 4.5d, 4.9). db/048 deleted what was stored, past match records
included (rosters, benches, officials, pending rosters, manual changes,
remarks, events, revisions, closures, live state, beach rows: a date value
under a dob-like key becomes null, a licence number stays);
`scripts/scrub-sheet-birthdates.mjs` then rebuilds the recorded PDFs and
scrubs the JSON sheets (dry run, then `--apply`; beach PDFs and files without
a record are listed for the owner, never deleted). A match's own sheet keeps a
date of birth only where the scorer types one (Swiss default: the licence
number; Global: the organiser's choice). The rows below are updated to this;
where they still say DOB they mean such a sheet value.

---

## 1. Controller and legal frame

- **Controller (operator):** Luca Canepa, private person, Switzerland,
  `[ADRESSE / ADDRESS]` (to be filled in once, in one place per language).
  Contact: support@openvolley.app.
- **Law:** Swiss revFADP (nDSG, in force since 2023-09-01) applies. The GDPR
  may also apply (Art. 3(2)): the apps are open to anyone, beach tournaments
  carry foreign players (the server moved from Germany to Switzerland on
  16.10.2026). The texts should meet
  both. For the GDPR, Art. 27 may require an EU representative. The usual
  exemption for occasional processing that is not large-scale probably does
  not cover dates of birth of minors. **Lawyer to confirm.**
- **Open question for the lawyer: who is the controller of the match records?**
  Clubs and Swiss Volley run the matches. The scorer (a club volunteer) types
  the rosters in. OpenVolley hosts the records. Two readings:
  (a) the operator is the controller of everything on the platform, or
  (b) for official scoresheets the clubs or the association are controllers
  and the operator is their processor. Then a short data processing agreement
  or terms of use would be needed.
  The texts below assume (a) with plain-language notes for players. Settle
  this before go-live.
- **Binding language:** English (owner, 2026-10-29; German before); DE/FR/IT are translations.

## 2. Systems and where data lives

| System | What runs there | Location | Who operates it |
|---|---|---|---|
| Backend VM | Node backend (`backend/server.js`), Postgres 17, file storage (`STORAGE_ROOT`), Caddy for `get.openvolley.app` | A VPS Lite rented from Infomaniak Network SA (data centre in Plan-les-Ouates, Geneva), Switzerland, since 09.11.2026; 16.10.–09.11.2026 the operator's own server (lenovoserver, CH); before that Hetzner Cloud `nbg1`, Germany | Operator (no processor) |
| Cloudflare | DNS; Pages for the static sites (`openvolley.app`, `app.`, `referee.`, `bench.`, `livescore.`, `roster.`, `scoresheet.`, `manager.`, `manager-beach.`, `beach.`, `referee-beach.`, `livescore-beach.`, `scoresheet-beach.`, `readvolley.`); a Cloudflare Tunnel in front of `backend.openvolley.app` and `get.openvolley.app` | Global edge; Cloudflare Inc. (US) | Processor. **TLS ends at Cloudflare** (`deploy/cloudflared/config.yml`: "TLS ends at Cloudflare"), so every API request and answer, rosters and dates of birth included, passes Cloudflare unencrypted at the edge |
| Mail | Since privacy 1.33: the apps' own mails (account, send-info, send-pin, final scoresheet, notices, error digests; From `noreply@`) go out through the Amazon SES HTTPS API in eu-central-2 Zurich (`SES_*`; Zurich has no SMTP endpoint). The support form's mail goes out over SMTP via Migadu (`SMTP_*`), which also hosts the mailboxes `support@` and `noreply@` | Amazon Web Services EMEA SARL (LU, US parent; processing in CH) and Migadu (CH company; confirm where the mail servers are) | Processors |
| Resend (only if configured) | `POST /api/match/send-info` and (privacy 1.25) `POST /api/match/send-pin` send through `api.resend.com` when `RESEND_API_KEY` is set (`backend/server.js` `sendViaResend`) | Resend Inc. (US) | Not a processor: `RESEND_API_KEY` is not set in production (checked 2026-11-27) and with the mailer on the code never calls Resend. Dropped from privacy 15 in 1.33 |
| Backups | Encrypted (GPG public key only on the VM) dumps on the VM, pulled every hour to the NAS by lenovoserver (`ov-backup-pull.sh`, over Tailscale); restore-tested weekly on lenovoserver (holds the private key) | VM (CH, Infomaniak), NAS at home (CH), lenovoserver (owner's machine, CH; confirm) | Operator's own machines, no processor. Transport over Tailscale (WireGuard, end-to-end; Tailscale sees no content) |
| Swiss Volley Game Center | Daily sync of the official game schedule and the two referees (names; with the SV number, every region since 30.12.2026, before that SVRZ games only) into `svrz_games`, each game with its region (`svrz_games.region`, db/062) (`backend/lib/vmSync.js`, `lib/gameCenter.js`, `VM_GAME_CENTER_REGIONS`; code for all regions since 27.11.2026, prod: SVRZ from 27.11.2026, every regional association (not SV's national competitions) from 04.12.2026) | www.svrz.ch (the regional sites' public Game Center; Swiss Volley's data) | Source (Swiss Volley is its own controller). **Public data, no login**: the page's own server action and, for a league's number of win sets, one public game page. Until 25.11.2026 the sync logged in to VolleyManager (`VM_USERNAME`/`VM_PASSWORD`, login-protected search, F6); 27.11 briefly the public league calendars (`VM_ICAL_FEEDS`, no referees). The public iCal feeds (`/api/official-matches`) are unchanged |
| GitHub | Source code, desktop release files, desktop updater fallback (`src-tauri/tauri.conf.json` endpoints), release list fetched by the browser on `app.openvolley.app` (`frontend/src/components/pages/HomePage.jsx:13`) | GitHub Inc. (US) | Own controller for its downloads. Visitors' IPs reach GitHub |
| F-Droid | Self-hosted repo at `get.openvolley.app/fdroid/repo`; f-droid.org catalogue once accepted | VM (DE) / F-Droid (own controller) | |
| User devices | Browser IndexedDB/localStorage, desktop app (Tauri), Android app (Capacitor), LAN relay at venues | The user's own device | The user. Stored on the server only when signed in and synced; but see F23: the browser and Android apps publish a created match to the cloud relay's memory **without** a sign-in |
| LedBox bridge (point-hub) | Mirrors the live score of a match onto a hall LED board | Venue hardware (e.g. the Pi box) | Reads only the PIN-free summary: team names, scores, set results (`lib/publicColumns.js` `relaySummaryBundle`). No player data. Stores nothing beyond the running state. The Android app also sends it the public live state directly when the tablet is on the board's own Wi-Fi (`frontend/src/utils/boardMirror.js`) |

What there is **not** (verified): no analytics, no tracking, no ads, no
cookies (no `Set-Cookie`, no `document.cookie` in backend or frontend), no
third-party fonts or CDNs (fonts are self-hosted in `frontend/public/fonts`; a
test forbids CDN workers), no Sentry or similar error reporting. The two pieces
of dead code that would have called third parties (F18) were removed in
2026-11, and a test keeps pages and sources off those hosts. Cloudflare can
inject Web Analytics at the edge, and the code cannot show that: **check in
the Cloudflare dashboard that Web Analytics / RUM is off for every Pages
project and the zone.**

The openvolley.app landing page (`openvolley_home/index.html`) and the
`get.openvolley.app` page (`deploy/pkgs/index.html`) are static. They have no
forms, no external scripts and no tracking, only outbound links. Caddy for
`get.openvolley.app` has **no access log** (`deploy/pkgs/Caddyfile` has no
`log` directive).

## 3. Who the data is about

| Data subject | How they meet OpenVolley |
|---|---|
| Account holders: scorers, referees, competition managers, admins | Sign up on `manager.` / `manager-beach.`; use the scorer apps signed in |
| Players | Named on rosters by the scorer, a team manager (`roster.` upload) or a competition manager (saved teams). They never use the app themselves. **Often minors** (youth leagues, U23 and below) |
| Team staff | Coach, assistant coaches, physio, medic: on rosters and saved teams |
| Match officials | 1st/2nd referee, scorer, line judges: on the scoresheet, in the referee directory, in the VolleyManager sync |
| Viewers | Anyone opening livescore, the public scoresheet archive, a public beach tournament page, the LED board |
| Tablet users at a venue | Referee/bench tablets on the LAN relay or the cloud relay (PIN) |
| Support requesters | Support/feedback form, or mail to support@ |
| Downloaders | `get.openvolley.app`, GitHub releases, F-Droid, desktop/Android update checks |

## 4. Data categories

Legal bases are given as candidates (GDPR Art. 6(1); for the revFADP the same
grounds work as justification under Art. 31). **(b)** = contract or service the
user asked for. **(f)** = legitimate interest. **(a)** = consent.

### 4.1 Accounts (cloud)

| | |
|---|---|
| **Data** | Email; password as bcrypt hash (`auth.users.encrypted_password`); first and last name, country (default `CHE`), **licence number** (4 to 7 digits, `profiles.license_number`, db/048: `frontend/src/components/auth/SignUpForm.jsx`, `lib/auth.js` 422 otherwise; required at sign-up since 23.11.2026 (`lib/auth.js` `licenceRequired`, off only with `OV_SIGNUP_LICENCE=optional`), older accounts are asked for it after a sign-in (`LicenceAskHost.jsx`, "Later" until the next sign-in); admins see it on the account's page and edit it with the name and address (`lib/accounts.js` `listAccounts` / `updateProfile`, audited `account.profile`); no date of birth since db/048, the `profiles.dob` column dropped by db/049), roles (`profiles.roles`), app memberships (indoor/beach, `auth.app_memberships`), created / updated / last sign-in / email-confirmed times; `banned_until` / `deleted_at` on accounts imported from Supabase. The sign-up form data is also kept as a raw copy in `auth.users.raw_user_meta_data` (F15), with the language picked at sign-up (`mail_lang`, set by the server: the final scoresheet mail to the account goes out in it, `lib/finalMail.js`; clearing the raw copy for F15 must keep it) |
| **Whose** | Account holder |
| **Purpose** | Sign-in; showing the role-based features; pre-filling the scorer's own entry (name, country, licence number) in the officials block of a scoresheet (`MatchSetup.jsx`) |
| **Basis** | (b), the licence number included |
| **Stored** | Postgres on the VM (DE); backups (DE, CH); the browser keeps a copy of the profile (`localStorage.cachedProfile`) |
| **Who sees it** | The account holder; admins (the admin Accounts list searches email and names: `lib/accounts.js:509`). `profiles` and `user_matches` are owner-scoped over `/api/db` (`server.js:376`) |
| **Retention as built** | Until the account is deleted, by its owner or an admin. **No expiry for dormant or never-confirmed accounts** (F10; since 31.10.2026 an admin can reject a sign-up by hand, there is still no automatic expiry) |
| **Delete path** | Self-service "Delete account" (`lib/auth.js:1320` `deleteAccount`), or an admin in the manager's Accounts tab: "Delete account", or "Reject" for a sign-up without any role (`POST /api/admin/accounts/:id/delete` / `/reject` with the typed email, `lib/accounts.js` `deleteAccount`; admins only, never oneself, the last usable super admin never, openvolley#65). Both run the same `eraseAccount` (`lib/auth.js:1343`). It hard-deletes `auth.users`, `profiles`, `user_matches`, `match_editors`, sessions, tokens, memberships (FK cascade) and the user's own `backup/` files. It sets `created_by` / `closed_by` to NULL on records that stay (matches, competitions, tournaments). What stays is listed in 4.6, 4.8 and 4.9 |

### 4.2 Sessions, email links, sign-in protection

| | |
|---|---|
| **Data** | Session token as SHA-256 hash, user id, created / expires / last-seen time, and whether it was proven with a passkey (`auth.app_sessions`, `db/002`, `passkey_at` `db/072`). Email-link tokens (password reset, email confirmation) as SHA-256 (`auth.app_tokens`, `db/010`). Per-IP and per-email rate-limit and lockout counters in memory (IPv6 keyed on the /64). **In the database since db/057 (audit 2611 SEC-13, privacy 1.28):** `auth.sign_in_failures`, one row per email address with failed sign-ins, account or not (`email_key` = SHA-256 of `ov-sign-in-failures:` + the lower-cased address, never the address; `window_start`, `failures`, `next_try_at`, `alerted_at`, `updated_at`): past 100 failures in 24 h only the address's known sources go on as usual, the others get one try per interval (`lib/auth.js` `accountCeiling`, `OV_SIGN_IN_CEILING_SLOTS` account / lane), and the account is mailed once per window (`sign_in_attempts`, 4.3) and the admins told (error tracker, account id only). `auth.sign_in_sources`, the known sources of an address: `email_key` as above, `source_key` = HMAC-SHA256 of the address and the source (an IPv6 /64, an IPv4 address) with a key derived from `OV_PIN_SECRET` (HKDF, info `ov-sign-in-source-v1`: without the secret a row names no network), `last_ok_at`; at most 20 per address (the oldest go); written by a password or passkey sign-in, and by opening a reset or confirmation link (it holds the mailbox; 2611 review SIGNIN-CEILING-OWNER-LOCKOUT). No IP address and no email address in either table |
| **Purpose** | Keeping the user signed in; account security |
| **Basis** | (b), (f) security |
| **Stored** | VM. The session token itself sits in the browser (`localStorage.api_auth_token`) |
| **Retention as built** | Session: 30 days sliding, 90 days maximum, removed on sign-out, password change and account deletion; swept hourly (`server.js:4497`). Reset link 60 min, confirmation link 24 h, rows deleted 7 days after use or expiry (`lib/auth.js` `tokenRetentionSec`). In-memory counters: process memory, gone on restart. `auth.sign_in_failures`: deleted by a new password (reset, change, the operator's script), the account's deletion and the hourly sweep once its 24 h window is over. `auth.sign_in_sources`: deleted with the account and by the hourly sweep 60 days after `last_ok_at` (a new password keeps them: they prove nothing but a past sign-in) |
| **IPs** | The backend does **not** log client IPs (`lib/opsLog.js`: "never receives ... client IPs"). Per-IP limits live in memory; the only network in the database is the keyed HMAC of an account's known source (`auth.sign_in_sources`, above, 60 days). The PIN-guessing lock lines and alerts (`[PIN] …`, error reports `pin budget …`) name an address range only by its width and a pseudonym (`lib/matchRestore.js` `pinRangeLabel`: HMAC with a key made at random per process, never stored), never by its address. Cloudflare sees every IP (its own logs). `GET /api/geo` hands the app Cloudflare's country for the IP (`cf-ipcountry`) at the first open, to pick Swiss or Global; nothing is stored or logged |

### 4.3 Account emails

| | |
|---|---|
| **Data** | Recipient address; the language |
| **Kinds** | Reset link, confirmation link, "password changed", "a passkey was added", "your sign-in address changed", "someone keeps trying to sign in to your account" (`sign_in_attempts`: once per 24 h window of db/057, its own hourly budget `sign_in`, `MAIL_BUDGET_SIGN_IN`) (`lib/mailer.js` `MAIL_KINDS`) |
| **Processor** | Amazon SES, Zurich (HTTPS API); Migadu until privacy 1.33 |
| **Basis** | (b) |
| **Logs** | Recipients only masked (`maskEmail`). No tracking pixels, no remote images |

### 4.4 Approval PIN and match approvals (removed)

**Removed 27.11.2026 (privacy 1.30).** Officials no longer approve a result
with a personal approval PIN; they only sign by hand (the drawn signatures,
4.7). The approval PIN (`auth.approval_pins`, `db/011`), the per-official
approvals (`public.match_approvals`, with their name snapshot and IP/device
hashes), the approval notice mails (4.3) and the officials' sign-in
addresses on the scorer device (`ov.approvalEmails`, 4.11) are no longer
part of what the apps keep. The scorer's "Confirm and approve" that closes a
match is unchanged (4.7).

### 4.5 Invite codes (removed 19.12.2026)

Invite codes and team/club links were removed on 19.12.2026. The tables
`public.invite_codes` and `public.invite_redemptions` are dropped by migration
070 and their rows go with them. Access is now granted only by a sign-up request
that an admin, regional admin, club manager or team manager approves. Audit rows
with action `invite.*` from before that date stay in `public.audit_log` as
history (4.6). Club membership is covered in 4.5a.

### 4.5a Clubs of an account (db/018, OpenVolley)

| | |
|---|---|
| **Data** | `public.clubs` (name), `public.club_teams` (the club's VolleyManager team names, public data), `public.account_clubs`: which account scores for which club, who granted it and when. The switch `public.club_rule` (on/off, who, when) |
| **Whose** | Scorer accounts |
| **Purpose** | A scorer scores the official home games of its own club(s) only (owner decision 2026-10-13); the database refuses other official games while the rule is on (`docs/scorer-clubs-spec.md`) |
| **Basis** | (f) integrity of official results (who may score which game); (b) for the account holder |
| **Stored** | VM (DE); backups. The scorer app keeps the account's clubs and the switch in the browser (`localStorage['ov:clubs']`) to check offline; removed whenever a session ends on the device (4.11) |
| **Who sees it** | The account holder (`GET /api/me`); admins (Accounts list, Clubs tab) |
| **Retention as built** | Until an admin removes the club or the club from the account; `account_clubs` rows go with the account (FK cascade) and with the club |
| **Audit** | `club.create` / `club.update` / `club.delete`, `account.clubs` (before/after club ids and names), `club_rule.set` (4.6) |

### 4.5b Club managers and club contact (db/020, OpenVolley)

| | |
|---|---|
| **Data** | `public.club_managers`: which account manages which club, who added it and when. `public.clubs.contact_email`: one contact address per club |
| **Whose** | Club manager accounts; the club's contact person (often a generic club address) |
| **Purpose** | A club runs its own members and sign-up approvals without an admin (owner decision 2026-10-29; invite codes removed 19.12.2026); the contact address receives the club's final scoresheets (4.7a) |
| **Basis** | (f) running the club's scorers; (f) delivering the official scoresheet to the club |
| **Stored** | VM; backups |
| **Who sees it** | Admins (Clubs tab, managers and contact); a club's managers see their club: contact address, and for each member account name, email, indoor roles, joined date (`GET /api/club/:id/members`) |
| **Retention as built** | `club_managers` rows go with the account and the club (FK cascade); `contact_email` until changed, cleared or the club is deleted. Removing a member deletes only the `account_clubs` row (the account and its roles stay) |
| **Audit** | `club.managers` (before/after user ids), `club.contact` (only whether an address is set), `club.member_remove`, `invite.*` rows with `club_id` from before 19.12.2026 (4.6) |

### 4.5c Team managers and rosters sent ahead (db/023, OpenVolley)

| | |
|---|---|
| **Data** | `public.team_managers`: which account manages which club team (`club_teams`, now with an id), who added it and when. `public.game_rosters`: one team's roster of one game, sent before the match exists: **players (shirt number, first and last name, licence number, captain / libero) and team officials (role, name, licence number)**; no date of birth since db/048 (a `dob` sent is dropped; db/048 stripped the key from stored rosters; the roster hash changed with it, so a signature given ahead before db/048 is dropped once, at the next send), **optional coach and captain signatures made ahead (PNG images)**, the game's kick-off, who sent it and when, and who accepted it in Match Setup and when. The team's players of the season go to the saved teams (4.9) |
| **Whose** | Team manager accounts (often the coach); the players and team officials of the team (**often minors**), entered by the team manager, not by themselves |
| **Purpose** | A team prepares its roster before the game (owner decision 2026-11-08); the scorer's tablet downloads it while online and offers it in Match Setup, offline first (`docs/team-managers-spec.md`) |
| **Basis** | (b)/(f) keeping the official scoresheet; the same people and fields the scoresheet carries |
| **Stored** | VM; backups. **On scorer devices**: IndexedDB `game_rosters` (4.11) |
| **Who sees it** | The team's managers, the managers of its club, admins (all teams; `/api/team/:id/...`); indoor accounts with the saved-teams read right (approved scorers, competition managers): the rosters of the coming home games of their clubs, and of a game they name (`GET /api/game-rosters`). Never public, never on `/api/db` |
| **Retention as built** | `game_rosters`: **the content (players, officials, signatures) is deleted as soon as a scorer accepts it** (`POST /api/game-rosters/used`, sent by the tablet at once or when it is next online); the row without personal data (game, team name, who accepted it, when) and any roster nobody accepts go **14 days after the game** (`lib/teams.js` sweep, at most hourly, with every write and every scorer read). The match record holds the roster from Match Setup on. `team_managers` rows go with the account, the team and the club (FK cascade). Device copies: removed once the server was told of the acceptance, cleared at sign-out and account switch, dropped 36 h after kick-off |
| **Audit** | `team.roster` (team id, game number, side, number of players and officials, whether signed, `used: true` when accepted: never names or images), `team.squad` (team and saved team id, counts), `team.managers` (removal); `invite.*` rows from before 19.12.2026 stay as history (4.6) |

### 4.5d Club licence lists from VolleyManager (db/024, db/026, OpenVolley)

| | |
|---|---|
| **Data** | `public.club_licences`: per club and list (players, scorers, coaches) and person: **licence number (Swiss Volley SV number), last name, first name, gender**, when the list was uploaded and by which account. Nothing else of VolleyManager's export: the club administration export (XLSX) also holds the date of birth, email, phone, home address, nationality, categories and clubs, but it is **read in the club manager's browser** (`frontend/src/utils/vmLicenceExport.js`) and only these four fields are sent (the date of birth column is recognised only so that it is never taken for the licence column; its cells are never read, db/048); the server refuses any other field except a `dob`, which older clients send and which is dropped (`lib/licences.js`; the `club_licences.dob` column dropped by db/049). **Since db/026 (privacy 1.12)**: also people a team manager or a club manager typed into a squad by hand and then added to the club's lists (the same four fields, `source = 'manual'`, which account added them and when). **db/048** allows `source = 'match'`: the players and coaches (Coach, Assistant Coach 1 / 2) of an official match's roster with a licence number the club lacks, players to `players`, coaches to `coaches`; a physiotherapist or medic goes to the saved team only (the roster save-back, `lib/rosterSaveBack.js` `CLUB_COACH_ROLES`; privacy 1.21, corrected in 1.23: 1.21 said everyone with a licence) |
| **Whose** | The club's players, scorers and coaches as VolleyManager lists them (**players often minors**), uploaded by a club manager, not by themselves; the hand-added ones typed in by a team or club manager |
| **Purpose** | Owner decision 2026-11-09: the club sees its people with their teams; team managers and scorers add the club's players to a roster without typing them, and a team official (coach, assistant coach, physiotherapist, medic) from anyone of the club's lists ("coaches can literally be any player/member of the club"); a player cannot be put in a team of the other gender (never checked for officials) (`docs/club-licences-spec.md`). Owner 2026-11-10: someone typed in by hand can be kept in the club's lists when the squad is saved (a gray shield until an upload contains them, then green) |
| **Basis** | (b)/(f) keeping the official scoresheet and checking eligibility; the same people and fields the scoresheet carries, plus the gender the league already implies |
| **Stored** | VM; backups. **On scorer devices**: IndexedDB `club_players` (4.11), all three lists of the account's clubs (since privacy 1.11; 1.10: the players list only) |
| **Who sees it** | The club's managers and admins: all three lists with each person's teams (`GET /api/club/:id/licences`). The club's team managers (db/037, owner decision 2): the players of the team's gender, filtered on the server (the age-class filter went with db/048: `age_class` is shown only); officials through a name search of at most ten rows (`GET /api/team/:id/club-players`). Scorers of the club (`account_clubs`): the lists (`GET /api/club-licences`); `GET /api/club-licences/dob` answers `{ club_id, people: [] }` since db/048 (older apps ask it; nothing is looked up or audited). Only the current season's rows are served. Never public, never anonymous, never on `/api/db` |
| **Flows** | Club manager's browser → backend (`PUT /api/club/:id/licences/:list`, five fields); team or club manager's browser → backend (`POST /api/team/:id/club-people`, `POST /api/club/:id/licences/people`: the list and the five fields, at most 30 people, new rows only); backend → team manager's browser (My teams "Add from club"); backend → scoring tablet (downloaded with the sent rosters while online, kept for Match Setup offline). A person added to a roster from the list then follows the roster's flows (4.5c, 4.7) |
| **Retention as built** | **Each upload replaces the imported rows of that list** (one transaction); the hand-added rows stay until the list is deleted, and one an upload contains becomes an imported row (the upload's fields); a club manager can delete a list (an empty upload: every row of it, the hand-added ones too) or one hand-added row; rows of past seasons are deleted daily (db/037, `lib/licences.js` sweep); all rows go with the club (`ON DELETE CASCADE`); `imported_by` is set NULL when that account is deleted. Device copies: replaced by each download, cleared at sign-out, account deletion and account switch |
| **Audit** | `club.licences` (club id, list, count: never a name or a licence number); `club.licences.manual` (club id, team id or null, the number added and per list: never a name or a licence number) (4.6) |

### 4.5f Club API tokens (db/044, OpenVolley, privacy 1.15)

| | |
|---|---|
| **Data** | `public.club_api_tokens`: per club (optionally one team) a **SHA-256 of the token** (never the token: shown once at creation), its first characters, a label, scopes (`read`, `rosters:write`, `teams:write`, `licences:write`), expiry, last use, who made it and when, revoked |
| **Whose** | The club manager who made it; through it, the club's people of 4.5c and 4.5d |
| **Purpose** | The club's own software (member administration, website) reads and writes the club's teams, rosters sent ahead, saved teams and licence lists without the manager console (`lib/clubApi.js`, `docs/club-api.md`) |
| **Basis** | (f) the club's administration of its own teams; the same data the club's managers already see |
| **Stored** | VM; backups |
| **Who sees it** | The club's managers and admins (the manager's API tab: never the secret). A token holder sees what the manager who made it sees through the same functions (`lib/teams.js`, `lib/licences.js`, `lib/clubs.js`), limited to the club (and the token's team) and to its scopes: `read` reaches no personal data (the club without its managers' accounts, teams, games, and the club's matches as the public interface shows them, 4.8); rosters, squads and licence lists only with that data's write scope (made with the manager's password). The token stops when revoked, expired, its maker no longer manages the club or while the maker's account is deactivated. Never public, never on `/api/db` |
| **Flows** | Club's software ↔ backend (`/api/club/v1/*`, bearer token, 240 requests a minute per token, failed tokens limited per IP). What the club's software does with the data is the club's own processing |
| **Retention as built** | Kept with the club: deleted with the club, the team or the account that made it (`ON DELETE CASCADE`); a revoked token stays listed (no secret) |
| **Audit** | `club_api.token` (made or revoked: club, token id, scopes, team); `club_api.call` (every write: token id, club, method, route, status; never a body); `club_api.read` (a read of a roster, squad or licence lists: token id, club, route, team, game; once per token and route every 10 minutes) (4.6) |

### 4.5g Guest match roster and handover (no account, memory only)

| | |
|---|---|
| **Data** | A roster a team uploads for a match started without an account, with its upload PIN: players and officials, with dates of birth and licence numbers if the roster has them. Only hashes of the upload PINs are kept. A second device's handover announcement: a proof derived from the match key (never the key), in the match's relay room |
| **Whose** | Players and officials of a team (**often minors**), uploaded by the team's coach, not by themselves |
| **Purpose** | Match setup of a guest match; handover of a guest match to another device |
| **Basis** | As 4.5c, limited to the match setup |
| **Stored** | Server memory only; no table, no file, never logged; a server restart drops it |
| **Who sees it** | The scorer devices of that match through the relay; nobody else |
| **Retention as built** | At most 6 hours, until the scorer accepts or rejects the roster or the match is closed. The handover announcement is held in memory as the live data |

### 4.5e Sign-up requests (db/025, OpenVolley)

| | |
|---|---|
| **Data** | `public.account_requests`: what a new account asked for at sign-up (`frontend/src/components/auth/SignUpRequestsFields.jsx`, "What do you do?", optional): one row per part, **kind** (scorer, referee, team manager / coach, club manager), the **club** (`clubs`) and for a team manager the **team** (`club_teams`), the time. No free text. Nothing is granted at sign-up |
| **Whose** | The account holder (an OpenVolley sign-up; OpenBeach's asks nothing) |
| **Purpose** | Owner decision 2026-11-09: an approver only approves ("so that i just approve rather than that also add their roles and clubs"); the approval cascades: admins every part, a club's managers the parts of their club, a team's managers the team manager parts of their team (`lib/accountRequests.js`) |
| **Basis** | (b) opening the account the user asked for |
| **Stored** | VM; backups. The account's own open parts are in `GET /api/me` (the manager's invite step shows them) |
| **Who sees it** | The account holder; admins (the Accounts list, with each part); a club's managers: the parts of their club with the account's **name, email address, sign-up date and whether the address is confirmed** (`GET /api/club/:id/requests`); a team's managers (and its club's managers): the team manager parts of their team, the same fields (`GET /api/team/:id/requests`). Referee parts: admins only. Never public, never on `/api/db`. The public club list of the sign-up form (`GET /api/public/clubs`) holds club and team ids and names and the clubs' Swiss Volley numbers only (4.8) |
| **Retention as built** | **Until the part is approved or rejected** (the row is deleted then); with the account, the club or the team (`ON DELETE CASCADE`; the account's own delete also deletes them explicitly, `lib/auth.js` `ownedTables`). No expiry for a request nobody decides (as F10 for the account) |
| **Audit** | `account.request_approve` / `account.request_reject` (kind, club and team ids, `changed` when the approver picked another club or team, `via`: admin, club or team; never a name or an address); an approved scorer or referee part also writes `account.roles` (4.6) |

### 4.6 Audit log

| | |
|---|---|
| **Data** | `public.audit_log` (`db/007`): time, actor id, action, target user id, match id, details (JSON), app. The details hold, among others: **the email address of an account added as match editor** (`lib/accounts.js:801`), role changes (before/after), invite labels (before 19.12.2026), **beach pair names** of created or deleted entries (`lib/beachTournaments.js:702,744`), tournament titles, game numbers. An admin's `account.delete` / `account.reject` (openvolley#65) stores `{ account_id, email_sha256, roles, apps, created_at, matches_kept }`, one entry per app of the account: an unsalted SHA-256 of the address (so support can check whether a given address was deleted), never the address or the name |
| **Purpose** | Accountability for role changes, approvals, closing/reopening matches, account deletions by an admin |
| **Basis** | (f) |
| **Who sees it** | Admins (`/api/admin/audit`) |
| **Retention as built** | **Indefinitely. No sweep** (insert-only for `ov_app`, roles.sql; a retention would run as `ov_owner`). Actor and target ids are set NULL when an account goes; since db/038 the editor and profile entries keep an address digest instead of the address; **beach pair names in `details` stay** (F5). The retention sweep writes `retention.sweep` (the cutoff and the counts) and `scripts/redact-person.mjs` writes `person.redact` (mode, a SHA-256 digest of the person, counts per table, how many keyed hashes it registered for the schedule sync, db/052): never a name. `redact-person` also redacts the person in `details` |

### 4.7 Match records in the cloud (indoor and beach)

| | |
|---|---|
| **Data** | `public.matches`: game number, teams (name, short name, colour), **rosters: players with number, first and last name, the value beside the name (Swiss: the licence number, or a date of birth where the scorer types one, in the `dob` field; Global: date of birth, ID number or text), libero/captain flags; bench staff with role, name and that value**, officials (names, country, that value; the scorer's `licence` of older matches), **signatures (PNG images of captains, coaches, referees, scorer: `SignaturePad.jsx`, `CoinToss.jsx`)**, coin toss, sanctions, results, manual changes (the correction log, `manual_changes`; since 2026-11-22 also the match's **technical remarks**: the lines the app keeps off the scoresheet, a roster change after the coin toss, a reopened set, cleared or replaced signatures, the scorer's own technical remarks, `category: 'technical'`, `frontend/src/domain/technicalRemarks.js`), **remarks** (the scoresheet's REMARKS box as free text, `remarks`, db/017: scorer notes, exceptional substitution / libero / forfeit lines, "Actual start time"; can name a player and an injury; never public, never in the activity log or the sync console lines, which keep its length only; in a match created since 2026-11-22, `match_info.remarks_model` 2, an injury substitution with a legal substitute and a bench injury are technical remarks, their line on the event only, `payload.remarkTo: 'technical'`), pending rosters uploaded by team managers, game PIN and connection PINs (HMAC with `OV_PIN_SECRET`), venue (hall, city), creator and closer account. `public.sets`. `public.events` with payloads and full state snapshots (line-ups, sanctions by player number). `public.match_live_state` (score, line-ups by number). Beach matches use `team1_data` / `players_team1` etc. db/048 took every date value of a person (dob-like keys, manual changes of such a field, "dob: … → …" in remarks and descriptions) out of the records stored before it; licence numbers stayed |
| **Whose** | Players, staff, officials (third parties); the scorer |
| **Purpose** | Electronic scoresheet of an official match: live scoring, the official record, livescore |
| **Basis** | (f) of the clubs, the association and the officials in a correct official record (and the scorer's (b)); Licence number (and a date of birth the scorer types on the sheet): (f) eligibility on the official scoresheet. Signatures: (f) the record's integrity |
| **Stored** | VM (DE); backups (DE, CH); the scorer's device (4.11) |
| **Who sees it** | Full rows: the creating account, the closing account, admins; accounts that proved the game PIN (`match_editors`) until the close (the game PIN retires at the close: restore-by-pin of a closed match gives the public projection, audited `match.restore_pin`; the creator or an admin lists and removes editors). The cloud relay hands each PIN its own view (`lib/publicColumns.js` `relayBundleView`): the referee and the game PIN both rosters by name and the remarks (dates of a DOB correction taken out; the referee without the technical remarks' event lines, 2026-11-22); a bench its own roster, the other team's shirt numbers and roles, no remarks; none gets DOB, country, signatures, officials or pending rosters. Public (no session): see 4.8 |
| **Health data** | Remarks and events can carry **health data** (nDSG Art. 5 lit. c, GDPR Art. 9): an injury substitution (`payload.isInjury`), a libero unable to play (`libero_unable`, `reason: 'injury'`), a bench injury, and the automatic remark lines. Since 2026-11 the automatic lines use the rules' words only ("#4 substituted, cannot continue playing", "Libero #2 becomes unable to play", `frontend/src/domain/remarks.js`); older matches carry "... due to injury". Recipients: full readers above, the referee view and the game PIN on the relay, the final scoresheet PDF and its mail (4.7a). Since 2026-11-22 (a match with `match_info.remarks_model` 2) an injury substitution with a legal substitute and a bench injury are technical remarks: no longer on the PDF nor on the referee tablet, still with the match record and in the final mail's text (the same rules' words as before). Basis in the policy: GDPR Art. 9(2)(f) with (f), FADP overriding interest. **Lawyer to confirm** |
| **Retention as built** | **The season of the match and `app_settings.retention_years` seasons after it** (db/042, default 2; the season is `official_season`, else that of `coalesce(scheduled_at, created_at)`, July to June). `lib/retention.js` sweeps daily (20 min after start, then every 24 h; `RETENTION_SWEEP=off` skips it): the matches as an admin delete (`ov.allow_closed`, closed ones included) with their sets, events, live state, event revisions, closures, final-mail rows, editors and scoring device (cascade) and their activity log (db/016 trigger); db/043 keeps the external_id in `deleted_matches`, db/056 with the account ids of the match's creator and editors at the delete (`owners`: `POST /api/match/known` says "deleted" only to them and admins, audit 2611 PERM-17; an account deleted later is taken out of every list by a trigger), and db/060 with the random installation ids of the devices that scored it (`devices`, at most 20: its db/019 scoring device and its db/015 revisions' devices, already stored with the match; a request naming one hears "deleted" too, 2611 review SR-1). At most 2,000 matches a run, 100 per transaction. Once a match is approved/final it is **closed and read-only**, even for its creator (`db/007` `ov_matches_guard`). Only an admin can reopen it. Account deletion keeps the matches (creator set NULL) |
| **Delete path** | Open matches: the owner can delete over `/api/db`. Closed matches and requests: **`scripts/redact-person.mjs`** as `ov_owner`, one transaction, dry run unless `--apply`: erase (names to `[redacted]`, a DOB a sheet still has, licence, email, phone to NULL; the full name in free text; `--dob` / `--set-dob` went with db/048: the person is found by name, `--match` narrows) in matches, closures, events, revisions, activity and audit logs, game rosters, beach rows (entries, `beach_competition_matches`, the tournament matches' referee and scorer `beach_tmatches`), `svrz_games`, the Global tool's cloud copies (`global_matches` summary and bundle, its PDF set to NULL on a hit; with `--drop-files --apply` also the Global store's scoresheet PDFs of that match, found by the copy's key hash; its encrypted backup stays); `--global-key <backup code>` deletes a Global cloud copy by its code (and with `--drop-files --apply` the Global store's files of it; the register keeps the code's hash, by which `--reapply` finds the store's folder again); the person's rows of `club_licences`, `competition_players` / `competition_staff`, `referee_database` deleted; `--match` limits it; scoresheet files listed or removed (`--drop-files`); audited `person.redact`; `--register FILE` keeps a digest line so `--reapply` runs it again after a restore from an older backup (structured fields; free text needs the name again). **Without `--match` it also registers the person for the schedule sync** (db/052, `redacted_people`, 4.10: keyed hashes of the name and of the licence numbers it erased; `--apply` needs `OV_PIN_SECRET`), so the daily sync does not write an erased referee back (F27); the register line carries those hashes for `--reapply`. Not reached: the account itself (account deletion), devices, sent mails, per-account `backup/` files (30 days), the encrypted backups (up to ~6 months, F8) |

### 4.7a Final scoresheet by email (db/021, db/040)

| | |
|---|---|
| **Data** | Sent: the stored scoresheet PDF of the approval of a closed official indoor match (4.12), team names (the schedule's when the game is in it), game number, date, result; for a match with technical remarks (`match_info.remarks_model` 2, 2026-11-22), the technical remarks as text (its correction log's sentences and the events' technical lines, `lib/finalMail.js` `technicalRemarkLines`: Zurich time, plain text, dates of a DOB correction taken out, at most 39 lines; what an older match printed on its sheet); the notices of a missing PDF and of an admin reopen (with the reopen's reason). Kept: `public.match_final_mails` (match, close time, outcome, number of recipients, corrected, tries, next try, whether the reopen notice went; while a round of mails is open, `delivered`: SHA-256 prefixes of round, match, close and address, emptied when it is done), `public.matches.released_at`, `public.app_settings.send_final_email` (on/off, who, when). Referees' optional addresses in `matches.officials[].email` (typed in the match setup); each team's optional contact address as `officials[]` `{ role: 'team contact', team, email }` (match setup, Edit match info) |
| **Whose** | Scorer, referees, club contacts (recipients); players and officials named in the PDF |
| **Recipients** | The closing account and the scorer-approval account; for a game of the imported schedule only, the typed referee addresses (the first 1st and 2nd referee) and the contact address of the club of each of the schedule's two teams (`club_teams` of the schedule's team names, never the typed ones); for every official match, the contact address typed in for each team in the match setup or Edit match info (`officials[]` `{ role: 'team contact', team, email }`, privacy 1.16). One mail per address, at most 12. Missing PDF: the closing account and the admins. Reopen notice: the accounts whose approvals the reopen voided |
| **When** | Only while the switch is on (off by default; admins and indoor competition managers, Settings tab); matches with a game number closed after it was turned on and not released by an admin (release-game), once per close (a reopened and closed again match is mailed again, marked corrected, with the new approval's PDF); without that PDF 2 h after the close it goes without it, and the PDF follows when it is stored (up to 7 days); a mail the hourly budget holds back goes later |
| **Test matches** | `POST /api/scoresheet/test-mail`: the PDF from the request to the caller's own confirmed account address only, for accounts that may score; not stored; its own hourly budget; capped per inbox; the caller's text in the body only |
| **Basis** | (f) delivering the official record to the officials and clubs concerned; the referee address is optional |
| **Processor** | Amazon SES, Zurich (HTTPS API); Migadu until privacy 1.33 |
| **Stored** | `match_final_mails` and the referee and team contact addresses with the match (VM, backups); addresses are never logged (`maskEmail`) and never in the audit log |
| **Who sees the referee and team contact addresses** | Like the rest of `officials`: the match's owner and editors, admins; never public (`lib/publicColumns.js`) |
| **Retention as built** | With the match (FK cascade on `match_final_mails`) |
| **Audit** | `settings.final_email`, `match.final_mail` (number of recipients, corrected, game number, with or without the PDF, a give-up) |

### 4.7b Lookup of a match without an account (number and game PIN, privacy 1.37)

| | |
|---|---|
| **Data** | `POST /api/global/lookup-save`, `lookup`, `delete` (`backend/lib/globalLookup.js`). Per match: the match number (1 to 20 characters), a scrypt verifier of HMAC-SHA256(`OV_PIN_SECRET`, number + game PIN) with a random salt, and the backup key wrapped on the device (AES-GCM; key from the game PIN by argon2id, `frontend/src/utils/globalLookup.js`). No team, name, score, address or PIN in clear |
| **Whose** | The scorers of a match without an account (guest or Global with a cloud backup) |
| **Purpose** | A new device finds the backup of such a match by its number and game PIN, as printed on the match sheet |
| **Basis** | As 4.7 (Global tool, no account): the scorer chose to keep a cloud backup |
| **Stored** | One JSON file per match under `{root}/global-lookup/` on the VM storage volume (CH, Infomaniak), beside the Global store (`global/`, 4.7); no database table; written atomically |
| **Who sees it** | The server operator with file access. A caller who sends the number and the right PIN gets the wrapped key, which is useless without the game PIN. No list, no search |
| **Retention as built** | Entries untouched for 180 days go; the device refreshes its entry with every backup. Deleted with the backup when the match is deleted in the app (`/api/global/delete`). At most 20 entries per number. Wrong PINs: 20 per address (IPv4 address, IPv6 /64), 40 per IPv4 /24 or IPv6 /48 within 10 minutes, then lookups of that number from that network are refused for 10 minutes (pinFailureLimiter, scope `global:<number>`); nothing logged with the PIN or the address |
| **Risk (stated in privacy 1.37, section 7)** | A copy of the disk allows an offline search of all 900,000 game PINs per match, about 14 to 28 CPU-hours per match (argon2id, 32 MiB, 3 passes); then that match's backup (4.7) is readable. The backup code (128 random bits) cannot be guessed. Accepted trade-off: restore with what is on the match sheet |

### 4.8 What is public (no account, no PIN)

| Where | Fields |
|---|---|
| Livescore, live sockets (`LIVE_COLUMNS`) | Team names, short names and colours, scores, sets, serving team, server number, line-ups **by player number**, sanctions and substitutions **by number**, timeouts, venue fields of `match_info`, league, gender, game number. **Beach team names are usually the players' surnames**, so for beach the player names are public |
| `/api/db` without a session (`ANON_DB_COLUMNS`) | Matches as above plus the connection flags. Rosters (names, numbers, flags, bench roles; no DOB) **only for the match whose PIN the caller proved**. `referee_database`: **refused** (401 `OV_SIGN_IN_REQUIRED`, since 2026-11-18). `svrz_games`: game data **including referee and line-judge names and the convocation list** (no DOB: none kept since db/048, the columns dropped by db/049, answered as null to an app that still selects them; **no referee licence numbers**: `referee_1_licence` / `referee_2_licence`, db/051, are not in `ANON_DB_COLUMNS`, 4.10) |
| Relay match list / summary | Teams, status, scores; a match's room id only to the referee-enabled ones or to the venue's own IP (`cloudListsMatch`). Since 1.37 no match without an account (guest or Global) is in the cloud relay list tablets pick from (a venue relay still lists them); the opt-in live screen list (`/api/global/live`) is unchanged |
| Public beach tournament page (`/api/public/beach/t/:slug`) | Only tournaments marked public and not drafts: pair names, **player first and last names and countries**, seeds, ranks, schedule, courts. Never licence numbers |
| Sign-up form's clubs (`/api/public/clubs`, db/025) | Club ids, names and Swiss Volley club numbers (db/063) and their teams' ids and schedule names (`clubs`, `club_teams`): no account, no person, no count. Rate-limited per IP, cached 60 s |
| LED board | Team names and scores |
| Livescore widget and its `<iframe>` pages (`/embed/livescore.js`, `/embed/match/:id`, `/embed/club/:id`, `/embed/team/:id`) | What `/api/public/v1` serves: no player names; a club's or team's games of the day by club id, Swiss Volley club number or Swiss Volley team id. Each match side carries its OpenVolley club id, Swiss Volley club number and team id (public on svrz.ch; no person) |

### 4.9 Saved teams (competition manager) and beach tournaments

| | |
|---|---|
| **Data** | `competitions`, `competition_teams` (name, club, VolleyManager team name). `competition_players`: number, first and last name, **licence number**, libero/captain flags, beach country. `competition_staff`: role, name, **licence number**. No date of birth since db/048 (the `dob` columns dropped by db/049; a `dob` sent is dropped, `lib/savedTeams.js`). Filled also from official match rosters (the save-back, `lib/rosterSaveBack.js`, privacy 1.21 / 1.23): everyone on the roster, players (names, shirt number, licence) and team officials incl. physiotherapist and medic (role, names, licence); the team's latest official match sets the shirt numbers and, owner 2026-11-20, the officials' roles (privacy 1.23); nobody removed, libero/captain flags kept. Since db/058 (owner decision 2026-11-23 no. 2, audit 2611 PERM-04): only from a **closed** match, and only to the team of a club the match's writer is a member of; the other team's managers get a suggestion (`roster_suggestions`: match, side, team name, club and team ids, counts, the writer's and the deciding manager's account ids and times; **no names or licence numbers**, the roster stays the match's) and only their confirmation merges it. A suggestion goes with its match (and so with the match's retention). Beach: `beach_tournaments` (title, venue, city, dates, public flag), `beach_entries.player1/2` = {first, last, **licence**, country}, `beach_tmatches.referee` / `.scorer` (free-text names), results, `beach_tournament_managers`, `beach_tournament_invites` (db/055: co-manager invitations, the typed address, who invited and when; deleted on accept, decline or withdrawal, unusable and swept after 30 days) |
| **Whose** | Players, staff, referees (third parties); the manager |
| **Purpose** | Re-using rosters; running beach tournaments; matching imports by licence number |
| **Basis** | (f) of the club or organiser |
| **Who sees it** | Competition managers and admins of that sport (`lib/manageApi.js`). Indoor scorers (db/037, owner decision 1): only the teams of their own matches of the current season (their clubs' teams, the home opponents in the schedule, the games of the matches they created or edit; a scorer without a club only while the official game is near, at most six games a week, audited `saved_teams.scope`), never an archived competition (`lib/savedTeams.js`). Beach scorers (owner decision 5, PERM-09): only the saved pairs entered in their own published or live tournaments (a tournament match they claimed, or whose scored match they created or edit; `ownBeachTeams`), never an archived competition; a beach competition manager changes or deletes only the beach competitions it owns (`competitions.created_by`, db/055; owner-less ones stay open to every beach competition manager until the owner decides). The public page for public tournaments (4.8). Scorers' devices cache saved teams with licence numbers (`frontend/src/db/savedTeams.js`), cleared on sign-out or account switch |
| **Retention as built** | Until a manager deletes them (delete endpoints exist for teams, players, entries, draws and tournaments). **Account deletion keeps them** with `created_by` NULL (F21). Archived competitions are kept |

### 4.10 Reference data: referee directory and the VolleyManager sync

| | |
|---|---|
| **`referee_database`** | First and last name, country, sport; **no DOB since db/048** (the `dob` column dropped by db/049; never written: `WRITE_DENYLIST`; answered as null to older apps that select it). A shared directory: accounts that score may add a referee (1 to 5 per request, none already there, at most 50 per account and day: audit 2611 PERM-07); changes and deletes are for admins. **db/056: `created_by`, the account that added the row** (read and filtered by admins only; set NULL when the account is deleted), and `created_at`. **Read only by admins and accounts that can score (indoor or beach)** (`server.js` `fillsOfficials`); since 2026-11-18 every other reader is refused (401 without a session, 403 `OV_REFEREE_DIRECTORY` otherwise, `server.js` `REFEREE_DIRECTORY`), and Match Setup offers the picker only in an official match of such an account (not in test, easy or Global matches). Before, anyone read names and country. Same-name referees are no longer told apart by birth year in the picker |
| **`svrz_games`** | Every official game in the window (today −1 to +14 days, `VM_SYNC_DAYS_*`), from VolleyManager: teams, hall and address, league, **1st/2nd referee names, line judges, convocations**, supervision flags. Read-only for clients. Names are public. VolleyManager's birthday of a referee is not read since db/048 (the `referee_1_dob` / `referee_2_dob` columns dropped by db/049; `GET /api/games/today` has no referee DOB). **Since db/051 (openvolley#298, privacy 1.24): the 1st/2nd referee's licence number** (`referee_1_licence` / `referee_2_licence`: VolleyManager `person.associationId`, else `externalId`, `lib/vmSync.js` `refereeLicenceOf`; 4 to 7 digits or NULL). **Not public: read only by admins and indoor scorers** (`server.js` `readsRefereeLicences`), to prefill referee 1 / 2's licence on the sheet (Match Setup's "Load official match", `LoadOfficialMatchModal`); on the sheet it is part of the match record (4.7). `/api/db`: `lib/publicColumns.js` `OFFICIALS_ONLY_COLUMNS`, never anonymous (not in `ANON_DB_COLUMNS`); any other session, or one whose roles cannot be read, gets the rows without them and 400 `OV_SECRET_FILTER` on a filter or order on them. `GET /api/games/today` the same (`lib/clubs.js` `todayGames` `licences`). The device's copy of the today list (`ov:todayGames`, 4.11) does not keep them. `redact-person` erases them with the referee's name and registers the person (`redacted_people`, below), so from then on the sync writes NULL for that referee's or line judge's names and licence number (and leaves the name out of `convocations`) while VolleyManager still lists them (F27). `svrz_sync_log` logs each run (counts, how many places it left empty, redacted errors) |
| **`redacted_people`** (db/052, F27) | The register of people erased on request: **no name and no number**, only keyed hashes (`hash`: HMAC-SHA256 with a key derived from `OV_PIN_SECRET`, HKDF `ov-redacted-person-v1`, `lib/redactedPeople.js`) of the normalised first and last name (`kind` `name`) and of each licence number the erasure removed (`kind` `licence`), with `created_at`. Written by `redact-person` (owner role) for a request without `--match`; read by the sync (`lib/vmSync.js`), which matches a referee's licence, first and last name or display name (every split of its words, both orders) against it. `ov_app` may only read it (db/052, roles.sql); read-only in the Data tab, the hash out of the SQL browser's views, not on `/api/db`. The key is not in the database or its backups, so a dump alone tells no name; with the key, a guessed name can be tested (as for any keyed register). Namesakes of a registered person stay empty in the schedule too (as the erasure treats them). A sync with entries and no `OV_PIN_SECRET` writes nothing (fails) |
| **Purpose** | Suggesting officials; loading an official match with its officials |
| **Basis** | (f). Source: Swiss Volley's public Game Center (since 27.11.2026; before: the terms of the VolleyManager account used, F6) |
| **Retention as built** | Directory: until an admin deletes a row (or `redact-person`). `svrz_games` and `svrz_games_removed`: rows of games before the retention cutoff day (1 July after the last expired season, 4.7) are deleted by the daily retention sweep (`datetime`, else `created_at`), with the referees' names and licence numbers (`svrz_games_removed` keeps no referee data); a row is overwritten when its game number comes back, a registered person's places as NULL (db/052); earlier for one person by `redact-person`. `redacted_people`: as long as the service runs (a request does not expire; no sweep). Sync log: indefinitely (no personal data) |

### 4.11 On the user's device (web, desktop, Android)

| | |
|---|---|
| **IndexedDB `escoresheet` (Dexie)** | Matches, teams, players (with the value beside the name: licence number, or a date of birth the scorer typed), sets, events with state snapshots, sync queue, officials and scorers lists, interaction logs, saved-teams cache, guest teams (`guest_teams`, PR #477: names and numbers, no dates of birth; device only, kept until the user deletes them or clears app data), the rosters teams sent ahead (`game_rosters`, db/023: names, licence numbers; this account's only, cleared at sign-out and account switch, dropped 36 h after kick-off), the licence lists of the account's clubs (`club_players`, db/024: players, scorers and coaches with licence number, names, gender and their lists; this account's only, replaced by each download, cleared at sign-out and account switch), a Global or guest match's final uploads the server refused for now (`global_pending`, Dexie v24, `utils/globalPending.js`: the request as it was, i.e. the sealed final backup, the PDF and, with "Save in the cloud", the readable copy with the match's referee PIN; sent again after the server's Retry-After, deleted once stored, when refused for good or after 7 days; 2611 review SR-4). Written first, synced when online and signed in. **No automatic expiry for matches** (deleted by the user or by clearing app data). Sent sync jobs are pruned after 7 days (`hooks/useSyncQueue.js:110`) |
| **localStorage** | Session token (`api_auth_token`), cached profile (`cachedProfile`, without `dob` since db/048), the account's clubs (`ov:clubs`), today's games of the account's clubs (`ov:todayGames`: schedule fields with the referees' names, **no dates of birth and no referee licence numbers**, `lib/todayGamesCache.js` `KEPT_GAME_FIELDS`), what Home's "Prepare for offline" found today (`ov:offlinePrep`, `lib/offlinePrep.js`: when it ran, the game numbers, the clubs' team names of a roster not sent yet, counts per item; no personal data; read for its day only and removed after it; the copies it fetches are the entries and IndexedDB tables listed here), UI settings (language, display, key bindings), on referee tablets **the referee PIN and match id** (`refereePin`, `refereeMatchId`: F19), the unsent console-log lines (for the same account only), log upload cursor. **All of these per-account entries, and the IndexedDB caches above, are removed whenever a session ends on the device**: sign-out, a session that expired or that the server refused, another account signing in, account deletion; at each start those of another account than the signed-in one (a session that lapsed while the app was closed) (`contexts/AuthContext.jsx` clearLocalAccountData). Tokens of sign-outs whose revocation has not reached the server yet (`ov:pendingSignOuts`, at most 10, at most 90 days): sent again at the next start and when the device is online, then deleted; never used to sign in. `ov_shared_device`: "Shared device" ticked at sign-in (no passkey offer in that browser) |
| **Service worker caches** | The app's own files only (precache, static assets, html). API answers are never cached (`pwa-workbox.js` API_NETWORK_ONLY_ROUTE); the `api-cache` of earlier versions (every API GET by URL, 24 h) is deleted at start and at every session end |
| **Guides and help videos** (Cache Storage `ov-help-files`, `lib/helpFiles.js`) | Saved by "Prepare for offline" (since 29.11.2026): the website's public guide PDFs in the app's language and, only when "Also save the help videos" is on (`localStorage['ov:offlineVideos']`, off by default), the help videos with their posters and one language's subtitles, plus the website's list of them (`/support/offline.json`: file names, sizes, SHA-256). Downloaded from openvolley.app without cookies or any account data (the request is the same for everyone); **no personal data**. Not tied to an account, so not removed at session end; switching the videos off deletes them, "Clear cache" (Options) deletes everything. Web, desktop and Android / iOS app (the WebView's site data) |
| **Local logs** | Console lines in memory and localStorage; interaction logs in IndexedDB (`utils/comprehensiveLogger.js`), downloadable by the user. Uploaded only when signed in (4.12); a summary of the last 2 hours goes with a support request when "Include diagnostics" is ticked (4.13). The referee, bench and livescore apps keep their errors and warnings in memory only, for the same diagnostics |
| **Desktop app (Tauri)** | Same web data in the app's webview profile. **Automatic match backups** as JSON files in `~/.local/share/OpenVolley/backups` (Linux) or `%APPDATA%\OpenVolley\backups` (Windows), mode 0700/0600 (`src-tauri/src/backup.rs`). They hold names and DOBs, **without PINs** (`utils/nativeBackup/redact.js`). Rotation: 30 days, at most 500 files and 64 MB per match (`utils/nativeBackup/rotation.js`). **Copies on a USB stick** when the scorer asks ("Copy to stick now", `src-tauri/src/stick.rs`): the same files, encrypted with the game PIN and referee PIN (test matches plain), in `<stick>/OpenVolley/`; they stay on the stick until someone deletes them |
| **Android app (Capacitor)** | Same web data. Native backups go to the **public Documents folder** (fallback: app external or private folder). They **survive an uninstall** and on Android 10 and older **other apps can read them** (F9). `android:allowBackup="true"`, so Android may copy app data (IndexedDB with rosters) into the user's Google backup (F9) |
| **LAN relay (desktop app at a venue)** | Rust relay (`src-tauri/src/relay.rs`, port of `electron/lanRelayCore.cjs`) serving tablets on the local network or the laptop's own hotspot/Bluetooth network. Match data **in memory only**; full bundle (names, no DOB/signatures/officials) only to tablets that proved a PIN. Hotspot name and password are random, generated per run on the device (`netshare/creds.rs`). Nothing leaves the LAN except the cloud sync when the scorer is signed in |
| **Firewall / hotspot** | The Windows installer adds one inbound rule (this program, TCP, local subnet only) (`src-tauri/src/firewall.rs`). Linux hotspot profiles are volatile (`netshare/linux.rs`). No personal data involved |

### 4.12 Uploads to cloud storage (`STORAGE_ROOT` on the VM)

| Bucket / path | Content | Who can read | Retention as built |
|---|---|---|---|
| `backup/{userId}/backups/backup_g{n}/...json` | Full match backup from the scorer's device: rosters with DOB, signatures, events (`utils/logger.js:553`) | The uploading account | **30 days**, daily sweep of all of `backup/` (`server.js` `storage.sweep`), paused while the host backup is stale. Deleted with the account. Only an account with a role (scorer, referee, manager or admin, either sport) may upload; at most `STORAGE_BACKUP_ACCOUNT_MAX_MB` per account |
| `backup/{userId}/logs/game_{n}/logs_*.txt` | The scorer app's console lines (may contain names, game numbers, errors) (`utils/logger.js:474`) | The uploading account | **30 days**, the same daily sweep (paused while the host backup is stale; F4, fixed 2026-11-13). Deleted with the account. Uploads need an account with a role, as above |
| Guest match (the Swiss "New match" signed out, since PR feat/guest-new-match) | Same files and rules as the Global row below (`usesKeyStore`, frontend `domain/matchKind.js`): backup and final PDF under the match's random key, no account, no DB row; relay room local (`lib/relayLimits.js` `relayRoomIsLocal`). Match setup offers no saved teams, club lists, sent/uploaded rosters (remote search) or referee directory in it (`isGuestMatch`); public `svrz_games` columns and the on-device Einsatzliste import only (PDF or photo, both read on the device) | As Global | As Global |
| `global/{key[0:2]}/{key}/backup.json`, `scoresheet-final.pdf`, `scoresheet.pdf` | The Global tool (no account): full match backup (rosters with DOB, signatures, events; written like every backup file, `utils/backupFile`: no PINs or session ids, encrypted with the match's referee PIN and the league's recovery key, the connection PINs inside) and the finished PDF, under a random 128-bit key the app made for the match (`utils/globalCloud.js`, `lib/globalStore.js`, `POST /api/global/{save,load}`) | Whoever holds the key (the "backup code" shown in Match Setup with the referee PIN): the PDF with the key alone, the backup with the key and the referee PIN (or the recovery key); no list, no search; the operator has file access on the server | **180 days after the last change** (sweep in `lib/globalStore.js`, at most hourly, on a request and on server.js's timer); server backups keep a copy up to ~6 months longer. Caps: 12 MiB a file, 40 MiB a key, 20000 keys, 4 GiB, and the storage volume's free-space floor (`lib/storage.js`). Anonymous: rate limit per IP only. Not in the database, not in the manager. Tests: `backend/tests/globalStore.test.js`, `global.e2e.test.js` |
| (memory only) the live screen for TVs | Any match (league, test, Easy, Global; OpenBeach too), opt-in per scorer device with a shared 8-character live screen code (`utils/globalLive.js`, Options > Live screen); in OpenBeach team names are usually the players' names: each relay live update of a Global match carries the code, and `lib/globalLive.js` keeps a court summary: team names, short names and colours, points, sets won, finished sets' points, serving team, match status, timeout / set break, hall, scheduled time, game number. Never players, staff, officials, line-ups, sanctions, remarks, signatures, PINs or the room key (a court id is a hash of it) | Anyone with the code: `openvolley.app/tv/<code>` (redirect to the backend's `GET /tv/<code>`, plain HTML for smart TVs, `lib/tvPage.js`), `livescore.openvolley.app/?t=<code>` and `GET /api/global/live/<code>` (CORS *); no list of codes. Other routes in: a venue relay (Node `server.js --local`) forwards its courts to the cloud (`OV_GLOBAL_LIVE_FORWARD`, default the cloud, 'off' to stop; summary fields only, `pickLiveSummaryFields`), the desktop app POSTs its court itself (`utils/globalLivePush.js`; its Rust relay forwards nothing and keeps its own courts, in memory, for the TVs on its Wi-Fi: `src-tauri/src/global_live.rs`, `GET /tv/<code>`). One court per match by a court token (a Global or guest match: SHA-256 of its `globalKey`; a match with a game PIN: an HMAC of its seed key keyed with the game PIN, which every scoring device of it knows and the public does not, so a second tablet or a restored device keeps the court (2611 review, SR-3); else SHA-256 of the match's random `liveSecret`, made on the device and never relayed; never the public seed key alone), one court per relay room (the desktop app's relay too, whose court ids are keyed per app start, as the Node relay's); a court the relay proved (the room key's own token from apps up to 26.11.x, the server's token of a room that sent none, or a room that proved the database row's game PIN, for its own court only) takes no HTTP push (409) and no other room. A court only HTTP pushes feed (the desktop app's push, a venue relay's forward) is bound to nothing: OpenBeach up to 3.1.1 and OpenVolley up to 26.11.5 make its token of the public seed key (league, test, Easy and OpenBeach matches), so whoever works it out can overwrite that court (its scorer's next update puts it back); a later app's token comes from the match's game PIN or `liveSecret`, which the public cannot work out (OpenBeach: from its release after 3.1.1). A code with a listed court shows its listed courts only (owner decision 8, 23.11.2026) | In memory only: 45 min after the match ended, 3 h after the last update (15 min for an unproved court posted once), or at a restart. Caps: 1000 codes, 24 courts a code (a new court replaces only an ended or stale one, a relay court also an HTTP court posted once: never one being scored), new codes 12/h per /64 and 36/h per /56, new courts 120/h per /64 and 360/h per /56, and per relay room 4 new codes and 8 new courts an hour (a room that proved its game PIN: per room only); refusals in the internal `/health` (`globalLive`); GET rate limit 600/min per IP. Only the room's owning socket feeds it, Privacy policy 1.18. Tests: `backend/tests/globalLive.test.js`, `globalLive.relay.test.js` |
| `scoresheets/{date}/game{n}_{key}[_final].json/.pdf` | The finished scoresheet (rosters with DOB, signatures, officials, events) (`utils/scoresheetUploader.js`) | The uploading account (owner records under `.owners/`); the PDF also admins and the sport's competition managers in the manager's Scoresheets tab, each opening audited as `scoresheet.read` (`lib/scoresheets.js`) | **Like the match record (4.7):** the daily retention sweep removes the day folders (`{date}/`, `beach/{date}/`) before the cutoff day with their `match_scoresheets` rows. On account deletion the file stays until then; only the admins and competition managers can still open the PDF |

### 4.13 Support and the legacy mail routes

| | |
|---|---|
| **`POST /api/contact`** (support/feedback form in both apps, and openvolley.app/support) | Since 2026-10-29 (`lib/contact.js`): type, area (a help section), support type, severity, whether a match is running right now (`matchRunning`; the app ticks it when the device scores a match in progress, the user can untick it), the message, the email (required: the Reply-To), the page URL without query or fragment, user agent, app version, platform, language; optionally up to 5 attachments (10 MB together) and, **only when "Include diagnostics" is ticked** (pre-ticked for support, i.e. a bug report or a question, unticked for feedback and requests; the user can untick it, and "Show what is sent" shows the exact text), the **diagnostics report** as the part `diagnosticsFile`: a UTF-8 text file `openvolley-diagnostics-<YYYYMMDD-HHMM>[-g<game>].txt` of at most 2 MB (the app cuts the oldest timeline lines; the backend takes up to 3 MB, not counted in the 5 files / 10 MB; body limit 14 MB) made on the device by `utils/diagnosticsCollect.js` + `utils/diagnosticsReport.js`: (1) summary: app, version, platform, OS, user agent, desktop / Android / PWA / browser, screen and window size, display mode, languages, local time and time zone, the relay's clock offset, online state, sync and relay / tablet connection state, unsent sync jobs and their last errors, storage estimate, diagnostics-mode state, random device id, **account id** when signed in; (2) the open (or last) match: game number, local and cloud match id, type, status, team names, coin toss, set scores, serving team, current line-ups (shirt numbers), time-outs and substitutions of the set, event count and the last 30 events (type, set, score, time; a remark by its length), the server's block (moved / closed / refused) and whether the device holds a scorer claim (never its value), unsent writes; (3) a **timeline of about the last 2 hours** (at least the current page load, at most 12 h back, at most 5,000 lines) merging the **activity log** (4.17) and the **interaction log** (4.17: taps with the element's visible text or label, key names outside fields, which field was typed into and how many characters, never the text; a password or PIN field only as "typed into a password or PIN field"; screens, background / foreground, online / offline, page loads, the scoreboard's debug lines); (4) the app's last 200 errors and warnings with stack traces (logger buffer, `app.error`, uncaught errors); (5) in the desktop app, where its log files are (they are not read). The whole text is redacted on the device: the PINs, session tokens and scorer claims found in the app's storage and match rows are replaced wherever they appear, and so are email addresses, phone numbers, JWTs, bearer tokens, "pin=… / token: …" pairs, data URLs (signatures), token-shaped strings and URL queries; free text keeps no PIN-like digits (`redactFreeText`, `redactScreenText`). The referee, bench and livescore apps send the summary, their connection state and their in-memory error trail (`utils/diagnosticsInfo.js`; they keep no activity or interaction log, but report their errors to the error tracker, 4.18). Older app versions send the short `diagnostics` JSON instead (app version, platform, display mode, screen size, online state, the open match's game number, the last 20 console errors, PIN-like numbers and URL queries removed); the app still sends it when the report cannot be made. The report is attached to the mail as `.txt` with a body row `Diagnostics: attached (N lines, X KB)`; when sending fails, "Download diagnostics" saves the same file for the mailto. Sent as ONE mail from `MAIL_FROM` (noreply@) to `CONTACT_EMAIL` (support@, read by FreeScout at support.openvolley.app), Reply-To the user; no copy to the user (FreeScout's auto reply). The mail's subject and its `X-OpenVolley-Priority` header carry the priority (P1-P4, from the match running, the severity and the type), the area and the type, never the message. The log line holds type, area, priority, the **masked** email, the attachment count and whether a diagnostics report came, never the message or the report. Without mail settings the form answers 503 and the app offers a mailto (F12, fixed for this route) |
| **`POST /api/match/send-info`** | Signed-in scorers only: sends the game number, teams, date, venue and the game PIN (checked against the stored one, which is kept hashed) of a match the account created or edits to the account's own confirmed address, like the account mails (Amazon SES since privacy 1.33; Resend only on a server without any mail account). Nothing from the request goes into the mail |
| **`POST /api/match/send-pin`** (privacy 1.25) | Signed-in scorers only, on request from the PIN notice shown once right after Create match: sends the game PIN of a match the account created or edits, with its game number, teams, league, date and time from the stored match, to the account's own confirmed address, via Resend (US). No address is read from the request. The game PIN is stored hashed (`lib/pinHash.js`), so the app sends the PIN it shows and the server mails it only if it matches the stored one (else 409 `OV_PIN_MISMATCH`). `EMAIL_RATE_LIMIT_MAX` (3/min) per address and per account; the log line of a failed send carries the request id only, never the PIN or the address (`lib/matchPinMail.js`). The notice's other way, "Open in mail app", is a `mailto:` handled by the device's email app: nothing of it reaches the server |
| **Mail to support@** | Migadu mailbox; the support form's mail is also sent through Migadu (`SMTP_*`); only a mail Migadu does not take (its daily quota, an outage) goes through Amazon SES (`SES_*`), with a `[Contact]` warning in the log. Kept as long as the operator keeps the mail (no rule yet: decide one, e.g. 2 years) |
| **Basis** | (b) / (f) |

### 4.14 Logs on the VM

| Log | Content | Retention |
|---|---|---|
| Error reports (`error_events`, 4.18) | The server's own errors as error reports: message, frames, route, request id; no content, no IP, no account | 90 days |
| Backend stdout (Docker `json-file`) | Value-free request logs (status, error code, table, request id; `lib/opsLog.js`), connection counts, sweep and sync results (the retention sweep: counts only), the contact line above (masked address), masked mail recipients; per-message relay lines folded into a per-minute summary | Size-based rotation: 10 × 20 MB per container (`deploy/compose.yaml`). Time span depends on traffic (days to weeks) |
| Postgres log | Statements slower than 500 ms and failed ones, **without their bind parameters** (`log_parameter_max_length=0`, `log_parameter_max_length_on_error=0`; F11, fixed 2026-11) | Same 10 × 20 MB rotation |
| cloudflared, Caddy | Tunnel status; Caddy has no access log | Same rotation |
| Cloudflare (edge) | IPs, URLs, user agents of every request | Cloudflare's own retention (processor terms) |

### 4.15 Backups

| Stage | What | Retention as built |
|---|---|---|
| VM (CH, Infomaniak) live data (since 18.11.2026) | Postgres (`/data/openvolley/pg`) and the storage volume (`/data/openvolley/storage`: scoresheets, per-account backups, Global files) on **LUKS2 volumes** (aes-xts-plain64); the key is not on the VM (lenovoserver + NAS, sent over ssh to unlock, `deploy/README.md` Encryption at rest). Not covered: FreeScout (`/opt/freescout`, support mail) and container logs on the root disk | Live data |
| VM (CH, Infomaniak) `backup-openvolley.sh` | Hourly `pg_dump` of the whole database; nightly tar of `storage/scoresheets` and of `storage/backup` files changed in the last ~26 h. GPG-encrypted to a public key; the private key is never on the VM | DB dumps 48 h (`OV_DB_KEEP_MIN=2880`), file tars 7 days (`OV_FILES_KEEP_DAYS`) |
| NAS at home (CH), via lenovoserver `ov-backup-pull.sh` (since 09.11.2026; before: `nas-pull.sh`) | lenovoserver copies the encrypted files every hour from the VM to the NAS over Tailscale; the VM holds no key to the NAS. FreeScout's nightly dump (GPG to the same key) goes the same way | DB dumps 30 days, file tars 90 days; **plus btrfs snapshots 7 daily / 4 weekly / 6 monthly** (`nas-pull.sh:10`) |
| lenovoserver (CH) `restore-test.sh` | Weekly: decrypts the newest dump into `/dev/shm`, restores into a throwaway Postgres, checks, tears down | Nothing kept but a row-count floor file |

So **a record deleted from the live database can stay in the encrypted backups
for up to about 6 months** (the monthly NAS snapshot that still holds a 90-day
file tar). The policy must say so (F8).

### 4.16 Downloads and update checks

| | |
|---|---|
| `get.openvolley.app` | Static (APT repo, F-Droid repo, install page, desktop `latest.json`). Via Cloudflare Tunnel to Caddy on the VM, no access log |
| Desktop updater | Fetches `https://get.openvolley.app/desktop/latest.json`, falling back to GitHub. 60 s after start, every 6 h, at sign-in, on demand; never during a live match (`src-tauri/src/updater.rs`). Sends nothing beyond the HTTP request (IP, user agent) |
| Android | Installed from an F-Droid client: never checks on its own. Sideloaded: asks once (default off). Only with **yes** does it read `get.openvolley.app/fdroid/repo/index-v2.json` at most every 24 h (`utils/androidUpdate.js`). This is consent (a) |
| `app.openvolley.app` home page | On a desktop OS (outside the desktop app) the browser fetches `api.github.com/repos/Lucanepa/openvolley/releases` to link the newest installer (F14) |
| `app.openvolley.app/dictate`, Real match view (privacy 1.38) | Embeds the volleyballarena.tv replay player (an iframe; only `/dictate/*` may frame it, `csp.js` `WATCH_VIDEO_ORIGIN`). Nothing loads from volleyballarena.tv until the user taps "Load the video from volleyballarena.tv"; then the browser sends its IP to volleyballarena.tv |

### 4.17 Activity log and event history (2.4.0; db/015, db/016)

| | |
|---|---|
| **Event history** (`event_history` in IndexedDB; `events.voided_*` + `event_revisions` on the server) | Every undo, delete, edit and restore of a match event: the event row before (and after) **without** the state snapshot, the reason (undo, decision change, manual adjustment, forfeit reversal, reopen set, roster reopen), time, random device id, app version, account id. Server: an undone event is marked voided, never deleted; the revision rows are append-only for the app (`db/roles.sql`) and live as long as the match (part of the match record). Owner / editors write them (`lib/eventRevisions.js`); admins read them (`GET /api/admin/matches/:id/revisions`). Account deletion clears `voided_by` / `actor_id` |
| **Closed record of a reopened match** (`public.match_closures`, `db/039`) | When an admin reopens a closed match, the server keeps the record as it was closed: status, approval (with the drawn signatures it holds), final score, winner, set and match results, sanctions, remarks, signatures, manual adjustments, officials, coin toss and the sets; when the match closes again, the same fields as it closed again. Who closed and who reopened it (account ids, cleared when the account is deleted), when, and the admin's reason. No PINs. Written by the database triggers only, part of the match record (deleted with the match); admins read it (`GET /api/admin/matches/:id/closures`). `matches.first_closed_at`: when the match first closed; such a match is deleted only by an admin |
| **Activity log** (`activity_log` in IndexedDB and on the server) | One entry per scoring action, correction, set start/end, match status, signature (role only), remarks (**length only**), manual change (sensitive fields such as DOB as "changed"; a technical remark by its kind only, `action`, never its text), roster change (number only), sync error (HTTP status, code, request id), app start/update/quit, app error (message, top 5 `file:line` frames), backup error, a roster photo read in Match Setup (`photo.read`, privacy 1.32: time, outcome code, counts of rows / fields to check / struck rows, processor cores, memory, recognition workers, page turned; since 27.11.2026 the time per stage (engine, page, handwriting, rest), which reader read the handwriting (`onnx` / `tesseract`) and the list's language picked (`de` / `fr` / `it` / `other`); typed keys only, never the photo, a name, a number or any text read from it), sign-in/out. Each with random device id (`ov.deviceId`), app version, platform, account id. Sanitized twice (allowlist per kind, typed keys for `photo.read` (`ACTIVITY_TYPES`), key denylist, no data URLs/JWTs, 4 KB): `domain/activitySummary.js`, `lib/activitySanitize.js` |
| **Who reads it** | The match's owner and editors (`GET /api/activity?match=`, only what the match's scorers uploaded); admins (console tab Activity, CSV/NDJSON export). Not reachable through `/api/db` |
| **Retention as built** | Device: uploaded rows 180 days and at most 100,000 rows; rows still to upload kept below 200,000 (`utils/activity/writer.js`). Daily files `OpenVolley/logs/activity-YYYY-MM-DD.jsonl` (desktop: `src-tauri/src/activity.rs`, Android: Documents, **survive uninstall** like the backups): 30 files, 50 MB. Server: match entries 24 months after the event, or deleted with the match (trigger); entries without a match 90 days (`purgeActivity`, daily). Delete on request: `DELETE /api/admin/activity?match=|account=` (audited `activity.delete`). Account deletion: entries without a match deleted, match entries kept with `account_id` / `uploader_id` cleared |
| **Interaction (click/key) log** | `interaction_logs` in IndexedDB only, **never uploaded** on its own (the masked technical log is another log, 4.19); password and PIN fields are never recorded; 30 days, 50,000 rows; exported by the user (options → diagnostic log, match-end ZIP). The scoreboard's debug lines are in it too (category `debug`), and since the support diagnostics also background / foreground and online / offline. **Leaves the device only inside a support request's diagnostics report** (4.13), as one-line summaries of about the last 2 hours without any typed text |
| **Desktop log** | `desktop.log` in the same folder (tauri-plugin-log): app start, updates, popups (URLs without query), tablet count changes; never PINs, tokens or hotspot credentials. 5 MB × 5 files |
| **Basis** | (f) integrity of the official match record and troubleshooting; (b) for the scorer's own account |

### 4.18 Error reports (db/050, privacy 1.22, owner 2026-11-19)

| | |
|---|---|
| **What** | `error_groups` (one row per distinct error: fingerprint of product, source, kind, error name, message with ids/numbers masked and the top frame without the build hash; counts, first/last seen and version, triage state, alert state) and `error_events` (the stored reports). `lib/errorTracker.js`, `lib/errorAlerts.js` |
| **From the devices** (`POST /api/errors`, every page and app, **also without an account**) | Error message (≤ 500 chars), error name, frames (≤ 20, `file:line:col`, origin and query removed), the view (scorer screen or page path, ids masked), the last ≤ 20 steps (screens, buttons by their test id / role, **never their text or typed values**; fetches as method + path + status + ms + request id), product, tool, app version and build, platform, OS name and version, browser or web view and version, runs as (tab / installed web app / desktop / Android / iOS app), device model when the system names it, Point Hub flag, screen and window size, device pixel ratio, language, time zone, online state, random device id (`ov.deviceId`, the activity log's), random visit id, the open match's external id, the request id. **Account id only from the request's own valid session** (never the body). Sanitized on the device and again on the server (`redactText`: PINs and long digit runs, e-mail addresses, dates, bearer/JWT tokens, `key=value` secrets, URL queries, Postgres `Key (col)=(value)` values, long tokens; denied keys in data). **No IP stored**: per-address rate limits in memory only. The user can switch reporting off (Options › Support and feedback) |
| **From the server** | Its own errors (route catches, layer errors, manage catch, failed jobs, unhandled rejections, uncaught exceptions): message, frames, the route (method + path, ids masked), request id, status; no request content, no account |
| **Who reads it** | Super admins only, in the manager's Errors tab (`/api/admin/errors*`): groups, breakdowns, the reports with the member's name, e-mail, roles and clubs (reading reports that name members is audited `errors.read`; triage `errors.update`; delete on request by device or account `errors.delete`). Not in `/api/db`; read-only in the Data tab; `ov_read` view for the operator |
| **Alerts** | A digest of new groups, regressions and groups still happening a day later (≤ 6 an hour, one group ≤ once an hour): mail to `ERROR_ALERT_EMAIL` (admin@openvolley.app, a Migadu mailbox; sent via Amazon SES since privacy 1.33) with roles and clubs of the accounts concerned, **never names or addresses**; ntfy push to the operator's phone through the operator's own ntfy on lenovoserver (CH), reached over Tailscale (`NTFY_ADDRESS`): title, error message, tool, OS, version only; a bell notice for every super admin. Audited `errors.alert` (counts only) |
| **To Anthropic** (privacy 1.40) | *Automatic* (`lib/errorFixRequest.js`, off unless `ERROR_FIX_URL` and `ERROR_FIX_TOKEN` are set; at most 10 requests a day, audited `errors.fix_request`): anonymous, by known forms only: error kind (which tells an app's error from the server's), an engine's, React's or Postgres's own sentence with the program's own names (any other message left out; the one limit: `docs/error-autofix.md`, "What remains"), program file and line, product, tool, version, build, OS and browser with main version, runs as, counts, new or back, only guests' devices or not, the group's id. Never the account, roles, clubs, device, visit, match, request, page, steps or data. *By hand*: what the owner shows Claude Code while debugging, not made anonymous. Anthropic Ireland, Limited, processing also in the USA; model improvement off in the owner's account, 30 days |
| **Retention as built** | Events 90 days after they were received (`purge`, daily), and of a group only its newest 7,000; groups with no events 180 days after last seen, whatever their status (db/054); account deletion deletes the account's events (`lib/auth.js` ownedTables). At most 500 stored events per group and day; a report without a session opens at most 20 new groups an hour per address (200 in total); past `OV_ERRORS_MAX_BYTES` (512 MB) reports are only counted, and reports without a session past 60 % of it; the Errors tab deletes the errors only reports without a session fed (not those marked important) |
| **Basis** | (f) troubleshooting, security; opt-out in the apps (right to object) |

### 4.19 Technical log and "Send to support" (db/068, privacy 1.34 / 1.35, owner 2026-12-08)

Owner: "a technical log that logs every button, click, press etc for debugging
reasons"; always on for signed-in devices, "Send to support" on every device,
both kept 90 days ("it's not for reselling or ad or anything, just debugging"). Then: OpenBeach's manager too, and the privacy text says the device keeps 7 days (1.35, "written like it's not a big deal"); no switch to turn the log off (owner: "no").

| | |
|---|---|
| **What** | One JSON line per observation (`frontend/src/diagnostics/`, `docs/diagnostics-mode.md`). The **light level** (always on in the scorer app, `main.jsx`, and the managers of OpenVolley, `manager-main.jsx`, and OpenBeach, `manager-beach-main.jsx`, since privacy 1.35; not the OpenBeach scorer app, not the referee, bench or livescore apps): what was tapped or clicked (`ui.click`: the element's test id, help id, id, or a label or button caption **without digits**; never a field's or a row's text), keys pressed **outside text fields** (`ui.key`: the key's name, e.g. Enter, Escape, and modifiers; nothing typed into a field), dialogs opened and closed (`dialog.open` / `dialog.close`: a title without digits and a hash of the text, never the text), scorer actions (`action.*`: point, time-out, substitution ..., timings), page loads, hides, shows and app reloads (`page.*`: path without query, app version, platform, user agent, screen and window size, language) and errors on the page (message, file, line). Each line carries the page load's random id, its line number and the action number. **Diagnostics mode** (opt-in, Options › Logs) adds layout sizes, CSS variables, service worker states, render and database timings (unchanged, 4.11) |
| **Masking** | On the device (`diagnostics/redact.js`: no key named pin, password, token, signature, email, phone ...; no PIN-like digit run, also grouped; no data URL, JWT, URL query; strings ≤ 120 characters) and for the click log again on the server (`lib/supportLogs.js` `checkClickLine`: `lib/errorTracker.js` `cleanData`: PINs and long digit runs, e-mail addresses, dates, tokens, denied keys; only the light kinds; ≤ 4 KB of data a line) |
| **On the device** | The same store as diagnostics mode: browser and Android app IndexedDB ring `openvolley-diagnostics` (50,000 lines, 7 days); desktop app `diagnostics-YYYY-MM-DD.jsonl` in the log folder (20 MB a day, 7 files). The light log writes there too, so "Send to support" has something to send. Lines waiting for the upload: IndexedDB `openvolley-click-queue` (at most 5,000; emptied when a session ends, `contexts/AuthContext.jsx`; another account's lines are never sent) |
| **Background upload** (`POST /api/click-log`, signed in only) | Only while a session is stored on the device: the light lines, in batches (every 60 s, at 200 lines, and on page hide by `fetch` keepalive), with the account (from the request's own session, never the body), the random device id (`ov.deviceId`), app (indoor, or beach for OpenBeach's manager), tool (scorer or manager), app version and platform. **A device without an account sends nothing in the background.** Per account 30 requests a minute and 30,000 lines a day, per address 240 requests a minute, ≤ 500 lines and 512 KB a request; **no IP stored**. Table `public.click_log` |
| **"Send to support"** (`POST /api/support/logs`, **anyone**, signed in or not) | Only when the person presses Send (Options › Logs in the scorer app; the manager's header › Logs): the newest ≤ 20,000 lines / 3 MiB of the device's log as it is on the device (light lines, and diagnostics mode's lines if it was on; desktop: the newest 2 days of files, `diagnostics_read`), stored **gzipped as sent, never parsed**, with the person's note (≤ 500 characters), device id, app, tool, version, platform, the account when signed in, and a reference code shown to the person (`K7QF-3MXA`). Per address 5 an hour, per account 10 an hour, without an account 60 an hour in all; a ceiling of 1 GB stored (`OV_SUPPORT_FULL`). Table `public.support_logs` |
| **Who reads it** | Click log: admins, in the manager's Activity tab ("What": taps and screens, or everything with them, in one time order with the activity log; search by account or device; a read naming an account or a device is audited `activity.read`; the CSV / NDJSON export only with email addresses when ticked, audited `activity.export`). Support logs: super admins, in the Errors tab › Support logs (a list naming accounts and each download audited `support_log.read`, delete audited `support_log.delete`). Not in `/api/db`; read-only in the Data tab |
| **Purpose** | Only finding and fixing bugs; never ads, never sold or shared |
| **Retention as built** | **90 days**: click lines from when they happened on the device (older ones are not taken), support logs from the upload (`supportLogs.purge`, daily). Account deletion deletes both (`ON DELETE CASCADE`, `lib/auth.js` ownedTables). Delete on request: the Activity tab's delete with "What" set (`what=clicks|all`, audited `activity.delete`), a support log in the Errors tab |
| **Basis** | (f) troubleshooting |

## 5. Processors and transfers

| Recipient | Role | Country | Transfer basis to cite | Action |
|---|---|---|---|---|
| Infomaniak Network SA | Hosting (VPS: database, file storage, helpdesk, download page) | CH | — (Switzerland) | DPA in force since 09.11.2026 (Infomaniak's standard DPA, FADP Art. 9 / GDPR Art. 28; copy kept by the operator). Sub-processor changes are announced by email, 30 days to object |
| ~~Hetzner Online GmbH~~ | ~~Hosting (VM, disks)~~ | DE | — | No longer used since 16.10.2026 |
| Cloudflare Inc. | CDN/Pages, DNS, Tunnel, TLS termination | US (global edge) | Swiss-U.S. DPF (Cloudflare is certified; check) and/or SCCs in Cloudflare's DPA | The DPA is part of Cloudflare's self-serve terms; keep a copy |
| Amazon Web Services EMEA SARL (Amazon SES) | Sending the apps' mails (privacy 1.33) | Processing in CH (eu-central-2); company LU, parent US | AWS DPA (SCCs) / DPF | Check the contracting entity on the AWS invoice |
| Migadu | Mailboxes, the support form's mail | CH (check the server location) | — | Check their DPA / terms |
| Resend Inc. | None in production: `RESEND_API_KEY` is not set (2026-11-27) | US | DPF/SCCs | No longer in privacy section 15 (1.33); list it again before setting the key; F13 |
| GitHub Inc. | Downloads, release list | US | Own controller (visitors go to GitHub) | Mention it as a third party with its own privacy statement |
| F-Droid | App catalogue | Own controller | — | Mention it |
| Swiss Volley (public Game Center, www.svrz.ch) | Source of schedule and referee data | CH | — | Public data since 27.11.2026 (F6: the login is no longer used) |
| Tailscale | Network for the backup pull; sees no content (WireGuard end-to-end, files are GPG-encrypted) | US | No personal data | No mention needed |
| Uptime Kuma pushes | Status only | Operator's own | No personal data | — |

Not in use: Supabase (left in 2026-10) and PocketBase. No code talks to
Supabase any more; in 2026-11 the copy of its old vm-sync Edge Function
(`backend/legacy/`), the `VITE_SUPABASE_*` lines of the release workflow, the
Supabase MCP config and the Supabase-era database helpers (db/043) were
removed. The old Supabase project no longer exists: its host name stopped
resolving (checked 15.11.2026, NXDOMAIN on public resolvers), and the
`VITE_SUPABASE_*` GitHub secrets and Cloudflare Pages variables were removed
the same day. Its anon key stays readable in the public git history but opens
nothing. The PocketBase relay backup
(never configured) was removed from the code in 2026-11 (server, app restore
source). Neither is a recipient.

## 6. Retention as built: summary

| Data | Kept |
|---|---|
| Account, profile | Until deleted by the user; no inactivity limit |
| Sessions | 30 days sliding, max 90 days |
| Reset / confirmation links | 60 min / 24 h, rows gone 7 days later |
| Rate-limit / lockout counters | Memory; and per email address (SHA-256 key) the failed sign-ins of 24 h in `auth.sign_in_failures` (db/057), deleted with a new password, the account or the hourly sweep |
| Known sign-in sources (`auth.sign_in_sources`, keyed HMACs, at most 20 an address) | 60 days after the last sign-in or link from there; with the account |
| Device: refused final uploads of a Global or guest match (`global_pending`) | Until stored, refused for good, or 7 days |
| Audit log | Indefinitely (no personal data in the retention and redaction entries) |
| Event history (undone / corrected events) | With the match (part of the record) |
| Activity log (server) | Match entries 24 months or with the match; others 90 days; delete on request |
| Activity log (device) | Uploaded rows 180 days / 100,000 rows; daily files 30 days / 50 MB |
| Error reports (server, db/050, db/054) | Events 90 days, at most the newest 7,000 of a group; groups without events 180 days; with the account (its events) |
| Interaction (click) log (device only) | 30 days / 50,000 rows |
| Technical log (server, `click_log`, db/068) | 90 days from when it happened; with the account; delete on request (Activity tab) |
| "Send to support" logs (`support_logs`, db/068) | 90 days from the upload; with the account; deleted one by one in the Errors tab |
| Technical log / diagnostics (device) | Ring 50,000 lines / 7 days (browser, Android); desktop files 20 MB a day, 7 files; upload queue ≤ 5,000 lines, emptied at session end |
| Match records (cloud), with events, revisions, closures, remarks | The season + `retention_years` seasons (db/042, default 2), then the daily sweep (`lib/retention.js`); closed matches read-only; redaction on request: `scripts/redact-person.mjs` |
| Saved teams, beach tournaments | Until deleted by a manager (kept after the creator's account is deleted) |
| Rosters sent ahead (`game_rosters`) | Content: until accepted by a scorer; row: 14 days after the game |
| Club licence lists (`club_licences`) | Imported rows: until the next upload of that list, the list's deletion or the club's deletion; rows added by hand: until the list's deletion or the club's deletion (an upload containing them makes them imported rows) |
| Referee directory | Until an admin deletes a row |
| `svrz_games` (referees' names and, since db/051, licence numbers; every region since 30.12.2026, from 04.12.2026 SVRZ games only) | Like the match records (rows of games before the cutoff day); one person earlier by `redact-person`, and kept empty by the sync after that (db/052) |
| Register of people erased on request (`redacted_people`, keyed hashes only) | As long as the service runs |
| `backup/…/backups/` files | 30 days |
| `backup/…/logs/` files | 30 days |
| Scoresheet files | Like the match records (day folders before the cutoff day) |
| Club licence lists | Past seasons deleted daily (db/037) |
| Container logs | 10 × 20 MB per container (size-based); Postgres without bind parameters |
| Backups | 48 h / 7 days on the VM; 30 / 90 days on the NAS + snapshots up to ~6 months |
| Device: IndexedDB matches | Until the user deletes them |
| Device: desktop/Android backup files | 30 days, ≤ 500 files and 64 MB per match |
| Relay (cloud and LAN) | Memory; cloud rooms dropped 24 h after the last activity (`server.js:835`). The cloud relay keeps a room key's first game PIN and the random device id of its first sync as long, 24 h after the key's last sync, take-overs included (`roomOrigins`: a new matches row under the key needs that PIN, or comes without a PIN from that device); a restart forgets them |

## 7. Findings (gaps between the code and "as long as needed, delete on request")

| # | Severity | Finding | Where | Suggested fix |
|---|---|---|---|---|
| F1 | High | **Referees' dates of birth go to any signed-in account.** Sign-up is open to anyone and gives no role, yet a session is enough to read full `referee_database` and `svrz_games` rows with DOBs | `backend/server.js:2815-2825`, `lib/publicColumns.js` (comments "dates of birth only with a session") | Require a scorer/admin role for the DOB columns (or drop DOBs from `svrz_games` if unused). **Fixed 2026-11-12**: `server.js` `REFEREE_DOB_SPORTS` (admins and scorers; others get `ANON_DB_COLUMNS`, no DOB filter), also for the rows a directory write returns and `GET /api/games/today`; a referee such an account adds is stored without a DOB (an insert's answer could otherwise test a DOB guess against a unique key) **Moot since db/048**: no referee DOB is kept or answered (NULL, answered as null, no filter) |
| F2 | High | **No delete or anonymise path for personal data in closed matches.** "Delete on request" today needs manual SQL with `ov.allow_closed`, plus the copies in `events.state_snapshot`, `storage/backup`, `storage/scoresheets` and the backups | `db/007` `ov_matches_guard`; no admin endpoint | Admin endpoint or script "redact person X in match Y" (rosters, snapshots, files) with an audit entry; a runbook for requests; state the backup lag. **Fixed 2026-11-14**: `scripts/redact-person.mjs` (4.7 Delete path), audited, with a register for restores; privacy 19 states the backup lag |
| F3 | Medium | Scoresheet files are kept forever. After the uploader's account is deleted they stay on disk; only admins and the sport's competition managers can still open the PDF (manager, audited) | `lib/storage.js:710` `deleteUserData`, no sweep of `scoresheets/` | Delete files left without an owner, or set a season-based retention (e.g. season + N years) and document it. **Fixed 2026-11-14**: season + `retention_years` (db/042, `lib/retention.js`) for matches, files and `svrz_games`; privacy 16 |
| F4 | Medium | Uploaded console logs (`backup/{user}/logs/`) are never swept | `server.js:4501` sweeps `backup/backups` only; `utils/logger.js:474` | Sweep `logs/` too (e.g. 30–90 days). **Fixed 2026-11-13**: the daily sweep covers all of `backup/` (every account's backups, logs and other files older than 30 days, `lib/storage.js` `sweep`), paused while the host backup is stale; uploads to `backup/` need an account with a role |
| F5 | Medium | The audit log keeps email addresses (`match.editor_add`) and beach pair names in `details`, forever and past account deletion | `lib/accounts.js:801`, `lib/beachTournaments.js:702,744` | Store user ids instead of emails; retention of e.g. 2 years; scrub `details` on account deletion |
| F6 | Medium | `svrz_games` holds referee/line-judge names, DOBs and convocations from a **login-protected** VolleyManager search. Kept forever, names public without a session | `lib/vmSync.js`, `lib/publicColumns.js` `SVRZ_GAMES_COLUMNS` | Check the VolleyManager account's terms; drop names from the anonymous projection unless needed; delete rows of past seasons. **Partly fixed**: DOBs for scorers and admins only (F1); rows of past seasons go with the match retention (db/042) **db/048**: no DOBs any more (vmSync does not read them; db/049 dropped the columns) **db/051**: the 1st/2nd referee's licence number, read only by admins and indoor scorers (4.10) **27.11.2026**: no login any more; names and SV numbers come from Swiss Volley's public Game Center (row above), still withheld for people erased on request (db/052) |
| F7 | Medium | Referee directory: any account can add third parties (names, country; a DOB only admins and scorers, since 2026-11-12). Since 2026-11-18 only admins and scorers read the directory (not public); only admins can delete | `server.js:191-195` | Make DOB optional and not public, add a removal path, mention it in the policy **db/048**: the directory keeps no DOB |
| F8 | Medium | Deleted data stays up to ~6 months in NAS snapshots (beyond the 30/90-day file retention) | `deploy/nas-pull.sh:10,25-26` | Say so in the policy, or shorten the snapshot plan |
| F9 | Medium | Android: backup files with names and DOBs in the public Documents folder, kept after uninstall, readable by other apps on Android ≤ 10; `allowBackup="true"` lets Google backup copy app data. Same in OpenBeach | `frontend/src/utils/nativeBackup/platform.js:89`, `android/app/src/main/AndroidManifest.xml` (both repos) | Prefer the app's own folder, or tell the user clearly; `allowBackup="false"` or data-extraction rules |
| F10 | Low | Dormant and never-confirmed accounts are never removed | `lib/auth.js` | E.g. delete unconfirmed accounts after 30 days, warn and delete after N years of inactivity |
| F11 | Low | Postgres logs slow statements with full bind parameters | `deploy/compose.yaml` (`log_min_duration_statement=500`) | Add `-c log_parameter_max_length=0`. **Fixed 2026-11** (deploy-health-and-edge: no bind parameters, also on error) |
| F12 | Medium | The support form says "Feedback received" but, with `SMTP_LEGACY_ROUTES` unset (the default), the message is only logged (email + first 100 characters) and never delivered. `send-info` logs full recipient addresses | `server.js:2060-2228`, `server.js:2324` | Deliver to support@ (a fixed recipient is not an open relay), or say "not sent"; mask addresses in logs. **`/api/contact` fixed 2026-10-29** (`lib/contact.js`); `send-info` unchanged |
| F13 | Low | Resend (US) is still wired up for `send-info`, and (privacy 1.25) for `send-pin` | `server.js` `sendViaResend`, `deploy/env.example:51` | Checked 2026-11-27: the key is not set, so privacy 1.33 no longer lists Resend. Remove the code, or list Resend again before setting the key |
| F14 | Low | The `app.openvolley.app` home page sends visitors' IPs to GitHub (`api.github.com`) | `frontend/src/components/pages/HomePage.jsx:13,60` | Serve the release info from `get.openvolley.app/desktop/latest.json`, or name GitHub in the policy |
| F15 | Low | The sign-up data (names, country, DOB) is kept twice: `profiles` and `auth.users.raw_user_meta_data`; profile edits leave the raw copy stale | `lib/auth.js:1193` | Do not store the raw copy, or clear it after creating the profile **db/048**: no DOB in either copy (stripped from `raw_user_meta_data`, dropped at sign-up); the optional licence number is kept in both |
| F16 | Info | TLS ends at Cloudflare: all API traffic, rosters and DOBs included, is visible to Cloudflare | `deploy/cloudflared/config.yml` | Name it in the policy (processor, US transfer) (since db/048 DOBs only where a scorer types one on a sheet) |
| F17 | Low | OpenBeach shows `luca.canepa@gmail.com` as support and its support-form fallback mails `volleyball@lucanepa.com` | openbeach `HomeOptionsModal_beach.jsx:410`, `SupportFeedbackModal_beach.jsx:201` | Use support@openvolley.app (Appendix A) |
| F18 | Info | Dead code calling third parties: flag images from `flagcdn.com` (`DashboardOptionsMenu.jsx`, used only by a test) and QR codes from `api.qrserver.com` (`utils/networkInfo.js:118`, unused) | frontend | Delete, so they can never ship. **Fixed 2026-11-13**: both deleted, with the unused AI Studio page `scoresheet_pdf/index_scoresheet.html` (React from `aistudiocdn.com`); `src/__tests__/legacySurface.test.js` keeps them out |
| F19 | Low | Referee tablets keep the referee PIN in localStorage (shared devices) | `refereePin` | Session storage or clear at match end |
| F20 | Info | ~~Approvals keep a pseudonymous IP hash and device hash forever~~ **Removed 27.11.2026** with the approval PIN (privacy 1.30) | `db/011` | — |
| F21 | Low | Saved teams and beach tournaments made by a deleted account stay (third parties' DOBs and licence numbers) with no owner | `lib/auth.js` `detachedColumns`; `db/007`, `db/014` | Decide: hand them over to the club or admin, or delete orphaned ones (no DOBs in saved teams since db/048) |
| F22 | Info | Many players are minors; the apps hold their DOBs | rosters, saved teams | Address minors in the policy (who supplies the data: the club/scorer; how parents can ask for deletion) **db/048**: DOBs only where a scorer types one on a match's own sheet (or a Global organiser chooses them) |
| F23 | Medium | **The browser and Android scorer apps publish every created match to the cloud relay without a sign-in** (`sync-match-data` with teams, `homePlayers`/`awayPlayers` straight from IndexedDB, sets, events). The relay accepts unauthenticated scoreboards and keeps the room in memory until 24 h after the last activity; tablets get the PIN-gated projection. The desktop app uses its LAN relay instead. The first draft said "data stays on your device until you sign in": corrected in privacy (In short, 3, 5, 9) | `frontend/src/App.jsx:1056-1145`, `utils/backendConfig.js` `getRelayWebSocketUrl` (static deployment -> `backend.openvolley.app`), `backend/server.js` `handleSyncMatchData` | Decide whether the scorer should send DOBs to the relay at all (strip `dob` in `relayMatchPayload`, the tablets never get it), or publish only when a tablet connection is on |
| F25 | Low | **Health data in remarks and events** (injury substitutions, libero unable, bench injuries) were not named in the policy, and the automatic remark said "due to injury" | `frontend/src/components/Scoreboard.jsx`, `domain/remarks.js` | **Fixed 2026-11-14**: privacy 7, 16, 20 (basis GDPR Art. 9(2)(f), lawyer to confirm); automatic lines in the rules' words; the relay sends remarks to the referee and the game PIN only (relay-bundle-privacy) |
| F26 | Low | **Cloudflare injects scripts at the edge**: the bot-detection loader `/cdn-cgi/challenge-platform/scripts/jsd/main.js` (Bot Fight Mode / JavaScript detections; may set `cf_clearance`) in every HTML answer, and `email-decode.min.js` (Email Address Obfuscation) on openvolley.app and get.openvolley.app | Cloudflare zone settings | Privacy 3 and 4 name them (1.13). **Owner step**: turn off JavaScript detections and Email Address Obfuscation for the app, manager and get hosts (Configuration Rules), check a page body for `/cdn-cgi/`, then drop the "Cloudflare's scripts" paragraph in all four languages |
| F24 | Info | IP addresses: the backend keeps client IPs in memory for rate limits, connection caps and the relay's same-venue check (`cloudListsMatch`); never logged or stored, except, since db/057, the keyed HMAC of (address + IPv6 /64 or IPv4 source) of an account's known sign-in sources (`auth.sign_in_sources`, 60 days, at most 20 an account, privacy 6 and 14 since 1.28). Now stated in privacy 14. The PIN-guessing lock lines and alerts (2026-11) name a range by its width and a per-process pseudonym, never an address (`lib/matchRestore.js` `pinRangeLabel`) | `backend/server.js` `getClientIp`, `ipBucketKey` | — |
| F27 | Medium | **A redaction of a referee in `svrz_games` holds only for games outside the sync window.** The daily sync upserts every data column of each game from yesterday to 14 days ahead (`lib/vmSync.js` `UPSERT_SQL`, ON CONFLICT DO UPDATE), so the names and, since db/051, the licence number that `redact-person` erased come back with the next run while VolleyManager still lists the referee on a game in the window; `--register` / `--reapply` covers backup restores, not the sync. Privacy 11 and 19 (1.24) promise deletion on request | `lib/vmSync.js`, `scripts/redact-person.mjs` | A durable exclusion the sync honours (e.g. the register's person digests: vmSync writes NULL for a matching referee's name and licence), or until then run `redact-person` again once the person's games have left the window (a game leaves it two days after it is played). **Fixed 2026-11-20**: db/052 `redacted_people` (keyed hashes of the name and the licence numbers, key from `OV_PIN_SECRET`, `lib/redactedPeople.js`), written by `redact-person` without `--match`; the sync writes NULL for a registered referee (names, licence) and line judge and drops them from `convocations`; with entries and no key it writes nothing; `--reapply` restores the entries from the register file. Privacy 11 and 19 hold as written (no text change) |

## 8. What the policy can truthfully say (checklist for the texts)

- Operator, contact, `[ADRESSE / ADDRESS]`; no data protection officer
  (not required for a private operator); FDPIC (and, for EU residents, their
  authority) as the supervisor.
- No cookies, no analytics, no ads, no tracking. Local storage only for
  offline scoring, settings and the sign-in token (necessary).
- The apps work offline; data stays on the device unless the user signs in and
  syncs.
- Accounts: the data in 4.1. No DOB (db/048); the licence number is optional. The user can delete the account
  at any time in the app; what stays (official match records,
  scoresheets) and why.
- Match records: what they contain, who enters them (scorer, team managers,
  competition managers, VolleyManager), who sees what (4.8: public score and
  team names, PIN-gated names, never public DOBs or signatures), kept as
  official records as long as needed (season plus archive); deletion or
  redaction on request where the record does not need the data (state the
  backup lag of up to ~6 months).
- Beach: pair names, player names and countries are public on public
  tournaments; licence numbers and DOBs never.
- Officials: referee directory, VolleyManager sync (the approval PIN and its
  pseudonymous IP/device hash were removed on 27.11.2026, privacy 1.30).
- Processors and transfers (section 5), including Cloudflare seeing the
  traffic and Cloudflare/GitHub being US companies.
- Backups: encrypted, in Switzerland only (server at Infomaniak + operator's NAS), retention as in 4.15.
- Logs: no IP logging by the backend; Cloudflare edge logs; container logs
  rotate by size.
- Update checks: desktop (automatic, no personal data beyond the request),
  Android (only with consent, or never for F-Droid installs).
- Rights: access, correction, deletion, objection, data portability
  (export: the app's backup/scoresheet download), via support@. Answer within
  30 days.
- LAN relay and hotspot: data stays inside the venue's network.

Fix F1, F2 and F12 (or describe them accurately) before claiming "delete on
request" and "we answer your message".

## 9. Open questions for the owner

1. ~~Is `RESEND_API_KEY` set on the VM?~~ No (2026-11-27). Is `SMTP_LEGACY_ROUTES` set?
2. ~~Hetzner location and DPA~~: moot. Since 09.11.2026 the server is a VPS at Infomaniak (Geneva), DPA in force.
3. Where does Migadu store mail? (Plan: Mini, 100 outgoing a day for the whole account; the apps' mails left it for Amazon SES in privacy 1.33.)
4. Whose VolleyManager account does the sync use, and do its terms allow
   storing and showing referee data?
5. Retention for the support@ mailbox (2 years, privacy 13) and for finished
   match records: **season + 2 seasons** as built (db/042 default,
   `UPDATE public.app_settings SET retention_years = <n> WHERE id`); owner to
   confirm N, and the policy's section 16 example follows it.
6. Is Cloudflare Web Analytics on anywhere?
7. ~~Where is lenovoserver~~: it no longer runs the service since 09.11.2026 (it keeps the restore test and the NAS copy job).
8. Controller question in section 1 (clubs vs operator) for the lawyer.

---

## Appendix A: OpenBeach (read-only here: changes it needs)

Another job is changing `wt-ob-release`; these are for that job.

1. `escoresheet/frontend/src_beach/components_beach/options/HomeOptionsModal_beach.jsx`
   - Line ~410: replace `luca.canepa@gmail.com` with `support@openvolley.app`.
   - In the "App version" section (line ~376, next to the icon credits):
     add links "Privacy policy" and "Legal notice" to the published pages.
     Use the URLs the openvolley_home job publishes (e.g.
     `https://openvolley.app/privacy/` and `https://openvolley.app/impressum/`),
     with the language picked from the app language (DE/EN/FR/IT).
2. `escoresheet/frontend/src_beach/components_beach/SupportFeedbackModal_beach.jsx:201`:
   the mailto fallback goes to `volleyball@lucanepa.com`. Use
   `support@openvolley.app`. Add a one-line notice near the email field
   ("We use your address only to answer you. Privacy policy").
3. `escoresheet/frontend/src_beach/components_beach/auth/LoginModal_beach.jsx` (~105,
   "Create account"): a "Privacy policy" link next to it. The sign-up itself
   is on `manager-beach.openvolley.app` (openvolley repo).
4. Public pages without a menu (`livescore_beach.html` / `LivescoreApp_beach.jsx`,
   `scoresheet_archive_beach.html`, the public tournament view): a small
   footer link to the privacy policy and the legal notice.
5. i18n: the new labels in `src_beach/i18n_beach` for de/en/fr/it.
6. `android/app/src/main/AndroidManifest.xml`: `allowBackup` (F9), and the
   public Documents backup folder (F9). Same decision as for OpenVolley.
7. F-Droid / fastlane metadata (`fastlane/`): add the privacy policy URL
   once it exists.
