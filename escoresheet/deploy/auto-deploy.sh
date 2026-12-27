#!/usr/bin/env bash
# auto-deploy.sh [--check | --resume]
#
# Puts a merged backend change into production without anyone at the keyboard.
# Runs on the build machine (lenovoserver) from openvolley-auto-deploy.timer,
# every 10 minutes. OFF unless AD_ENABLED=1 is in its settings file, and the
# timer is installed by hand (header of systemd/openvolley-auto-deploy.service).
#
# It only pulls: GitHub, its workflows and Claude hold no key to a server.
#
#   1. main as GitHub has it, and the image production runs (OV_BACKEND_IMAGE)
#   2. nothing in the image changed between the two: done
#   3. a change it must not deploy alone is left to a person, with one alert:
#        - backend/db, scripts/migrate*, scripts/check-schema.mjs: a rollback
#          does not undo a migration
#        - escoresheet/deploy: the kit on the host is copied by hand, and this
#          run would build with the changed scripts
#        - one merge that changes the backend and the web app: their order matters
#      It holds everything after it too, until someone deploys (Updating in
#      RUNBOOK-hetzner.md); then the comparison starts from there.
#   4. the checks of that very commit on main are green (AD_CHECKS, from
#      GitHub Actions only); still running: the next run looks again
#   5. on this machine, before anything reaches the host:
#        - the backend's own tests again, in throwaway containers (auto-deploy-tests.sh)
#        - the image is built, and restore-test.sh boots it on the newest
#          backup: a restored copy of production
#   6. build-image.sh --ship, then deploy.sh on the host: it refuses while a
#      live match is connected (the next run tries again; --any-time is never
#      used), takes a dump first, and puts the previous image back when the
#      new one is not healthy
#   7. the public address answers healthy for AD_WATCH_MIN minutes
#   A deploy that fails, or an address that does not answer after one, stops
#   all further deploys until `auto-deploy.sh --resume`.
#   What it cannot see: a backend that is healthy but wrong.
#
# Only code that is merged ever runs here. This machine holds the signing
# keys, the backup key and the way into production, so the tests of a pull
# request nobody merged stay on GitHub's machines, which are thrown away.
#
# Options:
#   --check    says what a run would do and changes nothing (works while off)
#   --resume   allows deploys again after a failed one; deploys nothing itself
#
# Settings (env or ${AD_CONF:-~/.config/openvolley/auto-deploy.env}):
#   AD_ENABLED      1 = on; anything else: off
#   AD_HOST         ov-vps (ssh alias that works without a prompt, with sudo)
#   AD_SRC          ~/ov-ops/auto-deploy-src, a clone only this script uses
#   AD_REPO         Lucanepa/openvolley
#   AD_CHECKS       "scan test backend": each must be there and green
#   AD_CHECKS_IF_RUN  "workflow-hygiene deploy-tests": green when they ran
#   AD_HEALTH_URL   https://backend.openvolley.app/health
#   AD_WATCH_MIN    5
#   AD_STATE        ~/ov-ops/auto-deploy (the stop mark, the last alert)
#   AD_NTFY_URL     optional ntfy topic URL: deploys, holds and failures
#   AD_KUMA_PUSH_URL  optional Uptime Kuma push URL (heartbeat about 1 hour)
set -euo pipefail
umask 077

AD_CONF=${AD_CONF:-$HOME/.config/openvolley/auto-deploy.env}
if [[ -f "$AD_CONF" ]]; then
  # shellcheck source=/dev/null
  . "$AD_CONF"
