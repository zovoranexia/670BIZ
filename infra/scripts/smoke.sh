#!/usr/bin/env sh
# Post-deploy smoke test: does the running stack behave as the verification checklist expects?
# Needs only sh and curl. Exits non-zero if any check fails.
#
#   BASE_URL=https://670biz.example.com sh infra/scripts/smoke.sh
#
# Optional, to also test signed-in behaviour (use a throwaway or admin account of your own):
#   SMOKE_EMAIL=you@example.com SMOKE_PASSWORD='...'
#
# Environment:
#   BASE_URL        public address of the site (required)
#   API_BASE        address of the API if it is not served under BASE_URL/api (default: BASE_URL)
#   EXPECT_DOCS     "off" (default for https) or "on": whether /api/docs must be hidden / served
#   SMOKE_RATE_LIMIT  1 (default) fires a burst of bad logins at the end to prove rate limiting; 0 skips it
#   SMOKE_REDIS     1 (default): /api/health/ready must report redis; set 0 when queues are disabled
set -u

BASE_URL="${BASE_URL:?set BASE_URL, e.g. https://670biz.example.com}"
BASE_URL="${BASE_URL%/}"
API_BASE="${API_BASE:-$BASE_URL}"
API_BASE="${API_BASE%/}"
case "$BASE_URL" in https://*) HTTPS=1 ;; *) HTTPS=0 ;; esac
EXPECT_DOCS="${EXPECT_DOCS:-$([ "$HTTPS" = 1 ] && echo off || echo on)}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
ok()   { PASS=$((PASS + 1)); printf '  PASS  %s\n' "$1"; }
bad()  { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; [ -n "${2:-}" ] && printf '        %s\n' "$2"; }
check() { # check "description" condition-exit-status [detail]
  if [ "$2" -eq 0 ]; then ok "$1"; else bad "$1" "${3:-}"; fi
}

# req METHOD URL [json-body] [extra curl args...]  -> sets CODE, writes $TMP/body and $TMP/headers
req() {
  method="$1"; url="$2"; data="${3:-}"; shift 3 2>/dev/null || shift $#
  if [ -n "$data" ]; then
    CODE="$(curl -sS -m 20 -o "$TMP/body" -D "$TMP/headers" -w '%{http_code}' -X "$method" -H 'Content-Type: application/json' --data "$data" "$@" "$url" 2>"$TMP/err" || true)"
  else
    CODE="$(curl -sS -m 20 -o "$TMP/body" -D "$TMP/headers" -w '%{http_code}' -X "$method" "$@" "$url" 2>"$TMP/err" || true)"
  fi
  [ -n "$CODE" ] || CODE=000
}
body_has() { grep -q "$1" "$TMP/body"; }
header_has() { grep -qi "$1" "$TMP/headers"; }

echo "670Biz smoke test: $BASE_URL (API: $API_BASE)"
echo
echo "Availability"
req GET "$API_BASE/api/health"
check "API liveness /api/health returns 200" "$([ "$CODE" = 200 ] && echo 0 || echo 1)" "got $CODE: $(cat "$TMP/err" 2>/dev/null)"

req GET "$API_BASE/api/health/ready"
check "API readiness /api/health/ready returns 200" "$([ "$CODE" = 200 ] && echo 0 || echo 1)" "got $CODE: $(head -c 300 "$TMP/body")"
body_has '"database"' ; check "readiness reports the database" $?
if [ "${SMOKE_REDIS:-1}" = 1 ]; then body_has '"redis"'; check "readiness reports redis (queues)" $?; fi

for loc in "" /pt /tet /id; do
  req GET "$BASE_URL$loc/login"
  check "login page ${loc:-/en} renders (200)" "$([ "$CODE" = 200 ] && echo 0 || echo 1)" "got $CODE"
done
req GET "$BASE_URL/pt/login"
grep -qi 'lang="pt"' "$TMP/body"; check "Portuguese page is served in Portuguese (html lang=pt)" $?
req GET "$BASE_URL/"
check "home page renders (200)" "$([ "$CODE" = 200 ] && echo 0 || echo 1)" "got $CODE"
req GET "$BASE_URL/definitely-not-a-page-$$"
check "unknown URL returns 404, not 200/500" "$([ "$CODE" = 404 ] && echo 0 || echo 1)" "got $CODE"

req GET "$API_BASE/api/public/plans"
check "public pricing endpoint returns 200" "$([ "$CODE" = 200 ] && echo 0 || echo 1)" "got $CODE"

echo
echo "Transport and headers"
if [ "$HTTPS" = 1 ]; then
  HTTP_URL="http://${BASE_URL#https://}"
  req GET "$HTTP_URL/" ""
  check "http:// redirects to https:// (301)" "$([ "$CODE" = 301 ] && header_has "^location: https://" && echo 0 || echo 1)" "got $CODE"
  req GET "$BASE_URL/en/login"
  header_has "^strict-transport-security:"; check "HSTS header present" $?
fi
req GET "$BASE_URL/en/login"
header_has "^x-content-type-options: nosniff"; check "X-Content-Type-Options: nosniff" $?
if header_has "^x-powered-by:"; then bad "X-Powered-By is not exposed"; else ok "X-Powered-By is not exposed"; fi
if header_has "^server: nginx/[0-9]"; then bad "nginx version is not exposed (server_tokens off)"; else ok "nginx version is not exposed"; fi

