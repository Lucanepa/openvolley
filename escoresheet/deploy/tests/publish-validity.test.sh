#!/usr/bin/env bash
# Offline test of publish-pkgs.sh --check-validity (the key-less weekly watch on
# the published APT Release file): fake Release files read through file:// URLs
# (no network, no key, empty package home). Valid for 181 and 31 days: exit 0;
# 29 days, expired, unreadable, no Valid-Until: non-zero with a clear line, a Kuma
# "down" push and an ntfy post; two files: the shorter one counts. Also the 180 days
# a publish signs (APT_VALID_DAYS).
#
#   escoresheet/deploy/tests/publish-validity.test.sh
set -euo pipefail
KIT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
T=$(mktemp -d "${TMPDIR:-/tmp}/ov-validity-test.XXXXXX")
trap 'rm -rf -- "$T"' EXIT
PASS=0
ok() { PASS=$((PASS + 1)); echo "ok   $*"; }
bad() { echo "FAIL $*" >&2; [[ -f "$T/log" ]] && sed 's/^/     /' "$T/log" >&2; exit 1; }

mkdir -p "$T/bin" "$T/home"
REAL_CURL=$(command -v curl)
# notes every call, then does the real thing (file:// reads) or pretends (pushes)
cat >"$T/bin/curl" <<EOF2
#!/bin/sh
echo "curl \$*" >>"$T/calls"
case "\$*" in *file://*) exec "$REAL_CURL" "\$@" ;; esac
exit 0
EOF2
chmod +x "$T/bin/curl"
export PATH="$T/bin:$PATH" OV_PKGS_HOME="$T/home" OV_PKGS_KUMA_PUSH_URL=https://kuma.example.invalid/push \
  OV_PKGS_NTFY_URL=https://ntfy.example.invalid/topic
unset OV_PKGS_VALIDITY_MIN_DAYS

# release FILE SECONDS_FROM_NOW: a Release file valid until then
release() { printf 'Origin: OpenVolley\nValid-Until: %s\n' "$(date -u -d "@$(( $(date +%s) + $2 ))" '+%a, %d %b %Y %H:%M:%S UTC')" >"$1"; }
chk() { : >"$T/calls"; "$KIT/publish-pkgs.sh" --check-validity >"$T/log" 2>&1; }
D=86400 H=3600

for days in 181 31; do
  release "$T/r" $(( days * D + H )); OV_PKGS_RELEASE_URLS="file://$T/r" chk || bad "$days days left must pass"
  grep -q "valid for $days more days" "$T/log" || bad "$days days: summary"
  grep -q 'status=up' "$T/calls" || bad "$days days: no Kuma up"
  ! grep -q ntfy "$T/calls" || bad "$days days: ntfy posted"
  ok "$days days left: passes, Kuma up, no alert"
done
for case in "29 $(( 29 * D + H )) only 29 days" "0 -$H EXPIRED"; do
  set -- $case; label=$1; secs=$2; want=${*:3}
  release "$T/r" "$secs"
  if OV_PKGS_RELEASE_URLS="file://$T/r" chk; then bad "$label days left must fail"; fi
  grep -q "$want" "$T/log" || bad "$label days: message lacks '$want'"
  grep -q 'status=down' "$T/calls" || bad "$label days: no Kuma down"
  grep -q 'ntfy.example.invalid' "$T/calls" || bad "$label days: no ntfy post"
  ok "$label days left: fails with a clear line, Kuma down, ntfy"
done
if OV_PKGS_RELEASE_URLS="file://$T/missing" chk; then bad "unreadable must fail"; fi
grep -q 'cannot read' "$T/log" || bad "unreadable: message"
printf 'Origin: OpenVolley\n' >"$T/r"
if OV_PKGS_RELEASE_URLS="file://$T/r" chk; then bad "no Valid-Until must fail"; fi
grep -q 'no Valid-Until' "$T/log" || bad "no Valid-Until: message"
ok "unreadable file and missing Valid-Until fail"
release "$T/long" $(( 100 * D )); release "$T/short" $(( 20 * D + H ))
if OV_PKGS_RELEASE_URLS="file://$T/long file://$T/short" chk; then bad "the shorter of two must count"; fi
grep -q "$T/short" "$T/log" || bad "two files: the short one not named"
ok "two Release files: the shorter one counts"
OV_PKGS_VALIDITY_MIN_DAYS=10 OV_PKGS_RELEASE_URLS="file://$T/short" chk || bad "a lower minimum must pass 20 days"
ok "OV_PKGS_VALIDITY_MIN_DAYS lowers the threshold"
if "$KIT/publish-pkgs.sh" --check-validity --resign >"$T/log" 2>&1; then bad "--check-validity with --resign must fail"; fi
ok "--check-validity takes no other option"
grep -q '^APT_VALID_DAYS=180 ' "$KIT/publish-pkgs.sh" || bad "APT_VALID_DAYS is not 180"
ok "a publish signs for 180 days (the full publish check is in publish-svrz-rc.test.sh)"
echo "all $PASS checks passed"