fi
AD_ENABLED=${AD_ENABLED:-0}
AD_HOST=${AD_HOST:-ov-vps}
AD_SRC=${AD_SRC:-$HOME/ov-ops/auto-deploy-src}
AD_REPO=${AD_REPO:-Lucanepa/openvolley}
AD_CHECKS=${AD_CHECKS:-scan test backend}
AD_CHECKS_IF_RUN=${AD_CHECKS_IF_RUN:-workflow-hygiene deploy-tests}
AD_HEALTH_URL=${AD_HEALTH_URL:-https://backend.openvolley.app/health}
AD_WATCH_MIN=${AD_WATCH_MIN:-5}
AD_STATE=${AD_STATE:-$HOME/ov-ops/auto-deploy}
AD_NTFY_URL=${AD_NTFY_URL:-}
AD_KUMA_PUSH_URL=${AD_KUMA_PUSH_URL:-}

KIT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
CHECK=0
RESUME=0
case "${1:-}" in
  '') ;;
  --check) CHECK=1 ;;
  --resume) RESUME=1 ;;
  -h|--help) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
  *) echo "unknown argument: $1" >&2; exit 2 ;;
esac

log() { printf '[auto-deploy] %s\n' "$*"; }
post() {  # TITLE PRIORITY TAG TEXT
  [[ -n "$AD_NTFY_URL" ]] || return 0
  curl -fsS -m 10 -H "Title: $1" -H "Priority: $2" -H "Tags: $3" -d "$4" "$AD_NTFY_URL" >/dev/null || log "ntfy post failed"
}
once() {  # TITLE PRIORITY TAG TEXT: not again while the same text holds
  (( ! CHECK )) || return 0
  [[ "$(cat "$AD_STATE/alerted" 2>/dev/null)" != "$4" ]] || return 0
  printf '%s\n' "$4" >"$AD_STATE/alerted"
  post "$@"
}
kuma() {
  [[ -n "$AD_KUMA_PUSH_URL" ]] && (( ! CHECK )) || return 0
  curl -fsS -m 10 -G --data-urlencode "status=up" --data-urlencode "msg=$1" "$AD_KUMA_PUSH_URL" >/dev/null || true
}
finish() { log "$1"; kuma "$1"; exit 0; }        # nothing to do, or not yet
hold() {                                         # a person deploys this one
  log "HELD: $1"
  once "OpenVolley backend waits for you" default hourglass "$1"
  kuma "held"
  exit 0
}
fail() { printf '[auto-deploy] FAILED: %s\n' "$1" >&2; once "OpenVolley auto-deploy FAILED" high rotating_light "$1"; exit 1; }

mkdir -p "$AD_STATE"
if (( RESUME )); then
  rm -f -- "$AD_STATE/stopped" "$AD_STATE/alerted"
  log "deploys are allowed again from the next run on"
  exit 0
fi
if [[ "$AD_ENABLED" != 1 ]] && (( ! CHECK )); then log "off (AD_ENABLED is not 1 in ${AD_CONF})"; exit 0; fi

exec 8>"$AD_STATE/lock"
flock -n 8 || { log "another run is still working"; exit 0; }
if [[ -e "$AD_STATE/stopped" ]]; then
  log "stopped since a failed deploy: $(cat "$AD_STATE/stopped"). After looking into it: auto-deploy.sh --resume"
  (( CHECK )) || exit 0