req GET "$API_BASE/api/docs"
if [ "$EXPECT_DOCS" = off ]; then
  check "Swagger UI is hidden in production (/api/docs -> 404)" "$([ "$CODE" = 404 ] && echo 0 || echo 1)" "got $CODE"
  req GET "$API_BASE/api/openapi.json"
  check "OpenAPI JSON is hidden in production" "$([ "$CODE" = 404 ] && echo 0 || echo 1)" "got $CODE"
else
  check "Swagger UI is served (EXPECT_DOCS=on)" "$([ "$CODE" = 200 ] || [ "$CODE" = 301 ] || [ "$CODE" = 302 ] && echo 0 || echo 1)" "got $CODE"
fi

echo
echo "Access control"
req GET "$API_BASE/api/dashboard"
check "protected route without a token -> 401" "$([ "$CODE" = 401 ] && echo 0 || echo 1)" "got $CODE"
req GET "$API_BASE/api/dashboard" "" -H "Authorization: Bearer not-a-real-token"
check "forged bearer token -> 401" "$([ "$CODE" = 401 ] && echo 0 || echo 1)" "got $CODE"
req GET "$API_BASE/api/accounting/accounts" "" -H "x-api-key: 670b_invalid_key_value"
check "invalid API key -> 401" "$([ "$CODE" = 401 ] && echo 0 || echo 1)" "got $CODE"
req POST "$API_BASE/api/auth/login" '{"email":"smoke-nobody@example.invalid","password":"wrong-password-123"}'
check "wrong credentials -> 401" "$([ "$CODE" = 401 ] && echo 0 || echo 1)" "got $CODE"
body_has 'INVALID_CREDENTIALS'; check "login failure is generic (INVALID_CREDENTIALS, no account enumeration)" $?
req POST "$API_BASE/api/auth/login" '{"email":"not-an-email"}'
check "malformed login body is rejected with 400, not 500" "$([ "$CODE" = 400 ] && echo 0 || echo 1)" "got $CODE"

if [ -n "${SMOKE_EMAIL:-}" ] && [ -n "${SMOKE_PASSWORD:-}" ]; then
  echo
  echo "Signed-in checks ($SMOKE_EMAIL)"
  req POST "$API_BASE/api/auth/login" "{\"email\":\"$SMOKE_EMAIL\",\"password\":\"$SMOKE_PASSWORD\"}"
  check "login succeeds" "$([ "$CODE" = 200 ] && echo 0 || echo 1)" "got $CODE: $(head -c 200 "$TMP/body")"
  TOKEN="$(sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p' "$TMP/body" | head -n 1)"
  if [ -n "$TOKEN" ]; then
    header_has "^set-cookie: .*HttpOnly"; check "refresh cookie is HttpOnly" $?
    if [ "$HTTPS" = 1 ]; then header_has "^set-cookie: .*Secure"; check "refresh cookie is Secure" $?; fi
    AUTH="Authorization: Bearer $TOKEN"
    req GET "$API_BASE/api/auth/me" "" -H "$AUTH"
    check "/api/auth/me returns the profile" "$([ "$CODE" = 200 ] && echo 0 || echo 1)" "got $CODE"
    req GET "$API_BASE/api/dashboard" "" -H "$AUTH"
    if [ "$CODE" = 200 ]; then ok "dashboard loads"; body_has '"asOf"' ; check "dashboard returns ledger figures" $?
    elif [ "$CODE" = 403 ]; then ok "dashboard correctly forbidden for this role (403)"
    else bad "dashboard loads" "got $CODE"; fi
    req GET "$API_BASE/api/accounting/reports/trial-balance" "" -H "$AUTH"
    if [ "$CODE" = 200 ]; then body_has '"balanced":true'; check "trial balance is balanced (debits = credits)" $?
    elif [ "$CODE" = 403 ]; then ok "trial balance correctly forbidden for this role (403)"
    else bad "trial balance" "got $CODE"; fi
    req GET "$API_BASE/api/search?q=ab" "" -H "$AUTH"
    check "search responds" "$([ "$CODE" = 200 ] || [ "$CODE" = 403 ] && echo 0 || echo 1)" "got $CODE"
    req POST "$API_BASE/api/auth/logout" '{}' -H "$AUTH"
    check "logout succeeds" "$([ "$CODE" = 204 ] || [ "$CODE" = 200 ] && echo 0 || echo 1)" "got $CODE"
  fi
fi

if [ "${SMOKE_RATE_LIMIT:-1}" = 1 ]; then
  echo
  echo "Rate limiting"
  GOT429=0
  i=0
  while [ "$i" -lt 30 ]; do
    i=$((i + 1))
    req POST "$API_BASE/api/auth/login" '{"email":"smoke-ratelimit@example.invalid","password":"wrong-password-123"}'
    [ "$CODE" = 429 ] && { GOT429=1; break; }
  done
  check "a burst of bad logins is throttled (429 within 30 attempts)" "$([ "$GOT429" = 1 ] && echo 0 || echo 1)" "last status $CODE"
  echo "        (the throttle clears after about a minute)"
fi

echo
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
