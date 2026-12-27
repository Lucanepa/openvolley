# Runbook: first deploy on hetzner (Option A, co-tenant on `lucanepa-prod`)

> **Since 09.11.2026 production runs on the Infomaniak VPS `ov-vps` (`ssh ov-vps`, user
> `debian` with sudo).** Every command from "Match-day rules" on is for `ov-vps` (prompt
> `ov-vps$`); images ship with `build-image.sh --ship ov-vps` from the build machine
> (`build$`, a clean checkout). lenovoserver's stack in `/opt/openvolley` is a stopped
> fallback: its `.env` must hold no `TUNNEL_TOKEN` and no `COMPOSE_PROFILES` (ov-tunnel is in
> the compose profile `tunnel`), so a plain `up -d` there starts no second connector.
> The history below (16.10-09.11.2026 on lenovoserver) stays for the record.
>
> **From 16.10.2026 to 09.11.2026 production ran on lenovoserver, not on hetzner.** The Hetzner VPS
> (`lucanepa-prod`, `ssh hetzner`) was transferred to another owner's
> Hetzner account. OpenVolley is the owner's private project and must **never be deployed there
> again**. The stack (compose project `openvolley`: `ov-postgres`, `ov-backend`, `ov-tunnel`,
> `ov-pkgs`, same tunnel) moved with RUNBOOK-move-to-own-vm.md, lenovoserver as `new`.
>
> - Steps 1-13 are the record of the first deploy on hetzner. Do not run them against
>   hetzner; a move to another host follows RUNBOOK-move-to-own-vm.md.
> - From "Match-day rules" on, the commands are for lenovoserver (`lenovo$`, the owner's shell
>   in the repo checkout). The kit and `.env` in `/opt/openvolley` are `root:root` 0750, so
>   every compose and kit command needs `sudo`:
>   `sudo docker compose --project-directory /opt/openvolley ...`,
>   `sudo /opt/openvolley/restore-db.sh`, `sudo /opt/openvolley/apply-roles.sh < roles.sql`.
>   There is no root ssh into lenovoserver: images ship with `build-image.sh --ship local`.
> - lenovoserver is also the build machine and holds the backup private key. `host-prep.sh` ran
>   unchanged there; `openvolley-backup.timer` and `openvolley-backup-files.timer` are enabled.
>   Backups land in `/data/openvolley/backups`, which is inside lenovoserver's nightly borg
>   backup to the NAS (the loop images `/var/lib/openvolley/*.img` are excluded from borg). The
>   NAS pull (`nas-pull.sh`, step 12) was never configured and is not set up.

Who: the owner, at a keyboard on lenovoserver, Monday to Friday before 17:00.
Time: about half a day the first time, excluding the data load from the migration plan (§6).
Hosts: `lenovoserver` (build machine, tunnel admin, private backup key), `hetzner`
(`ssh hetzner`, root), `nas` (`ssh nas`).

Prompts: `lenovo$` is lenovoserver in the repo checkout, `hetzner#` is root on the VM.

**Shell hygiene: never `source` / `set -a; . .env`.** Docker Compose gives variables exported
in the calling shell priority over `.env`. In such a shell every later `docker compose up`
silently keeps the exported values: an `OV_BACKEND_IMAGE` changed for an update or rollback,
or a raised `OV_MIN_MATCHES`, would be ignored. The one place that needs a value from `.env`
(the app password for `roles.sql`) uses `apply-roles.sh`, which reads just that value. Before
any `docker compose up`, this must print nothing:

```bash
hetzner# env | grep -E '^(OV_|TUNNEL_TOKEN|PUBLIC_ORIGINS|RESEND_|SMTP_|MAIL_FROM|MANAGER_URL|CONTACT_EMAIL)='
```

**Preconditions**
- The self-host wiring (Phases 1-3 of the migration plan) is merged: `/health/live`, `/health`
  with `db`, `DATABASE_URL`, `STORAGE_ROOT`, `STATUS_DIR`, `TRUST_PROXY`. Check:
  `lenovo$ grep -c "health/live" escoresheet/backend/server.js` is non-zero. `build-image.sh`
  enforces this too: it refuses to build a tree without `/health/live`, `DATABASE_URL`,
  `STORAGE_ROOT` and `STATUS_DIR`, and the image's healthcheck has no fallback, so a pre-wiring
  image never turns healthy and the tunnel never starts in front of it.
- The Phase-0 archives exist and `scripts/migrate/restore.sh` + `escoresheet/backend/db/*.sql`
  are in the tree (data load, step 8).
- The `openvolley-backup` GPG key exists on lenovoserver; its public part is in
  `~/ov-backup-public.asc`.

---

## 1. Read before changing anything (hetzner, read-only)

```bash
hetzner# ss -Htlnup | sort > /root/ov-ss-before.txt           # listeners before; diffed in step 9
hetzner# df -h / && free -m
hetzner# crontab -l
hetzner# grep -nE 'docker (ps|exec)|postgres|grep' /usr/local/bin/postgres-autopatch.sh /usr/local/bin/backup-postgres.sh /usr/local/bin/restore-test.sh
hetzner# sshd -T | grep -iE '^(allowusers|allowgroups|denyusers|passwordauthentication|pubkeyauthentication)'
hetzner# command -v rrsync || ls /usr/share/doc/rsync/scripts/rrsync*
hetzner# docker info --format '{{.ServerVersion}} {{.Driver}}'; docker compose version
```

Decide from the output, and write the answers down:
- **`postgres-autopatch.sh` / `backup-postgres.sh`:** if they select containers by image
  (`postgres:*`) or by a name pattern that matches `ov-postgres`, they would patch or dump
  OpenVolley's database with the other tenant's procedure. Add an explicit exclusion (match the label
  `com.docker.compose.project=openvolley`) **with a dated backup copy of the script**. This is
  the only file of the other tenant the deploy may edit. If they use a fixed list of names, change nothing.
- **sshd:** if `AllowUsers`/`AllowGroups` is set, `ovbackup` must be added for the NAS pull
  (step 12), in a drop-in `/etc/ssh/sshd_config.d/60-ovbackup.conf`, then `sshd -t && systemctl reload ssh`.
- **rrsync:** Ubuntu's `rsync` package ships `/usr/bin/rrsync`. If it is missing, install it
  from `/usr/share/doc/rsync/scripts/rrsync` to `/usr/local/bin/rrsync` and use that path in step 12.
- **Coolify Docker cleanup** (Servers -> lucanepa-prod -> Docker Cleanup): it prunes unused images.
  Rollback images of OpenVolley would be pruned too; that is why `build-image.sh --ship` keeps a
  `.tar.gz` of each tag in `/opt/openvolley/images/`. Volumes are not at risk (bind mounts only).

## 2. Create the tunnel (lenovoserver)

`~/.cloudflared/cert.pem` (from `cloudflared tunnel login`) is scoped to **one zone**. `tunnel
route dns` creates records only in that zone; for any other zone it silently creates a wrong
name such as `backend.openvolley.app.<other-zone>`. Check which zone the cert belongs to (prints
only the zone id):

