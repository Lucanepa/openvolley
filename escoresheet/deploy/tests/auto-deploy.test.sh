#!/usr/bin/env bash
# Offline tests for auto-deploy.sh: off by default, what it deploys, what it
# leaves to a person (database, kit, backend with web app), the checks it
# waits for, a live match, and the stop after a failed deploy. git is real
# (scratch repositories); ssh and curl are stubs in a scratch PATH and
# build-image.sh is one in the scratch repository. Nothing leaves the machine.
#
#   escoresheet/deploy/tests/auto-deploy.test.sh
set -euo pipefail
KIT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
T=$(mktemp -d "${TMPDIR:-/tmp}/ov-auto-deploy-test.XXXXXX")
trap 'rm -rf -- "$T"' EXIT
PASS=0
ok() { PASS=$((PASS + 1)); echo "ok   $*"; }
bad() { echo "FAIL $*" >&2; [[ -f "$T/out" ]] && sed 's/^/     /' "$T/out" >&2; sed 's/^/     call: /' "$CALLS" >&2; exit 1; }

export HOME="$T/home" CALLS="$T/calls" FAKE="$T" GIT_CONFIG_NOSYSTEM=1
mkdir -p "$HOME" "$T/bin"
git config --global user.name t && git config --global user.email t@example.invalid
git config --global init.defaultBranch main && git config --global commit.gpgsign false

cat >"$T/bin/ssh" <<'STUB'
#!/usr/bin/env bash
cmd=${*: -1}
case "$cmd" in
  *OV_BACKEND_IMAGE*) [[ -z "${FAKE_SSH_DOWN:-}" ]] || exit 255; cat "$FAKE/image" ;;
  *"docker image inspect"*) [[ -n "${FAKE_SHIPPED:-}" ]] ;;
  *systemd-run*) echo "deploy ${cmd##* }" >>"$CALLS"; [[ "$cmd" != *--any-time* ]] || echo ANYTIME >>"$CALLS"; exit "${FAKE_DEPLOY_RC:-0}" ;;
  *"cat /run/"*) printf '%s\n' "${FAKE_DEPLOY_OUT:-}" ;;
  *) echo "unexpected ssh: $cmd" >>"$CALLS"; exit 1 ;;
esac
STUB
cat >"$T/bin/curl" <<'STUB'
#!/usr/bin/env bash
url=${*: -1}
case "$url" in
  https://api.github.com/*) sha=${url#*/commits/}; sed "s/HEAD_SHA/${sha%%/*}/g" "$FAKE/checks.json" ;;
  https://health.example.invalid/*) [[ -z "${FAKE_PUBLIC_DOWN:-}" ]] && echo '{"status":"ok"}' ;;
  https://ntfy.example.invalid/*) while (( $# )); do [[ "$1" != -d ]] || echo "ntfy $2" >>"$CALLS"; shift; done ;;
  *) echo "unexpected curl: $url" >>"$CALLS"; exit 1 ;;
esac
STUB
# the backend's tests in containers: only that they ran, on which commit
cat >"$T/bin/docker" <<'STUB'
#!/usr/bin/env bash
[[ "$*" != *"npm test"* ]] || { echo tests >>"$CALLS"; echo "ℹ pass ${FAKE_TESTS_PASS:-2800}"; exit "${FAKE_TESTS_RC:-0}"; }
[[ "$*" != *"/collect.sh"* ]] || { for a in "$@"; do [[ "$a" != *:/out ]] || touch "${a%:/out}/ld-stub"; done; }
STUB
chmod +x "$T/bin/"*
export PATH="$T/bin:$PATH"