fi
for c in git curl jq ssh docker; do command -v "$c" >/dev/null || fail "$c is not installed"; done
[[ "$AD_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ && "$AD_HOST" =~ ^[A-Za-z0-9_.@-]+$ && "$AD_HOST" != -* ]] || fail "AD_REPO or AD_HOST is not a plain name"

g() { git -C "$AD_SRC" "$@"; }
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=30 "$AD_HOST")

# --- 1. main, and what production runs ------------------------------------------
[[ -d "$AD_SRC/.git" ]] || fail "no clone at ${AD_SRC} (systemd/openvolley-auto-deploy.service says how)"
[[ -z "$(g status --porcelain)" ]] || fail "${AD_SRC} has local changes; it must be a clone nothing else uses"
g fetch --quiet --no-tags origin '+refs/heads/main:refs/remotes/origin/main' || fail "cannot fetch main"
TARGET=$(g rev-parse --verify 'refs/remotes/origin/main^{commit}')
image=$("${SSH[@]}" "sudo -n sed -n 's/^OV_BACKEND_IMAGE=//p' /opt/openvolley/.env") || fail "cannot read the running image from ${AD_HOST}"
[[ "$image" =~ ^openvolley-backend:([0-9a-f]{7,40})$ ]] || fail "the running image is not one build-image.sh made from a commit: '${image:0:80}'"
RUNNING=$(g rev-parse --verify --quiet "${BASH_REMATCH[1]}^{commit}") || fail "production runs ${image}, a commit main does not have"
g merge-base --is-ancestor "$RUNNING" "$TARGET" || fail "production runs ${image}, which is not an ancestor of main"

# --- 2. does the image change? ----------------------------------------------------
# what Dockerfile.backend.dockerignore lets in
IMAGE_PATHS=(escoresheet/backend/{server.js,package.json,package-lock.json,lib,db,scripts} escoresheet/deploy/Dockerfile.backend escoresheet/deploy/Dockerfile.backend.dockerignore)
changed() { g diff --name-only --no-renames "$1" "$2" -- "${@:3}"; }
[[ -n "$(changed "$RUNNING" "$TARGET" "${IMAGE_PATHS[@]}")" ]] || finish "up to date: ${image}, no backend change on main since"

SHORT=$(g rev-parse --short=12 "$TARGET")
TAG="openvolley-backend:${SHORT}"
log "production ${image}, main ${SHORT}"

# --- 3. what a person deploys -------------------------------------------------------
RANGE="${image#*:} to ${SHORT}"
files=$(changed "$RUNNING" "$TARGET" escoresheet/backend/db 'escoresheet/backend/scripts/migrate*' escoresheet/backend/scripts/check-schema.mjs)
[[ -z "$files" ]] || hold "database change in ${RANGE}: $(head -n3 <<<"$files" | tr '\n' ' ')"
files=$(changed "$RUNNING" "$TARGET" escoresheet/deploy ':(exclude)escoresheet/deploy/*.md' ':(exclude)escoresheet/deploy/tests')
[[ -z "$files" ]] || hold "deploy kit change in ${RANGE}: $(head -n3 <<<"$files" | tr '\n' ' ')"
while read -r c; do  # each merge (or direct push) on main
  [[ -n "$(changed "${c}^1" "$c" "${IMAGE_PATHS[@]}")" ]] || continue
  [[ -z "$(changed "${c}^1" "$c" escoresheet/frontend)" ]] || hold "backend and web app changed together in $(g rev-parse --short=12 "$c") ($RANGE)"
done < <(g rev-list --first-parent "${RUNNING}..${TARGET}")

# --- 4. the checks of this commit ------------------------------------------------------
runs=$(curl -fsS -m 30 -H 'Accept: application/vnd.github+json' \
  "https://api.github.com/repos/${AD_REPO}/commits/${TARGET}/check-runs?filter=latest&per_page=100") || fail "cannot read the checks from GitHub"
# prints missing | pending | failed | green; 15368 is GitHub Actions: no other app's check counts
check_state() {
  jq -r --arg n "$1" --arg sha "$TARGET" '
    [.check_runs[] | select(.name == $n and .app.id == 15368 and .head_sha == $sha)] |
    if length == 0 then "missing"
    elif any(.status == "completed" and .conclusion != "success") then "failed"
    elif any(.status != "completed") then "pending"
    else "green" end' <<<"$runs"
}
jq -e '.total_count <= 100' <<<"$runs" >/dev/null || fail "unexpected answer about the checks of ${SHORT}"
for n in $AD_CHECKS $AD_CHECKS_IF_RUN; do
  s=$(check_state "$n") || fail "unexpected answer about the checks of ${SHORT}"
  case "$s" in
    green) ;;
    missing) [[ " $AD_CHECKS_IF_RUN " == *" $n "* ]] || finish "waiting for the check ${n} of ${SHORT}" ;;
    pending) finish "waiting for the check ${n} of ${SHORT}" ;;
    *) hold "the check ${n} of ${SHORT} on main is not green" ;;
  esac
done

if (( CHECK )); then log "would deploy ${TAG}"; exit 0; fi