```bash
lenovo$ sed -n '/BEGIN ARGO TUNNEL TOKEN/,/END ARGO TUNNEL TOKEN/{//!p}' ~/.cloudflared/cert.pem | base64 -d | jq -r .zoneID
```

Compare it with the Zone ID on the `openvolley.app` overview page of the Cloudflare dashboard.

```bash
lenovo$ cloudflared tunnel create openvolley        # writes ~/.cloudflared/<TUNNEL-UUID>.json
lenovo$ cloudflared tunnel list | grep openvolley    # note the UUID
lenovo$ cloudflared tunnel token openvolley          # -> TUNNEL_TOKEN
```

Store the token and the credentials JSON in Vaultwarden ("OpenVolley tunnel"). The token is the
only credential the VM needs. It is the same on any VM that runs the stack.

Do **not** route `backend.openvolley.app` yet; that is the go-live switch (step 10).

## 3. Build and ship the image (lenovoserver)

```bash
lenovo$ git switch <merged branch> && git pull && git status --short     # clean tree
lenovo$ escoresheet/deploy/build-image.sh                                # local build + smoke
lenovo$ ssh hetzner 'install -d -m 750 /opt/openvolley /opt/openvolley/images'
lenovo$ escoresheet/deploy/build-image.sh --ship hetzner                 # prints the tag, e.g. openvolley-backend:1a2b3c4d5e6f
```

## 4. Copy the kit (lenovoserver -> hetzner)

```bash
lenovo$ rsync -rlt --chmod=D750,F640 --exclude=.env escoresheet/deploy/ hetzner:/opt/openvolley/
lenovo$ ssh hetzner 'chmod 750 /opt/openvolley/*.sh && chmod 644 /opt/openvolley/cloudflared/config.yml /opt/openvolley/pkgs/Caddyfile'
lenovo$ scp ~/ov-backup-public.asc hetzner:/root/ov-backup-public.asc
```

## 5. Host preparation (hetzner)

```bash
hetzner# cd /opt/openvolley
hetzner# ./host-prep.sh --check          # read-only; must end with "preflight ok"
hetzner# ./host-prep.sh                  # creates loop fs, sentinels, dirs, ovbackup, backup units
hetzner# findmnt /data/openvolley/pg; findmnt /data/openvolley/storage
hetzner# lsattr -d /data/openvolley/pg/.ovdata /data/openvolley/storage/.ovdata   # both ----i----
```

Size check: the storage filesystem must be at least 3 x the Phase-0 `scoresheets` total plus
5 GB. If not, rerun with `OV_STORAGE_SIZE=<n>G` **before** any data is in it (delete the empty
image, its fstab line and mountpoint first), or grow it later with
`umount; e2fsck -f; truncate -s <new>; resize2fs; mount` during a stop.

GPG public key and backup config:

```bash
hetzner# install -m 644 /root/ov-backup-public.asc /etc/openvolley/openvolley-backup.pub.asc && rm /root/ov-backup-public.asc
hetzner# gpg --homedir /var/lib/openvolley-backup/gnupg --show-keys --with-colons /etc/openvolley/openvolley-backup.pub.asc | awk -F: '$1=="fpr"{print $10; exit}'
hetzner# editor /etc/openvolley/backup.conf      # OV_GPG_FPR=<that fingerprint>, OV_KUMA_PUSH_URL=<backup push monitor>
```

Compare the fingerprint with `gpg --fingerprint openvolley-backup` on lenovoserver.

## 6. `.env` (hetzner)

```bash
hetzner# cd /opt/openvolley && install -m 600 env.example .env && editor .env
```

- `OV_BACKEND_IMAGE` = the tag from step 3.
- `OV_OWNER_PW`, `OV_APP_PW` = `openssl rand -hex 32` each (into Vaultwarden).
- `OV_PIN_SECRET` = `openssl rand -base64 48` (into Vaultwarden next to `OV_OWNER_PW` and
  `OV_APP_PW`; required, compose and the backend refuse to start without it). Never change or
  lose it: the stored PINs are HMACs with it. On a database with plaintext PINs run
  `docker exec ov-backend node scripts/hash-pins.mjs --apply` once after the first start. A restored
  dump needs the secret it was written with (the nightly backup keeps an encrypted copy,
  `secrets-<UTC>.env.gpg`).
- `OV_PIN_SECRET` and `OV_MATCH_TOKEN_SECRET` (if set) are kept in the club vault (Vaultwarden,
  entry "OpenVolley PIN and match token secrets", both values): store them there when you set or
  move them, and check the entry matches `.env` after every move. They have two off-site copies:
  that entry, and the `secrets-<UTC>.env.gpg` files the hourly pull carries to the NAS
  (`ov-backup-pull.sh`, 90 days, next to the dumps, their `.counts` and `wal/`). Without either,
  a server lost for good leaves every stored PIN and match token unverifiable.
- `TUNNEL_TOKEN` from step 2.
- `RESEND_*`, `CONTACT_EMAIL` from the old backend's settings. (No `REOPEN_PASSWORD_HASH`:
  it was replaced by the admin reopen of db/007.) `SMTP_*`, `MAIL_FROM`, `MANAGER_URL`: leave
  empty here and set them later with "Account emails (SMTP)" below.
- `OV_MIN_MATCHES=0` until the data load (step 8).

```bash
hetzner# docker compose config -q && echo ok      # validates and interpolates; prints nothing secret
```

## 7. Postgres, and the mount-guard drill (hetzner)

```bash
hetzner# docker compose up -d ov-postgres && docker compose ps
```

Drill, before any data exists:

```bash
hetzner# docker compose stop ov-postgres && umount /data/openvolley/pg
hetzner# docker compose up -d ov-postgres; sleep 5
hetzner# docker compose logs --tail 3 ov-postgres      # "FATAL: /ovpg/.ovdata missing ... Refusing to start."
hetzner# ls -A /data/openvolley/pg                      # empty: nothing was created on the bare mountpoint
hetzner# docker compose stop ov-postgres && mount /data/openvolley/pg && docker compose up -d ov-postgres
hetzner# docker compose ps ov-postgres                  # healthy
hetzner# ls /data/openvolley/pg/state                   # "initialized": from now on an empty data/ refuses to start
```

## 8. Load the data (hetzner + lenovoserver)

Follow the migration plan, Phase 4a step 6 and §6, with these adaptations:
- Import directory: `/data/openvolley/pg/import` (inside the capped filesystem, mode 700).
- Container argument for `scripts/migrate/restore.sh`: the compose container,
  `$(docker compose -f /opt/openvolley/compose.yaml ps -q ov-postgres)`. Copy
  `escoresheet/backend/db/*.sql` and `escoresheet/backend/scripts/migrate/restore.sh` into the
  import directory next to `public.dump` and `auth_users.csv`, then:
  ```bash
  hetzner# bash /data/openvolley/pg/import/restore.sh --env-file /opt/openvolley/.env \
             "$(docker compose -f /opt/openvolley/compose.yaml ps -q ov-postgres)" /data/openvolley/pg/import
  ```
  Add `--expect-counts <file>` with the per-table counts from `introspect.txt` (one
  `<table> <count>` per line) to have them compared. It ends with the row counts and
  `OV_MIN_MATCHES=<90%>`; it refuses a database that already holds data (`--force` keeps
  it as `openvolley_pre_restore_<UTC>` and loads a fresh one). It logs which SQL directory
  it uses: the copies next to the script.
