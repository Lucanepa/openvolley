# Scorers score the home games of their own club

> **Removed 19.12.2026 (owner decision: sign-up requests and approval only).** Invite codes and team/club links are gone. The text below describes the old mechanism; the API answers its paths 410 `OV_INVITES_REMOVED`.

OpenVolley (indoor). Owner request 2026-10-13: "have each scorer signed up for
a specific club so they can't score games of another team". Deploy steps:
[scorer-clubs-deploy.md](scorer-clubs-deploy.md).

## 1. Owner decisions (2026-10-13)

| | Decision |
|---|---|
| a | A scorer scores only the **home** games of its club(s). |
| b | An account may belong to **several** clubs. |
| c | While the rule is on, a scorer (not an admin) **without a club** scores no official game until an admin adds one. |
| d | **Indoor only**: beach matches are not checked. |

Also decided in the design:
- An admin switches the rule on. It is **off** after the deploy. Turning it on
  blocks every scorer without a club at once, so the clubs and their scorers are
  set up first.
- From db/034 on the rule is **on unless an admin switched it off**: the
  migration turns on a rule no admin ever set, and a rule an admin switched off
  stays off. While it is off the Clubs tab warns, and it lists the open official
  matches that an account outside the home club holds, to release them. With
  the rule on, a scorer of the home club takes over such a game itself while its
  match is still in setup (the outside match is released as by release-game,
  audited as `match.game_taken_over`).
- Admins score any game.
- A game that is not in the VolleyManager schedule (`svrz_games`) has no
  known home team, so it is refused while the rule is on.

## 2. Data (db/018_clubs.sql)

- `public.clubs`: a name, unique case-insensitively.
- `public.club_teams (club_id, team_name)`: the club's VolleyManager team names,
  as `svrz_games.team_home` spells them (`VBC Musterdorf H1`). A team belongs to
  one club only (unique index on the trimmed, lower-cased name).
- `public.account_clubs (user_id, club_id, granted_by, granted_at)`: which
  clubs an account scores for. Deleted with the account or the club.
- `public.invite_codes.club_id`: the club a code's redeemer joins (indoor codes
  only). The free-text `club` column stays as the label.
- `public.club_rule`: one row, `enabled` (default false), who switched it and
  when.

None of these tables is on the `/api/db` allowlist. Only the admin endpoints
read and write them, so a scorer cannot add itself to a club.

## 3. The rule (the database)

`ov_matches_club_guard`, a BEFORE INSERT OR UPDATE trigger on `public.matches`.
It refuses the write when all of these hold:
- the rule is on;
- `ov.user_id` is set (a signed-in account's write through pgQuery or
  matchRestore; trusted server code sets none);
- the row is an official indoor game: not a test match, not beach,
  `game_n > 0`, not `official_game_exempt`;
- the write claims the game anew: an INSERT that is not the INSERT half of an
  upsert of a stored match, or an UPDATE that changes `game_n` or turns a test
  or beach row into an official indoor one;
