#!/usr/bin/env sh
# 670Biz API quick start: sign in, mint a least-privilege API key, then bill a customer and record the
# payment using only that key. Needs sh and curl. Run it against a TEST organization: it creates real
# records (one contact, one invoice, one payment).
#
#   BASE_URL=https://670biz.example.com EMAIL=owner@example.com PASSWORD='...' sh docs/examples/api-quickstart.sh
#
# Extra environment: ORG=<organization slug> to sign in to a specific organization.
set -eu
: "${BASE_URL:?set BASE_URL}" "${EMAIL:?set EMAIL}" "${PASSWORD:?set PASSWORD}"
BASE_URL="${BASE_URL%/}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

# Tiny JSON field extractor (first match of "name":"value"); use jq if you have it.
field() { grep -o "\"$1\":\"[^\"]*\"" | head -n 1 | sed 's/^[^:]*:"\(.*\)"$/\1/'; }
call() { # call METHOD PATH [json] [extra curl args]
  m="$1"; p="$2"; d="${3:-}"; shift 3 2>/dev/null || shift $#
  if [ -n "$d" ]; then
    curl -sS -f -X "$m" "$BASE_URL$p" -H 'Content-Type: application/json' --data "$d" "$@"
  else
    curl -sS -f -X "$m" "$BASE_URL$p" "$@"
  fi
}

echo "1. Sign in (a short-lived access token; the refresh token is returned too, rotate it as described in docs/API.md)"
LOGIN_BODY="{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"${ORG:+,\"organization\":\"$ORG\"}}"
TOKEN="$(call POST /api/auth/login "$LOGIN_BODY" | field accessToken)"
[ -n "$TOKEN" ] || { echo "login failed" >&2; exit 1; }
USER_AUTH="Authorization: Bearer $TOKEN"

echo "2. Create an API key that can only do what this integration needs (the secret is shown exactly once)"
KEY_BODY='{"name":"quickstart","scopes":["contact:create","contact:read","invoice:create","invoice:read","invoice:send","payment:create","bank_account:read"],"rateLimitPerMin":120}'
KEY_JSON="$(call POST /api/api-keys "$KEY_BODY" -H "$USER_AUTH")"
API_KEY="$(printf '%s' "$KEY_JSON" | field key)"
KEY_ID="$(printf '%s' "$KEY_JSON" | field id)"
[ -n "$API_KEY" ] || { echo "could not create an API key" >&2; exit 1; }
echo "   key prefix: $(printf '%s' "$API_KEY" | cut -c1-13)... (id $KEY_ID)"
KEY_AUTH="x-api-key: $API_KEY"

echo "3. Create a customer"
RUN="$(date +%s)"
CONTACT_ID="$(call POST /api/crm/contacts "{\"type\":\"COMPANY\",\"name\":\"Quickstart Customer $RUN\",\"email\":\"billing+$RUN@example.com\"}" -H "$KEY_AUTH" | field id)"
echo "   contact $CONTACT_ID"

echo "4. Issue an invoice (amounts are decimal strings, dates are YYYY-MM-DD)"
INVOICE_JSON="$(call POST /api/invoices "{\"contactId\":\"$CONTACT_ID\",\"issue\":true,\"lines\":[{\"description\":\"Consulting\",\"quantity\":\"2\",\"unitPrice\":\"45.50\"}]}" -H "$KEY_AUTH")"
INVOICE_ID="$(printf '%s' "$INVOICE_JSON" | field id)"
echo "   invoice $(printf '%s' "$INVOICE_JSON" | field number): total $(printf '%s' "$INVOICE_JSON" | field total), status $(printf '%s' "$INVOICE_JSON" | field status)"

echo "5. Find a bank account and record the payment (the idempotency key makes a retry safe)"
BANK_ID="$(call GET /api/accounting/bank-accounts '' -H "$KEY_AUTH" | field id)"
call POST "/api/invoices/$INVOICE_ID/payments" "{\"amount\":\"91.00\",\"method\":\"BANK_TRANSFER\",\"bankAccountId\":\"$BANK_ID\",\"reference\":\"quickstart\",\"idempotencyKey\":\"quickstart-$RUN\"}" -H "$KEY_AUTH" > /dev/null
echo "   payment recorded"

echo "6. Read the invoice back"
FINAL="$(call GET "/api/invoices/$INVOICE_ID" '' -H "$KEY_AUTH")"
echo "   status $(printf '%s' "$FINAL" | field status), balance due $(printf '%s' "$FINAL" | field balanceDue)"

echo "7. Revoke the key (done with the user's token; a key cannot manage keys)"
call DELETE "/api/api-keys/$KEY_ID" '' -H "$USER_AUTH" > /dev/null
echo "   revoked. Using it again now returns 401 INVALID_API_KEY:"
curl -s -o /dev/null -w "   HTTP %{http_code}\n" "$BASE_URL/api/crm/contacts" -H "$KEY_AUTH"
