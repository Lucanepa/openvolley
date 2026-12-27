#!/usr/bin/env bash
# autofix-proof.sh <checkout-of-the-pull-request> <base-ref> <tests-json>
#
# Proof that an automatic fix is one: its tests must FAIL on the code before
# the fix and pass with it. A test that passes either way proves nothing, and
# the fix waits for a person. Runs the pull request's code, so only in a job
# without any secret or write permission (autofix-merge.yml, job proof).
# <tests-json>: the test files as autofix-gate.mjs listed them.
set -euo pipefail
cd "${1:?}"
base=$(git merge-base "${2:?}" HEAD)
head=$(git rev-parse HEAD)
APP=escoresheet/frontend
mapfile -t tests < <(jq -r '.[]' <<<"${3:?}")
(( ${#tests[@]} )) || { echo "no test files" >&2; exit 1; }
rel=()
for t in "${tests[@]}"; do
  [[ "$t" =~ ^$APP/src/[A-Za-z0-9_./-]+\.test\.jsx?$ && -f "$t" ]] || { echo "odd test file: $t" >&2; exit 1; }
  rel+=("${t#"$APP"/}")
done
vitest() { (cd "$APP" && npx --no-install vitest run "${rel[@]}"); }

echo "== with the fix: must pass"
vitest

# the code of the base, the tests of the pull request
while IFS=$'\t' read -r status file; do
  [[ " ${tests[*]} " != *" $file "* ]] || continue
  if [[ "$status" == A ]]; then rm -f -- "$file"; else git checkout -q "$base" -- "$file"; fi
done < <(git diff --name-status --no-renames "$base" "$head")

echo "== without the fix: must fail"
if vitest; then
  echo "::error::the tests pass without the fix too: they do not prove it" >&2
  exit 1
fi
git checkout -q "$head" -- .
echo "proved: the tests fail without the fix and pass with it"