- the writer is not an admin;
- and one of the following:
  - the writer has no club: `OVL01` → 403 `OV_CLUB_REQUIRED`;
  - VolleyManager does not know the game: `OVL03` → 403 `OV_GAME_NOT_IN_SCHEDULE`;
  - the home team (`svrz_games.team_home` of the game number, never the
    client's) is not a team of the writer's clubs: `OVL02` → 403 `OV_NOT_YOUR_CLUB`.

Matches stored before the rule (or before a club change) go on as they were:
their further writes do not claim the game anew.

## 4. API (lib/clubs.js, lib/manageApi.js)

Admins:
- `GET /api/admin/clubs` → `{ clubs: [{ id, name, teams, scorers }], rule: { enabled, changed_at } }`.
- `POST /api/admin/clubs { name, teams? }`.
- `PATCH /api/admin/clubs/:id { name?, teams? }`, where `teams` is the whole list.
- `DELETE /api/admin/clubs/:id`.
- Errors of these three: 409 `OV_CLUB_EXISTS`, 409 `OV_TEAM_TAKEN` (details:
  `team: club`), 400 `OV_INVALID_REQUEST`.
- `GET /api/admin/club-teams?q=` → the VolleyManager team names (home and away),
  each with `club_id` / `club_name`.
- `PUT /api/admin/accounts/:id/clubs { club_ids }` (the whole list, at most 20;
  404 `OV_CLUB_NOT_FOUND`).
- `PUT /api/admin/club-rule { enabled }`.
- `POST /api/admin/invites` accepts `club_id` (indoor; 404 `OV_CLUB_NOT_FOUND`).
- `GET /api/admin/accounts` gives each account its `clubs: [{ id, name }]`.

Everyone signed in:
- `GET /api/me` adds `clubs: [{ id, name, teams }]` and `clubRule`.
- `POST /api/match/official-check` adds `club`: `{ ok: true[, home_team] }` or
  `{ ok: false, code, home_team, clubs }`. This is the database's rule, asked
  before the match exists.
- Redeeming an invite code that carries a club adds the club, also when the
  role was already there.

Audit: `club.create`, `club.update`, `club.delete`, `account.clubs`,
`club_rule.set`.

A database without db/018 reads as "no clubs, rule off" (no 503s while the
backend is deployed before the migration).

## 5. Apps

**Scorer app:**
- `AuthContext` loads `clubs` and `clubRule` from `/api/me` once signed in, on
  focus and when the connection comes back. It caches them per account in
  `localStorage['ov:clubs']` (removed whenever a session ends on the device: sign-out,
  expiry or refusal, another account, deletion; data-map 4.11). Redeeming
  an invite code loads them again (a code may carry a club).
- `access.clubs` / `access.clubRule` / `access.clubsKnown`.
- A change of clubs or of the rule is an access change (`ACCESS_CHANGED_EVENT`),
  so the jobs the server refused are sent again.

**Match setup:**
- After a schedule game is loaded, and when the match info is confirmed, the
  official check's `club` verdict decides (`lib/access.js matchClubBlock`).
- Offline, the cached clubs decide, for a schedule game only: a typed home team
  may be spelled otherwise than VolleyManager's. "No club at all" is certain
  offline too.
- A blocked official game shows a red banner, and confirming refuses with the
  reason. Test matches are never blocked.

**Sync:**
- The three codes are cloud blocks (`CLOUD_BLOCK_CODES`): the match carries
  `cloudBlock` and `CloudBlockNotice` says why it does not sync. The match stays
  safe on the device.
- They are also live-state refusals: the scoreboard stops pushing that match's
  live score for a while.

**Manager (OpenVolley console, admins):**
- A **Clubs** tab: the switch (switching on asks first), the clubs with their
  teams and scorer count, and the club editor with a search over the
  VolleyManager team names. A team of another club is shown but cannot be
  picked.
- **Accounts:** club chips and a "Clubs" editor per account.
- **Invites:** a club picker for new codes.
- The OpenBeach console shows none of it.

## 6. Tests

- `backend/tests/clubs.e2e.test.js` covers:
  - every write path (`/api/db` insert, upsert, update; `/api/match/restore`);
  - the rule off and on, admins, test and beach matches, stored matches;
  - the official check, `/api/me`, invites, the admin endpoints, the audit.
- `backend/tests/migration018.pg.test.js` covers:
  - 018 runs twice;
  - the guard's SQLSTATEs, the cascades, the app role.
- `frontend/src/lib/__tests__/access.test.js` covers `clubVerdict`,
  `matchClubBlock` and `accessChanged`.
- `frontend/src/components/__tests__/ManageClubs.test.jsx` covers:
  - the Clubs tab (switch, editor, team picker, team taken);
  - an account's clubs;
  - an invite's club.

## 7. Swiss Volley club numbers (db/063, owner 2026-12-07)

The Game Center gives every team its Swiss Volley club: `teams.home.clubId`
("907926") and `clubCaption` ("Volley Solothurn"). A check on 07.12.2026 over
SVRZ, SVRBESO, SVRV and SVRTM found 637 teams in 220 clubs, none without a
number.

- **Schedule:** the sync writes `svrz_games.club_home_number`,
  `club_home_name`, `club_away_number` and `club_away_name` from a Game Center
  read. A calendar read keeps the stored ones (`mergeWithStored`).
- **Club:** `clubs.sv_club_number`, one club per number. The club page picks
  it from a search over the schedule's clubs (`GET /api/admin/sv-clubs?q=`,
  by name or number). A club that another club here has already cannot be
  picked (409 `OV_SV_CLUB_TAKEN` from the server).
- **Teams:** with a number set, every schedule team of that number joins the
  club's teams. This happens when the admin saves the club and after each sync
  (`lib/vmSync.js attachClubTeams`, audited `club.update { teams_added, by }`).
  It only adds: a team that another club has stays there, and nothing is
  removed. While the number is set, its teams cannot be unticked, because the
  next save or sync would add them again. Clearing the number gives the list
  back to the admin.
- **Managers on the account's page:** the account's Clubs dialog has a
  "Club manager" box next to each ticked club
  (`PUT /api/admin/accounts/:id/clubs { club_ids, manager_club_ids }`). A
  managed club must be one of `club_ids`. Taking the box off keeps the
  membership the admin ticked. A server without this change answers without
  `managed_clubs`, and the dialog then says the managers were not saved.
- **Tests:** `backend/tests/clubSvNumbers.e2e.test.js`, and the Clubs and
  Accounts cases in `ManageClubs.test.jsx`.