- `roles.sql` with the app password from `.env` (read by the script, never exported):
  ```bash
  hetzner# /opt/openvolley/apply-roles.sh < /data/openvolley/pg/import/roles.sql   # "ok: ov_app logs in and sees N matches"
  ```
- Storage: rsync the unpacked scoresheets (and the last 30 days of `backup/`) into
  `/data/openvolley/storage/`, then `chown -R 1000:1000 /data/openvolley/storage/{scoresheets,backup}`.
- Set `OV_MIN_MATCHES` in `.env` to 90% of the restored `matches` count.
- `shred -u /data/openvolley/pg/import/* && rmdir /data/openvolley/pg/import`.

## 9. Backend and tunnel up; checks from inside (hetzner)

```bash
hetzner# cd /opt/openvolley && docker compose up -d && docker compose ps     # 3 services, backend healthy
# (ov-backend exits with "FATAL: /data/storage/.ovdata missing" if the storage fs is not mounted)
hetzner# docker compose exec ov-backend node -e 'for (const p of ["/health/live","/health"]) fetch("http://127.0.0.1:8080"+p).then(async r=>console.log(p, r.status, await r.text()))'
hetzner# docker compose logs --tail 20 ov-tunnel                              # "Registered tunnel connection" (x4)
hetzner# ss -Htlnup | sort | diff /root/ov-ss-before.txt - && echo "no new listeners"
hetzner# docker ps --filter label=com.docker.compose.project=openvolley --format '{{.Names}}\t{{.Ports}}'   # Ports empty
hetzner# docker inspect coolify-proxy -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'      # no openvolley_*
hetzner# for n in openvolley_ov-internal openvolley_ov-edge; do docker network inspect -f '{{.Name}} internal={{.Internal}}: {{range .Containers}}{{.Name}} {{end}}' $n; done
hetzner# docker stats --no-stream $(docker compose ps -q)
```

Expected: `/health` 200 with `"db":"ok"`, catalog ok, floor ok, `sentinel` true, `diskFreeMB > 0`;
`ov-internal` holds only `ov-postgres` + `ov-backend`; `ov-edge` only `ov-backend` + `ov-tunnel`
(today's kit also has `ov-pkgs-edge` = `ov-pkgs` + `ov-tunnel` and `ov-helpdesk` = `freescout` +
`ov-tunnel`; nothing but the tunnel reaches `ov-backend`).

## 10. External checks, then go live (lenovoserver)

Pre-flight through the real tunnel on a throwaway name (already in `cloudflared/config.yml`):

```bash
lenovo$ cloudflared tunnel route dns openvolley ov-preflight.openvolley.app
lenovo$ cloudflared tunnel info openvolley                   # connector(s) from the hetzner IP
lenovo$ curl -s https://ov-preflight.openvolley.app/health | jq .
lenovo$ curl -s -o /dev/null -w '%{http_code}\n' https://ov-preflight.openvolley.app/nope    # 404 from the backend
lenovo$ node -e 'const w=new WebSocket("wss://ov-preflight.openvolley.app/?purpose=live");w.onopen=()=>{console.log("ws open");w.close()};w.onerror=()=>{console.error("ws error");process.exit(1)}'
lenovo$ for i in $(seq 100); do curl -s -o /dev/null -w '%{http_code}\n' https://ov-preflight.openvolley.app/health; done | sort | uniq -c   # 100 x 200
```

Also hold one WSS connection for 5 minutes without client pings (the server heartbeat must keep
it open), and restart `ov-postgres` during the hold: socket stays open, `/health/live` stays 200,
`/health` goes 503 and recovers. Check `docker compose logs ov-backend` shows real client IPs
(from `cf-connecting-ip`), not the tunnel container's address.

**Go live** (DNS):
1. Dashboard -> `openvolley.app` -> DNS: delete the old `backend` A record (dead Infomaniak) and
   the `pocketbase` record.
2. `lenovo$ cloudflared tunnel route dns openvolley backend.openvolley.app`
   This works only if step 2 showed the cert's zone **is** `openvolley.app`. Otherwise (or if
   the command reports another zone), delete any stray record it created and add the record by
   hand in the `openvolley.app` zone: **CNAME** `backend` -> `<TUNNEL-UUID>.cfargotunnel.com`,
   **Proxied**.
3. `lenovo$ curl -s https://backend.openvolley.app/health | jq .db` -> `"ok"`.
4. Delete the `ov-preflight` CNAME in the dashboard.
5. Continue with the Pages rebuild (migration plan Phase 4a step 8).

## 11. Backups (hetzner, then lenovoserver)

```bash
hetzner# systemctl start openvolley-backup-files.service && journalctl -u openvolley-backup-files -n 20 --no-pager
hetzner# ls -la /data/openvolley/backups /data/openvolley/backups/wal && cat /var/lib/openvolley-status/last_backup /var/lib/openvolley-status/last_files_backup
hetzner# systemctl enable --now openvolley-backup.timer openvolley-backup-files.timer && systemctl list-timers 'openvolley-*'
```

Two Kuma push monitors, one per part (`backup.conf`): `OV_KUMA_PUSH_URL` for the hourly
database run (dump + WAL segments; `last_backup`), `OV_KUMA_FILES_PUSH_URL` for the nightly
files run (base backup, scoresheets with their owner records, snapshots; `last_files_backup`).
`/health` shows both (`backup`, `filesBackup`); a stale one makes it 503, and the backend's
30-day `backup/` sweep waits while the files run is stale. A count drop (more than
`OV_COUNT_DROP_PCT` fewer matches, events or users) fails the database part but still writes
the dump as `quarantine-db-<UTC>.dump.gpg` and runs the storage tars; after a legitimate
delete `touch /data/openvolley/backups/counts.reset`. The dump runs in the compose service
`ov-backup` (`OV_BACKUP_CPUS`, nice 10), not in `ov-postgres`.

Restore test of that first dump (lenovoserver, private key). It boots the image recorded in
`~/ov-ops/shipped-hetzner` by step 3 and needs `escoresheet/backend/db/roles.sql` (a missing
file is a failure):

```bash
lenovo$ scp 'hetzner:/data/openvolley/backups/db-*' /dev/shm/ && escoresheet/deploy/restore-test.sh /dev/shm/db-<UTC>.dump.gpg
lenovo$ rm -f /dev/shm/db-*
```

Then install the weekly timer (it reads from the NAS, so step 12 first):

```bash
lenovo$ mkdir -p ~/ov-ops && ln -sfn ~/repos/openvolley/escoresheet/deploy ~/ov-ops/deploy
lenovo$ install -D -m 600 /dev/stdin ~/.config/openvolley/gpg-passphrase     # paste the passphrase, Ctrl-D
lenovo$ printf 'RT_KUMA_PUSH_URL=<restore-test push url>\n' > ~/.config/openvolley/restore-test.env
lenovo$ sudo install -m 644 escoresheet/deploy/systemd/openvolley-restore-test.{service,timer} /etc/systemd/system/
lenovo$ sudo systemctl daemon-reload && sudo systemctl enable --now openvolley-restore-test.timer
lenovo$ sudo systemctl start openvolley-restore-test.service && journalctl -u openvolley-restore-test -n 30 --no-pager
```