W="$T/work"
put() { mkdir -p "$W/$(dirname "$1")"; echo "$RANDOM$RANDOM" >>"$W/$1"; }
merge() { local f; for f in "$@"; do put "$f"; done; git -C "$W" add -A; git -C "$W" commit -qm "$*"; git -C "$W" push -q origin main; }
git init -q --bare "$T/origin.git"
git clone -q "$T/origin.git" "$W" 2>/dev/null
mkdir -p "$W/escoresheet/deploy"
cat >"$W/escoresheet/deploy/build-image.sh" <<'STUB'
#!/usr/bin/env bash
echo "build $* $(git -C "$(dirname "$0")" rev-parse --short=12 HEAD)" >>"$CALLS"
exit "${FAKE_BUILD_RC:-0}"
STUB
cat >"$W/escoresheet/deploy/restore-test.sh" <<'STUB'
#!/usr/bin/env bash
echo "restore ${RT_BACKEND_IMAGE}" >>"$CALLS"
echo "[restore-test] backend image ${FAKE_RT_IMAGE:-$RT_BACKEND_IMAGE}, postgres image x"
exit "${FAKE_RESTORE_RC:-0}"
STUB
chmod +x "$W/escoresheet/deploy/"{build-image,restore-test}.sh
merge escoresheet/backend/server.js escoresheet/backend/lib/a.js escoresheet/backend/db/001.sql escoresheet/frontend/src/a.js
git clone -q "$T/origin.git" "$T/src"