- **Deploy:** run `063_club_sv_numbers.sql` before the backend image. It is
  safe under the old backend. The first Game Center sync after the deploy fills
  the numbers in its window. Then pick each club's Swiss Volley club on its
  page.

### 7.1 Swiss Volley team ids (db/064, owner 2026-12-08)

The Game Center also gives each team its id (`teams.home.teamId`). A team
name is not unique: Volley Solothurn plays twelve teams called "Volley
Solothurn", one per league, each with its own id.

- **Schedule:** `svrz_games.team_home_sv_id` / `team_away_sv_id`, written like
  the club numbers.
- **Manager:**
  - The Clubs list shows each club's Swiss Volley number.
  - Each team chip shows its id. A name that stands for several teams gets
    one chip per team, told apart by its usual league without the group and
    its gender: "Volley Solothurn (3L ♀) · 7644" (owner 2026-12-08). The
    usual league is the team's most frequent one outside the cups.
  - The club page lists the Swiss Volley club's teams (`sv_teams` of
    `GET /api/admin/sv-clubs`) with their league and id.
  - The club list and pages read `team_ids` from `readClubs`.
- **Unchanged:** the club rule, `club_teams` and team managers still go by
  name, so one name with several teams is still one club team there.

### 7.2 Every member club by itself, with its region (db/065, owner 2026-12-08)

Owner: "All clubs are there automatically, no more manual club name etc", and
"add the region to clubs and teams".

- **Sync** (`lib/vmSync.js ensureSvClubs`, before `attachClubTeams`), in this
  order:
  1. An older club without a number gets the number all its teams play
     under, else the number of its name. This happens only when no other club
     has that number and no other older club claims it.
  2. A club is created for every member club number of the schedule, named
     as Swiss Volley names it. If another club already has that name, the
     number is added: "Name (number)".
  3. `clubs.region` follows the region of the club's games (the most
     frequent).

  Each match and creation is audited, `by: 'vm-sync'`.
- **Placeholders:** the "999…" numbers are not clubs. They first appear in
  2026/27 with the recreational leagues (VEL, Mixed, …): one per team without
  a member club. The owner chose real clubs only, so those teams have no club.
  `attachClubTeams` gives a name the newest number that a club has, so "VBC
  Uetikon" (912430, and 999078 for its VEL team) stays VBC Uetikon's.
- **Manager:**
  - No "New club" (`#clubs/new` is a missing page).
  - A Swiss Volley club's page shows its number, region and teams (league,
    region, id) as Swiss Volley has them. Only the contact address and the
    managers can be changed there.
  - An older club without a number keeps the editor, so it can be linked.
  - Swiss Volley clubs have no delete (the next sync would bring them back).
  - The Clubs list has a search (name, number, region, team), shows the clubs
    in use first, and shows 50 at most.
  - The account's Clubs dialog shows the account's clubs and finds others by
    search.
- **Regions of teams:** each Swiss Volley team in `team_ids` and `sv_teams`
  carries its region: the most frequent region of its games.

## 8. Regional competition admins (db/067, owner 2026-12-08)

The owner asked: "the figure of regional competition admin that can do admin
but for the region only". For the clubs (`clubs.region`) and the official
games (`svrz_games.region`) of its regions, the owner chose that such an
admin:

- is a club manager of every club. The view `club_manager_access` adds the
  admins of a club's region to its own managers, and the club manager checks
  read it (`lib/clubs.js isManager` / `managedClubsOf`, `lib/teams.js
  mayManage`, the sign-up request approvals, the licence search). So "My club"
  lists the region's clubs, with their members, invite codes, licence lists,
  teams and team managers, sign-up requests and API tokens;
- picks the clubs' managers and contact address (the Clubs tab, region
  clubs only; not the name, teams, club rule, new or deleted clubs);
- links accounts to the region's clubs and makes them managers on the
  account page. The account's other clubs stay as they are, whatever the
  lists say;
- releases and reopens the official matches of the region's games (the
  Games and Matches tabs, region only; not the PIN, editors, final mail or
  history);
- gives and takes the scorer role, to accounts of the region's clubs only
  (members, or an open sign-up request for one).

An admin appoints it on the account page ("Regions",
`PUT /api/admin/accounts/:id/regions`, audited `account.regions`).
`profiles.roles` holds `region_admin` while the account has regions. Like
the manager roles, this role is not granted by hand and means the account is
not pending.

`lib/manageApi.js` lets a regional admin into those `/api/admin` routes only
(`REGION_ADMIN_PATHS`). Each route asks `lib/regionAdmins.js` whether the
target is of its regions, else answers 403 `OV_NOT_YOUR_REGION`. The account
list tells the Manager what the caller may do there (`can_*`,
`roles_grantable`).

Tests: `backend/tests/regionAdmins.e2e.test.js`, and
`ManageRegionAdmins.test.jsx` and `ManageConsole.test.jsx` in the frontend.