## 12. NAS pull (NAS + hetzner)

Follow the header of `nas-pull.sh`: key pair on the NAS, pinned host key, and on hetzner one line in
`/var/lib/ovbackup/.ssh/authorized_keys`:

```
command="/usr/bin/rrsync -ro /data/openvolley/backups",restrict,from="<nas-tailnet-ip>" ssh-ed25519 AAAA... nas-ovpull
```

On the NAS: copy `nas-pull.sh` to `/volume1/backups/openvolley/`, write `nas-pull.conf` with
`NP_REMOTE=ovbackup@<hetzner-tailnet-ip>` and `NP_PUSH_URL`, run it once by hand, then add a DSM
Task Scheduler job (root, daily 04:30): `bash /volume1/backups/openvolley/nas-pull.sh`. Enable
Snapshot Replication on the share: 7 daily, 4 weekly, 6 monthly.

Check that the key really is read-only: from the NAS,
`ssh -i <key> ovbackup@<ip> ls` must fail and `rsync ... ovbackup@<ip>:./ /tmp/x --dry-run` must list files.

## 13. Monitoring

Today's setup (production on `ov-vps`; the monitor runs on another host, never on `ov-vps`
itself, so it still alerts when the VPS is down):

- Uptime Kuma (on lenovoserver): HTTP status 200 on `https://backend.openvolley.app/health`,
  60 s, 2 retries. `/health` is the readiness check: 503 when the db, catalog, storage sentinel,
  disk floor or backup is not ok, or the schema is behind the image (a migration not run) or
  broken. Alerts to ntfy.
- Push monitor from `ov-vps` (root cron, every minute) with the internal body, which the
  public one leaves out: restarts, OOM kills, memory, event-loop lag, pg pool waiting, refusals:

  ```bash
  ov-vps$ sudo install -m 700 /dev/stdin /usr/local/bin/ov-health-push <<'EOF'
  #!/bin/sh
  # Push to Uptime Kuma: down when /health is not 200, the backend restarted
  # or was OOM-killed since the last run, or the event loop / pool look stuck.
  set -u
  C=$(docker compose --project-directory /opt/openvolley ps -q ov-backend) || exit 0
  S=/var/lib/openvolley-status/ov-health-push.last
  R=$(docker inspect -f '{{.RestartCount}} {{.State.OOMKilled}} {{.State.Health.Status}}' "$C")
  B=$(docker exec "$C" node -e 'fetch("http://127.0.0.1:8080/health").then(async r=>{const b=await r.json();const p=b.process||{};console.log(r.status,p.rssMB,p.heapPct,(p.eventLoopLagMs||{}).max,(b.pool||{}).waiting,(b.admission||{}).refused,(b.transport||{}).frames,(b.schema||{}).state)}).catch(()=>console.log(0))')
  set -- $R $B; LAST=$(cat "$S" 2>/dev/null || echo "$1"); echo "$1" > "$S"
  MSG="restarts=$1 oom=$2 health=$3 http=$4 rssMB=${5:-} heap%=${6:-} lagMs=${7:-} poolWaiting=${8:-} busy=${9:-} frames=${10:-} schema=${11:-}"
  ST=up; { [ "$4" = 200 ] && [ "$1" = "$LAST" ] && [ "$2" = false ] && [ "${7:-0}" -lt 2000 ] && [ "${8:-0}" -lt 5 ]; } || ST=down
  curl -fsS -m 10 -G "$OV_KUMA_PUSH_URL" --data-urlencode "status=$ST" --data-urlencode "msg=$MSG" >/dev/null
  EOF
  ov-vps$ echo '* * * * * root OV_KUMA_PUSH_URL=<push url> /usr/local/bin/ov-health-push' | sudo tee /etc/cron.d/ov-health-push
  ```

  The Kuma push monitor (heartbeat 120 s) goes down when a push says `down` or none arrives.
  A restart, an OOM kill (exit 137), event-loop lag above 2 s or a pg pool queue on a match day
  is a page: read `docker compose logs --since 30m ov-backend` before anything restarts again.
- The backend restarts itself when it hangs: the image's healthcheck kills the server after
  `OV_WATCHDOG_FAILURES` (4) failed `/health/live` checks in a row (compose `init: true`), and
  `restart: unless-stopped` starts it again; the push monitor reports that restart.
- Push monitors: backup (2 h), NAS pull (26 h), restore test (8 days). Alerts to ntfy.
- Beszel: alerts at 80% of the `ov-backend` and `ov-postgres` memory limits and at 80% use of
  `/data/openvolley/pg` and `/data/openvolley/storage`.
- diun: notify-only for `postgres:17-alpine`, `node:22-slim`, `cloudflare/cloudflared`.
- Logs: json-file 10 x 20 MB per container (compose.yaml); the relay writes one summary line a
  minute instead of a line per message, so a match day stays in the log. After an incident,
  copy it off at once: `docker compose logs --since 24h ov-backend > /root/ov-incident-<UTC>.log`.
- Before the first official Saturday, and after a change of `PG_POOL_MAX`, `OV_*_CPUS`,
  `OV_NODE_HEAP_MB` or the host: run the peak harness (README.md "Capacity and limits for big events") against `ov-vps` on a
  weekday and set the `.env` capacity values from its result (env.example, "Capacity").

---

## Match-day rules

There is no weekend deploy freeze any more (owner 20.11.2026): a release can go out any day.
What stays: relay rooms live in memory, so a backend restart drops every live room. `deploy.sh`
therefore refuses while the running backend reports live relay rooms (`/health` `activeRooms`;
`--any-time` overrides), and a Postgres image bump or a `docker compose up` by hand should wait
until no match is being scored. Before a weekend: check `/health`, the probe history,
`systemctl list-timers 'openvolley-*'` and the newest file in `/data/openvolley/backups`.

## Updating

Backend release (any day, not while a match is live): build and load the image, then `deploy.sh` on
the production host does the rest ("Apply a new db migration" below):

```bash
build$ git pull && escoresheet/deploy/build-image.sh --ship ov-vps           # prints NEW tag
ov-vps$ sudo /opt/openvolley/deploy.sh openvolley-backend:<NEW>
```

`auto-deploy.sh` does these two steps from a timer once it is installed and switched on (README.md,
Files). It tells you when a change waits for you; deploy that one as above.

The image is built from the committed tree (`git archive HEAD`), never from files lying in the
checkout; `--allow-dirty` test builds cannot be shipped.

It takes a fresh dump, runs the migrations of the new image, applies its `roles.sql`, checks the
schema, switches `OV_BACKEND_IMAGE` (previous tag in `DEPLOYED.log`), and checks `/health` and
the schema again; when the new image fails, it puts the previous tag back. Never edit
`OV_BACKEND_IMAGE` and run `up -d ov-backend` by hand for a release: that skips the migrations,
and the new backend then logs `[DB] schema behind this image`.

