#!/usr/bin/env bash
# auto-deploy-tests.sh <clone> <commit>
#
# The backend's tests (npm test, with its Postgres suites) of one merged
# commit, in throwaway containers on the build machine. auto-deploy.sh runs it
# before it builds the image; it can also stand in when GitHub's runners are
# down, for a commit that is on main.
#
# What the code under test can reach: a copy of that commit in a temporary
# directory, and a throwaway Postgres. Nothing else: no other folder of this
# machine, no docker socket, no variable of the caller, and no network but the
# one between the two (the packages are fetched before, without running any of
# their scripts). Capped at 3 processors and 4 GB, so the services of this machine go on.
#
# Settings: ADT_NODE_IMAGE, ADT_PG_IMAGE, ADT_TIMEOUT (1200 s)
set -euo pipefail
umask 077
SRC=${1:?clone}
COMMIT=${2:?commit}
ADT_NODE_IMAGE=${ADT_NODE_IMAGE:-node:24-trixie}
ADT_PG_IMAGE=${ADT_PG_IMAGE:-postgres:17-alpine}
ADT_TIMEOUT=${ADT_TIMEOUT:-1200}
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { echo "not a full commit: ${COMMIT:0:60}" >&2; exit 2; }

ID="ov-adt-$$-$(date +%s)"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/ov-adt.XXXXXX")
cleanup() {
  docker rm -f -v "$ID-pg" "$ID-npm" "$ID-test" >/dev/null 2>&1 || true
  docker network rm "$ID" >/dev/null 2>&1 || true
  rm -rf -- "$WORK"
}
trap cleanup EXIT
trap 'exit 143' TERM INT HUP
log() { printf '[auto-deploy-tests] %s\n' "$*"; }

# Named processors, not a share of all (--cpus): the test runner starts as many
# files at once as it sees processors, so it should see what it may use.
n=$(nproc)
CPUS="0-$(( n > 3 ? 2 : n - 1 ))"

# the committed tree only; the container's user must be able to read it
git -C "$SRC" archive --format=tar "$COMMIT" escoresheet | tar -x -C "$WORK"
BOX=(--label openvolley.auto-deploy-tests=1 --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges
  --memory 4g --memory-swap 4g --cpuset-cpus "$CPUS" --pids-limit 1024 --tmpfs '/tmp:exec,mode=1777' -e HOME=/tmp -e CI=1
  -v "$WORK/escoresheet:/w/escoresheet" -w /w/escoresheet/backend)

# npm ci with the network and without scripts, so nothing of a package runs here
log "packages of ${COMMIT:0:12}"
docker run --rm --name "$ID-npm" "${BOX[@]}" "$ADT_NODE_IMAGE" npm ci --ignore-scripts --no-audit --no-fund >"$WORK/npm.log" 2>&1 ||
  { tail -n 20 "$WORK/npm.log"; echo "npm ci failed" >&2; exit 1; }

docker network create --internal --label openvolley.auto-deploy-tests=1 "$ID" >/dev/null
docker run -d --name "$ID-pg" --network "$ID" --network-alias pg --label openvolley.auto-deploy-tests=1 \
  --memory 1g --memory-swap 1g --cpus 1 --pids-limit 256 --tmpfs /var/lib/postgresql/data:size=700m \
  -e POSTGRES_PASSWORD=test "$ADT_PG_IMAGE" >/dev/null
# over TCP: the first start of the image listens on its socket only
for _ in $(seq 1 60); do docker exec "$ID-pg" pg_isready -q -h 127.0.0.1 -U postgres && break; sleep 1; done
docker exec "$ID-pg" pg_isready -q -h 127.0.0.1 -U postgres || { echo "postgres did not start" >&2; exit 1; }

# some suites run psql; the Node image has none: Postgres's own, with its libraries
mkdir -p "$WORK/pgbin"
cat >"$WORK/pgbin/collect.sh" <<'IN'
set -e
cp "$(readlink -f "$(command -v psql)")" /out/psql.bin
for f in $(ldd /out/psql.bin | grep -oE '/[^ ]+' | sort -u); do cp -L "$f" /out/; done
IN
docker run --rm --network none --user "$(id -u):$(id -g)" -v "$WORK/pgbin:/out" --entrypoint sh "$ADT_PG_IMAGE" /out/collect.sh
loader=$(cd "$WORK/pgbin" && ls ld-*)
printf '#!/bin/sh\nexec /pgbin/%s --library-path /pgbin /pgbin/psql.bin "$@"\n' "$loader" >"$WORK/pgbin/psql"
chmod 755 "$WORK/pgbin/psql"

log "tests"
rc=0
timeout "$ADT_TIMEOUT" docker run --rm --name "$ID-test" --network "$ID" "${BOX[@]}" -v "$WORK/pgbin:/pgbin:ro" \
  -e PG_TEST_URL=postgres://postgres:test@pg:5432/postgres "$ADT_NODE_IMAGE" \
  sh -c 'PATH="$PATH:/pgbin" exec npm test' >"$WORK/test.log" 2>&1 || rc=$?
# the summary of node's test runner, in either of its formats
summary=$(grep -E '^(#|ℹ) (tests|pass|fail|skipped) [0-9]+$' "$WORK/test.log" || true)
printf '%s\n' "$summary"
if (( rc )); then grep -m10 -A8 -E '^ *(not ok|✖) ' "$WORK/test.log" || tail -n 30 "$WORK/test.log"; echo "tests failed (exit ${rc})" >&2; exit 1; fi
grep -qE ' pass [1-9][0-9]{2,}$' <<<"$summary" || { echo "no test results: nothing is proved" >&2; exit 1; }
log "green"