head12() { git -C "$W" rev-parse --short=12 HEAD; }
checks() {  # NAME=STATUS[:APP] ...
  local c n s a out=()
  for c in "$@"; do
    n=${c%%=*}; s=${c#*=}; a=15368
    [[ "$s" != *:* ]] || { a=${s#*:}; s=${s%%:*}; }
    if [[ "$s" == pending ]]; then out+=("{\"name\":\"$n\",\"head_sha\":\"HEAD_SHA\",\"app\":{\"id\":$a},\"status\":\"in_progress\",\"conclusion\":null}")
    else out+=("{\"name\":\"$n\",\"head_sha\":\"HEAD_SHA\",\"app\":{\"id\":$a},\"status\":\"completed\",\"conclusion\":\"$s\"}"); fi
  done
  (IFS=,; echo "{\"total_count\":${#out[@]},\"check_runs\":[${out[*]}]}") >"$T/checks.json"
}
GREEN=(scan=success test=success backend=success)
start() {  # production runs main as it is now; no state, checks green
  echo "openvolley-backend:$(head12)" >"$T/image"
  rm -rf "$HOME/ov-ops"; : >"$CALLS"; checks "${GREEN[@]}"
}
run() { env AD_ENABLED=1 AD_SRC="$T/src" AD_NTFY_URL=https://ntfy.example.invalid/ov AD_HEALTH_URL=https://health.example.invalid/ AD_WATCH_MIN=1 AD_WATCH_SLEEP=0 "$@" "$KIT/auto-deploy.sh" >"$T/out" 2>&1; }
says() { grep -qF -- "$1" "$T/out" || bad "expected \"$1\""; }
quiet() { ! grep -qE '^(tests|build|restore|deploy|unexpected)' "$CALLS" || bad "$1: built or deployed"; }

# 1. off
start; merge escoresheet/backend/lib/a.js
run AD_ENABLED= || bad "off must exit 0"
says "off (AD_ENABLED"; [[ ! -s "$CALLS" ]] || bad "off did something"
ok "off by default: nothing is asked, built or deployed"

# 2. nothing for the image
start; run || bad "up to date"; says "up to date"; quiet "up to date"
merge escoresheet/frontend/src/a.js escoresheet/backend/tests/a.test.js escoresheet/backend/README.md
run || bad "no image change"; says "up to date"; quiet "web, tests and docs"
ok "no deploy without a change in the image (web app, tests, docs)"

# 3. a backend change, all green
merge escoresheet/backend/lib/a.js
run || bad "deploy"
[[ "$(cat "$CALLS")" == "tests
build  $(head12)
restore openvolley-backend:$(head12)
build --ship ov-vps $(head12)
deploy openvolley-backend:$(head12)
ntfy openvolley-backend:$(head12) is live (before: $(cat "$T/image"))" ]] || bad "steps"
ok "a green backend change: tested here, built from that commit, tried on a restored backup, shipped, deployed, told; web merges before it do not matter"
start; merge escoresheet/backend/lib/a.js
run FAKE_SHIPPED=1 || bad "shipped"; ! grep -q '^build --ship' "$CALLS" || bad "built again"
ok "an image already on the host is not shipped again"

# 4. --check changes nothing, also while off
start; merge escoresheet/backend/lib/a.js
AD_SRC="$T/src" "$KIT/auto-deploy.sh" --check >"$T/out" 2>&1 || bad "--check"
says "would deploy openvolley-backend:$(head12)"; [[ ! -s "$CALLS" ]] || bad "--check did something"
ok "--check says what it would do and changes nothing"

# 5. left to a person, told once, and still held under a later harmless merge
held() {  # TEXT FILE...
  local want=$1; shift
  start; merge "$@"; merge escoresheet/backend/lib/b.js
  run || bad "held exits 0"; says "HELD: $want"
  run || bad "held again"; quiet "$want"
  [[ "$(grep -c '^ntfy' "$CALLS")" == 1 ]] || bad "one alert for $want"
}
held "database change" escoresheet/backend/db/002.sql
held "database change" escoresheet/backend/scripts/migrate/run.mjs
held "database change" escoresheet/backend/scripts/check-schema.mjs
held "deploy kit change" escoresheet/deploy/compose.yaml
held "deploy kit change" escoresheet/deploy/Dockerfile.backend
held "backend and web app changed together" escoresheet/backend/lib/a.js escoresheet/frontend/src/a.js
ok "migrations, the deploy kit, and backend with web app in one merge wait for a person, with one alert"
# the same through a real merge commit
start
git -C "$W" checkout -qb topic; put escoresheet/backend/lib/a.js; git -C "$W" add -A; git -C "$W" commit -qm b
put escoresheet/frontend/src/a.js; git -C "$W" add -A; git -C "$W" commit -qm w
git -C "$W" checkout -q main; git -C "$W" merge -q --no-ff -m m topic; git -C "$W" push -q origin main; git -C "$W" branch -qD topic
run || bad "merge commit"; says "changed together"; quiet "merge commit"
ok "a pull request with both in separate commits counts as one change"

# 6. the checks
start; merge escoresheet/backend/lib/a.js
for c in "scan=success test=pending backend=success" "scan=success backend=success" "scan=success test=success:999 backend=success" "${GREEN[*]} deploy-tests=pending"; do
  read -ra a <<<"$c"; checks "${a[@]}"
  run || bad "waiting exits 0 ($c)"; says "waiting for the check"; quiet "$c"
done
[[ ! -s "$CALLS" ]] || bad "waiting is no alert"
for c in "scan=success test=failure backend=success" "scan=success test=cancelled backend=success" "${GREEN[*]} deploy-tests=failure" "${GREEN[*]} test=failure"; do
  read -ra a <<<"$c"; checks "${a[@]}"
  run || bad "red exits 0 ($c)"; says "is not green"; quiet "$c"
done
echo '{"message":"rate limited"}' >"$T/checks.json"
! run || bad "an odd answer must fail"; quiet "odd answer"
ok "missing, running, red, or another app's checks: no deploy; an answer it cannot read neither"

# 7. a live match (the text is deploy.sh's own)
grep -qF 'live relay room(s) in the running backend' "$KIT/deploy.sh" || bad "deploy.sh words its refusal differently now"
grep -qF "printf '[deploy] FATAL: %s\\n'" "$KIT/deploy.sh" || bad "deploy.sh prefixes its errors differently now"
start; merge escoresheet/backend/lib/a.js
run FAKE_DEPLOY_RC=1 FAKE_DEPLOY_OUT='[deploy] FATAL: 2 live relay room(s) in the running backend: a restart drops them. --any-time overrides' || bad "live match exits 0"
says "a match is live"; [[ ! -e "$HOME/ov-ops/auto-deploy/stopped" ]] || bad "stopped by a live match"
! grep -q 'ntfy\|ANYTIME' "$CALLS" || bad "live match: alert or --any-time"
run || bad "after the match"; says "deployed openvolley-backend:$(head12)"
[[ "$(grep -c '^tests' "$CALLS")" == 1 && "$(grep -c '^restore' "$CALLS")" == 1 ]] || bad "tested again after the match"
ok "a live match: waits without an alert, never --any-time, deploys on a later run"

# 8. a failed deploy stops everything until --resume
start; merge escoresheet/backend/lib/a.js
! run FAKE_DEPLOY_RC=1 FAKE_DEPLOY_OUT='[deploy] FATAL: rolled back to openvolley-backend:old1' || bad "a failed deploy must fail"
grep -q '^ntfy .*rolled back to openvolley-backend:old1' "$CALLS" || bad "failure not told"
merge escoresheet/backend/lib/b.js; : >"$CALLS"
run || bad "stopped exits 0"; says "stopped since a failed deploy"; [[ ! -s "$CALLS" ]] || bad "went on after a failure"
"$KIT/auto-deploy.sh" --resume >"$T/out" 2>&1 || bad "--resume"; [[ ! -s "$CALLS" ]] || bad "--resume deployed"
run || bad "after --resume"; says "deployed openvolley-backend:$(head12)"
start; merge escoresheet/backend/lib/a.js
! run FAKE_DEPLOY_RC=255 FAKE_DEPLOY_OUT='[deploy] FATAL: 1 live relay room(s) in the running backend: old log' || bad "a lost connection must fail"
[[ -e "$HOME/ov-ops/auto-deploy/stopped" ]] || bad "lost connection: not stopped"
ok "a failed deploy or a lost connection: told, and nothing more until --resume"

# 9. a failed build leaves production alone and is tried again; odd states of production
start; merge escoresheet/backend/lib/a.js
! run FAKE_BUILD_RC=1 || bad "failed build"; ! run FAKE_BUILD_RC=1 || bad "failed build again"
! grep -q '^deploy' "$CALLS" || bad "deployed without a build"
[[ "$(grep -c '^ntfy' "$CALLS")" == 1 && "$(grep -c '^build' "$CALLS")" == 2 ]] || bad "failed build: one alert, tried again"
for i in openvolley-backend:local-dirty "openvolley-backend:abcdef123456" ""; do
  echo "$i" >"$T/image"; : >"$CALLS"; ! run || bad "image '$i' must fail"; quiet "image '$i'"
done
start; merge escoresheet/backend/lib/a.js; ! run FAKE_SSH_DOWN=1 || bad "no ssh must fail"; quiet "no ssh"
ok "a failed build, an unknown running image or no connection: production untouched, told once"

# 10. the checks on this machine, and the public address afterwards
for c in FAKE_TESTS_RC=1 FAKE_TESTS_PASS=0 FAKE_RESTORE_RC=1 FAKE_RT_IMAGE=openvolley-backend:other; do
  start; merge escoresheet/backend/lib/a.js
  ! run "$c" || bad "$c must fail"; says "production is unchanged"
  ! grep -qE '^(build --ship|deploy)' "$CALLS" || bad "$c: shipped or deployed"
  [[ "$(grep -c '^ntfy' "$CALLS")" == 1 ]] || bad "$c: not told"
done
ok "red tests here, no test results, a backup it does not start on, or a check of another image: nothing leaves this machine"
start; merge escoresheet/backend/lib/a.js
! run FAKE_PUBLIC_DOWN=1 || bad "a silent public address must fail"
grep -q "^ntfy .*does not answer healthy.*deploy.sh $(cat "$T/image")" "$CALLS" || bad "public address: not told how to go back"
[[ -e "$HOME/ov-ops/auto-deploy/stopped" ]] || bad "public address: not stopped"
ok "a public address that does not answer after a deploy: told with the way back, and stopped"

echo "auto-deploy.test.sh: ${PASS} passed"