Kit changes (`compose.yaml`, `cloudflared/config.yml`, `pkgs/Caddyfile`, scripts): copy the kit
(never `.env`), then `config -q` and `up -d` (recreates only what changed):

```bash
build$ rsync -rlt --chmod=D750,F640 --exclude=.env --rsync-path='sudo rsync' escoresheet/deploy/ ov-vps:/opt/openvolley/
ov-vps$ sudo sh -c 'chmod 750 /opt/openvolley/*.sh && chmod 644 /opt/openvolley/cloudflared/config.yml /opt/openvolley/pkgs/Caddyfile'
ov-vps$ grep -c '^COMPOSE_PROFILES=tunnel$' /opt/openvolley/.env    # 1 on ov-vps only (ov-tunnel is in profile "tunnel")
ov-vps$ sudo docker compose --project-directory /opt/openvolley config -q && sudo docker compose --project-directory /opt/openvolley up -d
```

Once, for the kit with one network per tunnel origin (`ov-pkgs-edge`, `ov-helpdesk`) and the
`tunnel` profile: add `COMPOSE_PROFILES=tunnel` to `ov-vps`'s `.env` first (without it `up -d`
leaves the running tunnel alone but a later recreate would not start it), then move the
FreeScout stack from `openvolley_ov-edge` to the external network `openvolley_ov-helpdesk`
(its compose file, service `freescout`), and check that `ov-edge` holds only `ov-backend` and
`ov-tunnel` (step 9's `docker network inspect` line). On lenovoserver's stopped fallback,
remove `TUNNEL_TOKEN` (and any `COMPOSE_PROFILES`) from `/opt/openvolley/.env`.

Once, for the kit that gives `ov-edge` a fixed subnet (172.30.250.0/24, the tunnel at
172.30.250.2, `TRUST_PROXY_FROM` set to it): an existing `ov-edge` keeps its old subnet and `up`
fails or keeps it, so first check that no other network uses the range, then recreate the
networks with `down` (no `-v`: the volumes and data stay) before the `up -d` above. A short
outage: outside match days.

```bash
host$ sudo docker network inspect $(sudo docker network ls -q) -f '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}' | grep '172\.30\.250\.' || echo free
host$ sudo docker compose --project-directory /opt/openvolley down     # never with -v
host$ sudo docker compose --project-directory /opt/openvolley up -d
```

Script changes also need `sudo /opt/openvolley/host-prep.sh` (reinstalls `backup-openvolley.sh`
and the units). A changed bind-mounted file alone (`pkgs/Caddyfile`, `cloudflared/config.yml`)
is not a compose change: also `sudo docker compose --project-directory /opt/openvolley up -d --force-recreate ov-pkgs`
(or `ov-tunnel`). For the F-Droid index CORS header (Android update check), check afterwards:

```bash
lenovo$ curl -fsSI https://get.openvolley.app/fdroid/repo/index-v2.json | grep -i '^access-control-allow-origin: \*'
lenovo$ curl -fsSI https://get.openvolley.app/apt/dists/stable/InRelease | grep -ci access-control   # 0: only the index
```

Desktop app release (Monday to Thursday, or Friday before 17:00; lenovoserver only, nothing in
`/opt/openvolley`; `publish-pkgs.sh` copies the public tree into `/data/openvolley/pkgs` with
`sudo`): after CI has built `desktop-v<version>`,

```bash
lenovo$ cd ~/repos/openvolley && git pull && (cd escoresheet/frontend && npm ci)
lenovo$ escoresheet/deploy/publish-pkgs.sh --desktop <version> --staging   # own laptops: OPENVOLLEY_UPDATE_CHANNEL=staging
lenovo$ escoresheet/deploy/publish-pkgs.sh --desktop <version>             # everyone
lenovo$ curl -fsS https://get.openvolley.app/desktop/latest.json | head -3
```

Kill switch (bad desktop release rolling out), on lenovoserver:

```bash
lenovo$ D=~/.config/openvolley-pkgs/public/desktop
lenovo$ cp $D/latest-<previous>.json $D/latest.json && cp $D/latest-<previous>.json $D/staging.json
lenovo$ rm ~/.config/openvolley-pkgs/public/apt/pool/main/openvolley-escoresheet_<bad>_amd64.deb
lenovo$ escoresheet/deploy/publish-pkgs.sh             # APT index follows latest.json; syncs
lenovo$ gh release delete-asset desktop-v<bad> latest.json --repo Lucanepa/openvolley --yes
lenovo$ gh release edit desktop-v<previous> --repo Lucanepa/openvolley --latest
```

Details, the updater key and the APT hold-back: README.md, "Release procedure".

Postgres minor bump (monthly, weekday): set `OV_POSTGRES_IMAGE=postgres:17.<n>-alpine` in
`/opt/openvolley/.env` (with `sudo`), then
`sudo docker compose --project-directory /opt/openvolley pull ov-postgres` and
`sudo docker compose --project-directory /opt/openvolley up -d ov-postgres`, check `/health`,
then run the restore test.

## Apply a new db migration

Migrations (`escoresheet/backend/db/NNN_*.sql`) are never run by hand any more. The backend
image carries them and its runner, `scripts/migrate.mjs`: it applies every file the database
does not have yet, once, in number order, each in its own transaction together with its row in
`ov_meta.schema_migrations` (version, file, SHA-256, time), as `ov_owner`, under an advisory
lock. A recorded file whose content changed is refused (a migration is never edited once it
ran; the change goes into a new file), and so is an older image's runner on a newer database.
After the numbered files it applies `db/current_definitions.sql` on every run: the current body
of every trigger function that more than one file defines, so a file that was run again by
hand (007, 011, 015, 030) cannot leave its older guard behind.

A backend release is one command, `deploy.sh` (in the kit, next to `compose.yaml`), on the
production host; the image is loaded first with `build-image.sh --ship`:

```bash
ov-vps$ sudo /opt/openvolley/deploy.sh openvolley-backend:<NEW>
```

It refuses while the running backend has live relay rooms
(`--any-time` overrides), then: a fresh dump (`openvolley-backup.service`; refused when the unit
did not run, e.g. without `/etc/openvolley/backup.conf`), the migrations of the NEW image (the
running backend keeps serving), `roles.sql` of the new image through `apply-roles.sh`,
`scripts/check-schema.mjs` of the new image as `ov_owner`, the live-room check once
more, the switch (`up -d --wait ov-backend`, previous tag in `DEPLOYED.log`), `/health` 200 and
`scripts/check-schema.mjs` in the new container. A failure up to the switch changes no
container (a failed migration changed nothing; the ones before it stay applied). When the switch
or the checks after it fail, it puts the previous tag back and starts it (the database keeps the
migrations: each is written for the older backend too; an older image does not compare the
trigger functions of a newer database with its own).

- **First run** (no record yet): when the objects of every file from 002 to 033 are there (one
  catalog check per file), 000 to 033 are recorded without running them. Otherwise it stops,
  names the files whose objects are missing and asks for the last file the database has, e.g.
  `deploy.sh --baseline 031 openvolley-backend:<NEW>` (032, 033 and the later files then run;
  each is idempotent). A `--baseline` above a file whose objects are missing is refused.
- **A file that asks for a second run after the switch** (032: rows the old backend wrote in
  between): `deploy.sh --rerun 032 openvolley-backend:<NEW>`, or later
  `deploy.sh --migrate-only --rerun 032 openvolley-backend:<NEW>`.
- **State**: `sudo docker compose --project-directory /opt/openvolley exec -T ov-backend node scripts/check-schema.mjs`
  (each migration of the running image recorded, guard triggers enabled, unique indexes valid,
  trigger functions current; exit 1 lists what is wrong) and `... node scripts/migrate.mjs --status`.
  The backend logs the same at start and again when it changes (checked every 5 minutes,
  `[DB] schema: ...`).
- **After a restore** (`restore-db.sh` restores without privileges): `roles.sql`, which every
  restore path applies (`apply-roles.sh`), gives the backend its read access to the record back.
- **A file run again** (`--rerun NNN`, e.g. 007 to put dropped guard triggers back): it runs in
  one transaction together with `db/current_definitions.sql`, so its older function bodies never
  become live; the running backend picks the new state up within 5 minutes (`[DB] schema: ...`).
- **Writing a migration**: the next free number, named `NNN_lowercase_words.sql` (digits, `a-z`
  and `_`: any other `NNN...sql` name is refused, not skipped); idempotent; one transaction (its own `BEGIN;`
  first and `COMMIT;` last are fine, nothing else that controls the transaction, no psql
  meta-commands); safe while the previous backend serves; added to
  `tests/helpers/pgTestDb.js` `MIGRATIONS_SQL`. A file that redefines a function or trigger of an
  earlier file copies the new definition into `db/current_definitions.sql` and raises its
  "current as of" line (the runner and `tests/migrate.pg.test.js` refuse otherwise). A new guard
  trigger or unique index goes into `lib/schemaVersion.js` (`REQUIRED_TRIGGERS`,
  `REQUIRED_INDEXES`).

On the dev database the same runner, with its owner connection (the password from `~/.pgpass`
or `PGPASSWORD` in the environment, never on a command line):
`OV_MIGRATE_DATABASE_URL=postgres://<owner>@<host>:5432/<db> node escoresheet/backend/scripts/migrate.mjs`,
then `roles.sql` there as before.

## Account emails (SMTP)

Password-reset links, confirmation links for new accounts and "your password was changed"
notices go out through the Migadu mailbox `noreply@openvolley.app` (backend README "Account
emails"). Without `SMTP_HOST`/`SMTP_PASS` the backend sends nothing: reset answers 503
("temporarily unavailable, contact ...") and sign-up confirms accounts at once.

1. **Database**: `db/010_auth_tokens.sql`, then `roles.sql` ("Apply a new db migration" above).
   Without 010 a configured backend still answers reset with 503 and logs
   `auth.app_tokens is missing`.
2. **Deliverability** (once): Migadu admin, domain `openvolley.app`, "DNS Configuration" shows
   every record green (MX, SPF `include:spf.migadu.com`, the three DKIM CNAMEs, DMARC).
   Otherwise the mails land in spam or bounce.
3. **Egress** (once per host; Hetzner, for one, blocks outgoing port 465 on new cloud servers).
   From the backend container:

   ```bash
   lenovo$ for p in 465 587; do sudo docker compose --project-directory /opt/openvolley exec -T ov-backend node -e "const s=require('net').connect($p,'smtp.migadu.com');s.setTimeout(5000);s.on('connect',()=>{console.log($p,'open');process.exit(0)}).on('timeout',()=>{console.log($p,'blocked');process.exit(1)}).on('error',e=>{console.log($p,e.code);process.exit(1)})"; done
   ```

   465 open: keep `SMTP_PORT=465`. Only 587 open: use `SMTP_PORT=587` (STARTTLS, enforced).
4. **Settings** (lenovoserver; the password never touches the shell history, a command line or
   the repo): `~/ov-ops/set-smtp-password.sh` (or `SMTP_PORT=587 ~/ov-ops/set-smtp-password.sh`).
   It asks for the mailbox password (hidden), stores it in Vaultwarden (folder OpenVolley,
   entry "OpenVolley noreply@openvolley.app SMTP"), and writes `SMTP_HOST`, `SMTP_PORT`,
   `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `MANAGER_URL` into `/opt/openvolley/.env` over ssh
   stdin, with a timestamped backup `.env.bak-<UTC>` (mode 600). It restarts nothing.
   **It was written for hetzner** (`HOST=hetzner`, over ssh): adapt it to lenovoserver before its
   next use, and never run it as it is.
5. **Activate** (a backend recreate; weekday, not during a match):

   ```bash
   lenovo$ sudo docker compose --project-directory /opt/openvolley config -q && sudo docker compose --project-directory /opt/openvolley up -d ov-backend
   lenovo$ sudo docker compose --project-directory /opt/openvolley logs ov-backend 2>&1 | grep '\[Mail\]'   # "[Mail] account emails on: SMTP smtp.migadu.com:465 ..."
   ```

   "account emails off (...)" names what is missing.
6. **Check**: manager.openvolley.app, "Sign in", "Forgot password?" with your own address. The
   mail arrives within a minute; the link opens "Set a new password"; afterwards every device is
   signed out and a "password was changed" notice arrives. A failed send is in
   `sudo docker compose --project-directory /opt/openvolley logs ov-backend | grep 'reset-password mail failed'` (addresses masked).
7. **Watch** (any time): the mail counters are in the internal health body,
   `lenovo$ sudo docker compose --project-directory /opt/openvolley exec -T ov-backend wget -qO- http://127.0.0.1:8080/health` (or the
   status network), under `mail`: `budgets.account` (reset, password changed) and
   `budgets.confirm` (confirmation links), 50 each per hour, with `used`, `dropped` this hour
   and `droppedTotal`; `exhausted` names a budget that is used up; `inboxDropped` counts mails
   held back because one inbox already got 5 that hour; `failed` counts SMTP errors. A used-up
   budget only drops mails (logged as `[mail] hourly ... budget ... used up`); the server stays
   healthy. A burst of sign-ups can use up `confirm` but never `account`.

To switch the mails off again: empty `SMTP_PASS=` in `/opt/openvolley/.env` (with `sudo`),
`sudo docker compose --project-directory /opt/openvolley up -d ov-backend`.
To rotate the password: set it in Migadu, then run the script again (it replaces the lines).

## Edge and mail domain (Cloudflare, DNS)

Target values (owner, Cloudflare dashboard and DNS; nothing in this kit sets them). Check them
with `escoresheet/deploy/check-edge.sh` (read-only) before go-live and after every change here;
it exits 0 only when all of them hold.

- SSL/TLS, Edge Certificates: http:// answers a redirect to https:// on every host but the
  backend's API; **Minimum TLS Version 1.2** (TLS 1.0/1.1 refused). Older apps (3.x before
  13.11.2026 turned a typed bare address into `http://`) still call `http://backend.openvolley.app`:
  a redirect fails their CORS preflights (a preflight never follows one), a call that follows it
  arrives with `Origin: null` (refused), and a ws:// socket cannot follow it. So while such apps
  are in the field, no zone-wide **Always Use HTTPS**: a Single Redirect rule
  `(not ssl and http.host ne "backend.<domain>")` to `concat("https://", http.host, http.request.uri.path)`,
  301, query string kept. The backend redirects its own pages and every address opened in a
  browser (cf-visitor, `lib/plainHttp.js`), and answers API calls, preflights and ws:// as before,
  with one `[HTTP] plain http answered (SEC-61)` line a minute per kind and app origin and the
  counts under `plainHttp` in the internal /health. When those lines stop (or the owner accepts
  that these apps lose the cloud), Always Use HTTPS may cover `backend.` too. `get.` redirects
  its pages and the installer itself (pkgs/Caddyfile).