# --- 5. the checks on this machine -------------------------------------------------------
# the kit is the one production was deployed with (step 3 holds any change of it)
KIT="$AD_SRC/escoresheet/deploy"
if [[ "$(cat "$AD_STATE/checked" 2>/dev/null)" != "$TAG" ]]; then  # a match was live last time: not all of it again
  g checkout --quiet --detach "$TARGET"
  log "the backend's tests, here"
  "$KIT_DIR/auto-deploy-tests.sh" "$AD_SRC" "$TARGET" 8>&- || fail "the backend's tests of ${SHORT} fail on this machine; production is unchanged"
  "$KIT/build-image.sh" 8>&- || fail "building ${TAG}; production is unchanged"
  log "a restored backup, with the new image"
  RT_BACKEND_IMAGE="$TAG" "$KIT/restore-test.sh" 8>&- >"$AD_STATE/restore-test.log" 2>&1 || { tail -n 20 "$AD_STATE/restore-test.log"; fail "${TAG} does not start on a restored backup (restore-test.sh); production is unchanged"; }
  # restore-test.env may name another image, which would prove nothing
  grep -qF "backend image ${TAG}," "$AD_STATE/restore-test.log" || fail "restore-test.sh tested another image than ${TAG} (RT_BACKEND_IMAGE in restore-test.env); production is unchanged"
  printf '%s\n' "$TAG" >"$AD_STATE/checked"
fi

# --- 6. ship, deploy -----------------------------------------------------------------------
if "${SSH[@]}" "sudo -n docker image inspect ${TAG} >/dev/null 2>&1"; then
  log "${TAG} is on ${AD_HOST} already"
else
  g checkout --quiet --detach "$TARGET"
  "$KIT/build-image.sh" --ship "$AD_HOST" 8>&- || fail "building or shipping ${TAG}; production is unchanged"
fi

# As a unit of its own on the host: a dropped ssh connection must not stop
# deploy.sh between the switch and its health check. A second one cannot start
# while the unit runs.
LOG=/run/openvolley-auto-deploy.log
rc=0
# shellcheck disable=SC2029  # TAG and LOG expand here on purpose
"${SSH[@]}" "sudo -n systemd-run --quiet --wait --collect --unit=openvolley-auto-deploy-run -p Environment=HOME=/root -p StandardOutput=truncate:${LOG} -p StandardError=append:${LOG} /opt/openvolley/deploy.sh ${TAG}" || rc=$?
out=$("${SSH[@]}" "sudo -n cat ${LOG}" 2>&1) || true
printf '%s\n' "$out"
stop() { printf '%s %s (%s)\n' "$(date -u +%FT%TZ)" "$TAG" "$1" >"$AD_STATE/stopped"; }
if (( rc == 0 )); then
  rm -f -- "$AD_STATE/alerted"
  # --- 7. through the internet, as the apps reach it: down when 3 looks in a row fail
  down=0
  for (( i = 0; i < AD_WATCH_MIN * 4; i++ )); do
    if curl -fsS -m 10 "$AD_HEALTH_URL" 2>/dev/null | jq -e '.status == "healthy" or .status == "ok"' >/dev/null 2>&1; then down=0; else down=$((down + 1)); fi
    (( down < 3 )) || { stop "public address"; fail "${TAG} is deployed, but ${AD_HEALTH_URL} does not answer healthy. If it is the backend: sudo /opt/openvolley/deploy.sh ${image} on ${AD_HOST}. No further automatic deploys until auto-deploy.sh --resume"; }
    sleep "${AD_WATCH_SLEEP:-15}"
  done
  log "deployed ${TAG}"
  post "OpenVolley backend deployed" default white_check_mark "${TAG} is live (before: ${image})"
  kuma "deployed ${SHORT}"
  exit 0
fi
# deploy.sh's own refusal, before it changed anything that serves
if (( rc != 255 )) && grep -qE '^\[deploy\] FATAL: [0-9]+ live relay room\(s\) in the running backend' <<<"$out"; then
  finish "a match is live: ${TAG} waits"
fi
stop "exit ${rc}"
fail "deploy of ${TAG} (exit ${rc}): $(grep -F '[deploy] FATAL' <<<"$out" | tail -n1 | cut -c1-300). No further automatic deploys until auto-deploy.sh --resume; log on ${AD_HOST}: ${LOG}"