- HSTS: `max-age=31536000; includeSubDomains`, no preload until every subdomain is HTTPS-only
  (then `preload` and the hstspreload.org submission). The backend (cloud mode) and
  `ov-pkgs` (pkgs/Caddyfile) send it themselves; Cloudflare's HSTS setting covers the Pages sites.
- CAA on `openvolley.app`: `0 issue "pki.goog"`, `0 issue "letsencrypt.org"`,
  `0 issue "ssl.com"`, the same three as `issuewild`, and `0 iodef "mailto:<security contact>"`.
  Compare with the CAA records Cloudflare adds for its own certificates (Universal SSL): its CAs
  must stay on the list, or certificate renewal fails.
- DMARC (`_dmarc.openvolley.app` TXT), keeping `rua`: read the aggregate reports for both
  senders (Migadu: `noreply@`, account mails; Resend: `escoresheet@`, match mails) until both
  pass SPF or DKIM aligned, then `p=quarantine; pct=25`, `50`, `100` over a few weeks, then
  `p=reject; pct=25`, then `100`. Each step only after a week of clean reports.

```bash
build$ escoresheet/deploy/check-edge.sh            # CAA, DMARC, TLS 1.0/1.1/1.2, http->https, HSTS
```

## Rollback

| Situation | Action |
|---|---|
| Before go-live (step 10) | `docker compose down`. Nothing public changed. |
| Bad backend release | Put the previous tag (from `/opt/openvolley/DEPLOYED.log`) back into `OV_BACKEND_IMAGE` (with `sudo`), check `sudo docker compose --project-directory /opt/openvolley config --images` shows it (if not, the shell exports `OV_BACKEND_IMAGE`: see Shell hygiene), and `sudo docker compose --project-directory /opt/openvolley up -d ov-backend`. If the image was pruned: `sudo sh -c 'gunzip -c /opt/openvolley/images/openvolley-backend-<sha>.tar.gz \| docker load'` first. Same database and storage, so sessions survive and no data moves. If the release changed the schema, first restore the pre-deploy dump into a side container (as `restore-test.sh` does) and compare. Back on the newer image after a rollback to one from before `db/033`: `sudo docker compose --project-directory /opt/openvolley exec ov-backend node scripts/scoresheet-records.mjs --apply` (the PDFs the older image stored have no `match_scoresheets` record; backend README "Files stored before this change"). |
| Data corruption | "Restore the database" below. |
| lenovoserver lost | Same compose on another host (never the club's Hetzner VPS) with the **same `TUNNEL_TOKEN`** and the newest dump from lenovoserver's borg backup on the NAS (RUNBOOK-move-to-own-vm.md, steps 3-9, restoring that dump instead of reading from `old`; it needs the backup private key). No DNS change. Make sure the lenovoserver `ov-tunnel` is stopped, or Cloudflare splits traffic between both. |
| Anything on a match day | LAN mode / Pi / desktop build from `pre-selfhost`. Scoring never depends on the cloud. |

## Restore the database (data corruption)

A restore goes into a **fresh** database (`restore-db.sh`), never over the live one with
`pg_restore --clean`: that keeps going after errors (a half-restored database looks fine) and
does not remove objects or rows missing from the dump. The script runs `pg_restore
--exit-on-error --single-transaction`, keeps the current database as
`openvolley_pre_restore_<UTC>`, and on any error or count mismatch puts everything back as it was.

```bash
# 1. stop writes and the backup timers (a restored, smaller DB must not trip or feed the count guard)
lenovo$ sudo systemctl stop openvolley-backup.timer openvolley-backup-files.timer
lenovo$ sudo docker compose --project-directory /opt/openvolley stop ov-tunnel ov-backend
# 2. newest GOOD dump + its .counts (/data/openvolley/backups; older ones: lenovoserver's borg backup
#    on the NAS), decrypted with the private key, put on the pg fs
lenovo$ set -o pipefail; D=db-<UTC>
lenovo$ sudo cat /data/openvolley/backups/$D.dump.gpg | gpg -o /dev/shm/db.dump -d
lenovo$ sudo install -d -m 700 /data/openvolley/pg/import && sudo install -m 600 /dev/shm/db.dump /data/openvolley/backups/$D.counts /data/openvolley/pg/import/
lenovo$ shred -u /dev/shm/db.dump
# 3. restore (refuses while backend/tunnel/timers run; checks the .counts file)
lenovo$ sudo /opt/openvolley/restore-db.sh --counts /data/openvolley/pg/import/db-<UTC>.counts /data/openvolley/pg/import/db.dump
# 4. roles, then the backend
lenovo$ sudo /opt/openvolley/apply-roles.sh < escoresheet/backend/db/roles.sql
lenovo$ env | grep -E '^(OV_|TUNNEL_TOKEN)=' ; sudo docker compose --project-directory /opt/openvolley up -d && sudo docker compose --project-directory /opt/openvolley ps
lenovo$ sudo docker compose --project-directory /opt/openvolley exec ov-backend node -e 'fetch("http://127.0.0.1:8080/health").then(async r=>console.log(r.status, await r.text()))'
# 4b. scoresheet PDFs stored after the dump have lost their match_scoresheets record (db/033): record them again
lenovo$ sudo docker compose --project-directory /opt/openvolley exec ov-backend node scripts/scoresheet-records.mjs --apply
# 5. backups back on (restore-db.sh touched counts.reset: the first run takes the restored counts as baseline)
lenovo$ sudo systemctl start openvolley-backup.service && journalctl -u openvolley-backup -n 5 --no-pager
lenovo$ sudo systemctl enable --now openvolley-backup.timer openvolley-backup-files.timer
# 6. clean up once satisfied (the old database stays for comparison until then)
lenovo$ sudo sh -c 'shred -u /data/openvolley/pg/import/* && rmdir /data/openvolley/pg/import'
lenovo$ sudo docker compose --project-directory /opt/openvolley exec -T ov-postgres psql -U ov_owner -d postgres -c 'DROP DATABASE "openvolley_pre_restore_<UTC>"'
```

If `/health` reports the floor below `OV_MIN_MATCHES` because the dump is older, lower it in
`.env` and `sudo docker compose --project-directory /opt/openvolley up -d ov-backend`. Apps
from this release on send a match the server no longer has again from their own queue (an
update answered `OV_MATCH_UNKNOWN`, or a set or event whose match is missing): only matches
whose jobs the device still holds (sent jobs are kept 7 days; a closed match's local copy may
be gone). Older apps do not: prefer the point-in-time restore below, which loses minutes. If
the restore-test floor (`~/ov-ops/restore-floor` on lenovoserver) is above the restored counts,
delete that file after the next good backup.

If `ov-postgres` itself refuses to start with "no PG_VERSION, but a cluster existed", PGDATA was
lost: stop it, move `/data/openvolley/pg/data` aside (`install -d -o 70 -g 70 -m 700` a new
one), remove `/data/openvolley/pg/state/initialized`, start `ov-postgres` (fresh initdb), then
follow the steps above.

## Restore the database to a point in time

The WAL segments (`backups/wal/*.gpg`, every finished segment, at least every 5 min while
anything is written) replayed on the newest nightly base backup (`base-<UTC>.tar.gpg`) before
the target bring the whole cluster back to that minute. It replaces the cluster (every
database in it), so first try the dump restore above when an hour of loss is acceptable.
Base backups and WAL are kept 7 days on the server, longer on the NAS (`nas-pull.sh`).

```bash
# 1. stop writes and the backup timers, then Postgres; keep the current cluster aside
lenovo$ sudo systemctl stop openvolley-backup.timer openvolley-backup-files.timer
lenovo$ sudo docker compose --project-directory /opt/openvolley stop ov-tunnel ov-backend ov-postgres
lenovo$ sudo mv /data/openvolley/pg/data /data/openvolley/pg/data.pre_pitr_<UTC>
lenovo$ sudo install -d -o 70 -g 70 -m 700 /data/openvolley/pg/data /data/openvolley/pg/restore_wal
# 2. the newest base backup BEFORE the target time, and every WAL segment, decrypted (private key)
lenovo$ set -o pipefail; B=base-<UTC>
lenovo$ sudo cat /data/openvolley/backups/$B.tar.gpg | gpg -d | sudo tar -C /data/openvolley/pg/data -xf -
lenovo$ for f in /data/openvolley/backups/wal/*.gpg; do sudo cat "$f" | gpg -d | sudo tee "/data/openvolley/pg/restore_wal/$(basename "$f" .gpg)" >/dev/null; done
lenovo$ sudo chown -R 70:70 /data/openvolley/pg/data /data/openvolley/pg/restore_wal
# 3. recovery settings: replay to the target (UTC), then promote
lenovo$ printf "restore_command = 'cp /ovpg/restore_wal/%%f %%p'\nrecovery_target_time = '2026-11-08 15:42:00+00'\nrecovery_target_action = 'promote'\n" | sudo tee -a /data/openvolley/pg/data/postgresql.auto.conf
lenovo$ sudo -u '#70' touch /data/openvolley/pg/data/recovery.signal
lenovo$ sudo docker compose --project-directory /opt/openvolley up -d ov-postgres && sudo docker compose --project-directory /opt/openvolley logs -f ov-postgres   # wait for "database system is ready to accept connections"
# 4. remove the recovery lines again (they stay in postgresql.auto.conf), check, then the backend
lenovo$ sudo sed -i '/^restore_command\|^recovery_target/d' /data/openvolley/pg/data/postgresql.auto.conf
lenovo$ sudo docker compose --project-directory /opt/openvolley exec -T ov-postgres psql -U ov_owner -d openvolley -c 'select max(updated_at) from matches'
lenovo$ sudo docker compose --project-directory /opt/openvolley restart ov-postgres && sudo docker compose --project-directory /opt/openvolley up -d
# 5. backups back on: the restored cluster starts a new timeline; take a base backup at once
lenovo$ sudo touch /data/openvolley/backups/counts.reset && sudo systemctl start openvolley-backup-files.service
lenovo$ sudo systemctl enable --now openvolley-backup.timer openvolley-backup-files.timer
# 6. once satisfied
lenovo$ sudo rm -rf /data/openvolley/pg/restore_wal /data/openvolley/pg/data.pre_pitr_<UTC>
```

Then step 4b of the dump restore (scoresheet records) and, if the storage was lost too, the
storage restore below.

## Restore the storage (scoresheets, owner records, match backups, the Global store)

`restore-storage.sh` unpacks the newest `scoresheets-<UTC>.tar.gpg` (the PDFs with their owner
records `.owners`: without them the backend refuses each scoresheet to its own scorer), the newest
`global-<UTC>.tar.gpg` (the Global tool's store `global/`, its only copy) and then
every `snapshots-<UTC>.tar.gpg` oldest first (each holds the `backup/` files of ~26 h). It needs
the private key, so restore into a scratch directory where the key is and copy the result over:

```bash
lenovo$ escoresheet/deploy/restore-storage.sh --from <nas copy of the backups> --dry-run /dev/shm/ov-storage   # lists what it would unpack
lenovo$ install -d -m 700 /dev/shm/ov-storage && escoresheet/deploy/restore-storage.sh --from <nas copy> [--at <UTC>] /dev/shm/ov-storage
lenovo$ sudo docker compose --project-directory /opt/openvolley stop ov-tunnel ov-backend     # on the server
lenovo$ rsync -a /dev/shm/ov-storage/ <server>:/data/openvolley/storage/ && rm -rf /dev/shm/ov-storage
lenovo$ ssh <server> 'sudo find /data/openvolley/storage -mindepth 1 -maxdepth 1 \( -name scoresheets -o -name .owners -o -name backup -o -name global \) -exec chown -R 1000:1000 {} + && sudo docker compose --project-directory /opt/openvolley up -d'
lenovo$ ssh <server> 'sudo docker compose --project-directory /opt/openvolley exec ov-backend node scripts/scoresheet-records.mjs --apply'
```

A tar from before the owner records were backed up restores no `.owners`; the script says so,
and each scoresheet then needs its owners set again (`scripts/storage-owner.mjs`).
`deploy/tests/backup.test.sh` runs a backup and this restore end to end with a throwaway key.

## Uninstall (removes every trace from the VM)

Used to remove OpenVolley from the hetzner VPS after the move to lenovoserver (16.10.2026).
`host#` is root on the host being cleaned (on lenovoserver: `sudo -i`).

```bash
host# cd /opt/openvolley && docker compose down --rmi local     # containers + networks
host# systemctl disable --now openvolley-backup.timer openvolley-backup-files.timer
host# rm -f /etc/systemd/system/openvolley-backup* /usr/local/sbin/backup-openvolley.sh && systemctl daemon-reload
host# umount /data/openvolley/pg /data/openvolley/storage
host# sed -i '/openvolley/d' /etc/fstab && systemctl daemon-reload      # only our lines contain "openvolley"
host# chattr -i /data/openvolley/pg /data/openvolley/storage
host# rm -rf /data/openvolley /var/lib/openvolley /var/lib/openvolley-status /var/lib/openvolley-backup /etc/openvolley /opt/openvolley
host# userdel -r ovbackup
host# docker rmi $(docker images openvolley-backend -q) 2>/dev/null; true
```

Check `grep -n openvolley /etc/fstab` prints nothing first, and keep the off-site copies on the NAS.
On hetzner, then revert the exclusion in `postgres-autopatch.sh` / `backup-postgres.sh` and the
sshd drop-in, if step 1 added them.
