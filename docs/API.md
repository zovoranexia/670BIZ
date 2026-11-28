# 670Biz API guide

REST API v2 for the 670Biz business suite and licensing platform. JSON over HTTPS, every path starts with `/api`.

| Document | What it is |
|---|---|
| **This guide** | Authentication, tenancy, conventions, errors, rate limits, webhooks |
| [API_REFERENCE.md](API_REFERENCE.md) | Every route with the permission it needs, its query and body fields (generated) |
| [openapi.json](openapi.json) | The OpenAPI 3 document (generated); import it into Postman, Insomnia or a client generator |
| [ERROR_CODES.md](ERROR_CODES.md) | Every business error code with its HTTP status (generated) |
| [RBAC.md](RBAC.md) | The roles and the permission matrix |
| [examples/api-quickstart.sh](examples/api-quickstart.sh) | A runnable end-to-end example (sign in, create a key, bill a customer, record the payment) |

The three generated files are produced by `pnpm docs:api` from the running code, so they cannot drift from it. Swagger UI (`/api/docs`) is only served when `API_DOCS_ENABLED=true`; it is off in production by default because the spec lists every internal route.

## Quick start

```sh
BASE_URL=https://670biz.example.com EMAIL=you@example.com PASSWORD='...' sh docs/examples/api-quickstart.sh
```

By hand: sign in, create a key, call the API with it.

```sh
# 1. Sign in as a person
curl -s -X POST $BASE/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"..."}'
# -> { "accessToken": "...", "refreshToken": "...", "organizationId": "...", "user": { ... } }

# 2. Mint an API key limited to what the integration needs (Settings > API keys, or the API)
curl -s -X POST $BASE/api/api-keys -H "Authorization: Bearer $ACCESS" -H 'Content-Type: application/json' \
  -d '{"name":"accounting sync","scopes":["invoice:read","contact:read"],"rateLimitPerMin":120}'
# -> { "id": "...", "key": "670b_ab12cd34_...", ... }   the key is shown ONCE

# 3. Call the API with the key
curl -s "$BASE/api/invoices?status=OVERDUE&pageSize=50" -H "x-api-key: 670b_ab12cd34_..."
```

## Authentication

Send either `Authorization: Bearer <access token>` (a signed-in person) or `x-api-key: <key>` (an integration). A request with neither gets `401 UNAUTHORIZED`.

### People (access + refresh tokens)

- `POST /api/auth/login` with `email`, `password` and optionally `organization` (an organization slug). The response contains `accessToken`, `refreshToken`, `organizationId` and the `user` profile (including `permissions` and the enabled `modules` of the active organization).
- The **access token** is a JWT valid for 15 minutes (`JWT_ACCESS_TTL`). Keep it in memory.
- The **refresh token** is opaque, single use and valid for 30 days (`JWT_REFRESH_TTL_DAYS`). It is returned in the body (for API and mobile clients) **and** set as an httpOnly, SameSite=Lax cookie `refresh_token` scoped to `/api/auth` (for browsers).
- `POST /api/auth/refresh` (body `{"refreshToken": "..."}` or the cookie) returns a new pair and **rotates** the refresh token. Presenting an already used refresh token revokes the whole token family (theft detection): store the newest token atomically and never retry a refresh with an old one.
- `POST /api/auth/logout` revokes the refresh token. `POST /api/auth/logout-all` revokes every session of the user.
- `POST /api/auth/switch-organization` (`{"organizationId": "..."}`) issues tokens for another organization the person belongs to.
- Five failed logins lock the account for 15 minutes. Wrong password, unknown email and locked account answer with the same shape, so accounts cannot be enumerated.

### API keys (integrations)

- Create them in **Settings > API keys** or with `POST /api/api-keys` (permission `api_key:create`). A key is `670b_<8 hex>_<43 characters>`; only its SHA-256 is stored and the plaintext is returned **once**.
- **Scopes are permissions** (`resource:action`, see [RBAC.md](RBAC.md)). A key can only be given scopes its creator holds, and it acts as exactly those scopes: a key with `invoice:read` can read invoices and nothing else. Give each integration its own key with the narrowest scopes.
- Optional `expiresAt` and `rateLimitPerMin` (1 to 100000). Revoke with `DELETE /api/api-keys/{id}`; revocation is immediate. Revoked, expired and unknown keys all answer `401 INVALID_API_KEY`.
- A key belongs to one organization; it cannot switch organizations.
- Endpoints that need a person refuse keys: `/api/auth/me`, changing a password, revealing a vault secret, and creating or revoking API keys (a key cannot mint more keys).

### Customers

Customers of an organization use the Client Hub (`/client-hub`) or the white-label portal (`/portal/<slug>`). Their sessions are the same tokens as above with the `CLIENT` role, scoped to their own contacts (drafts and internal notes are never returned). Portal sign-in is `POST /api/public/portal/{slug}/login`.

## Tenancy and permissions

- Every request runs inside one organization: the one in the access token, or the one the API key belongs to. There is no `organizationId` parameter to forge; data of other organizations simply does not exist for you (a foreign id answers 404).
- Every route needs a permission such as `invoice:read` (the route reference lists them). Missing permission: `403 MISSING_PERMISSION` naming it. A permission whose module the organization has switched off: `403 MODULE_DISABLED`.
- Routes are deny-by-default: a route without a declared permission is rejected, and a test fails the build if one is added.

## Conventions

**Content.** Requests with a body are `Content-Type: application/json`. Unknown fields are ignored (stripped), not rejected, so a misspelled optional field silently does nothing: check the fields in the reference. Invalid or missing required fields are `400 VALIDATION_ERROR`. Ids are opaque strings (cuid): do not parse them.

**Money** is always a **decimal string** with up to 4 decimals: `"45.5000"`, never a JSON number. Send strings too (`"91.00"`): some amount fields also accept JSON numbers, but a number loses precision above 15 digits. Do the arithmetic with a decimal library. Amounts are in the organization's base currency (`FX_NOT_ENABLED` otherwise).

**Dates.** Business dates (invoice date, due date, journal date) are `YYYY-MM-DD` in the organization's timezone (default `Asia/Dili`, UTC+9). Instants (`createdAt`, `paidAt`) are ISO 8601 in UTC (`2026-11-28T06:58:57.436Z`).

**Pagination.** List endpoints take `page` (from 1), `pageSize` (default 25, max 100) and `q` (text search), plus resource filters listed in the reference, and return:

```json
{ "items": [ ... ], "meta": { "page": 1, "pageSize": 25, "total": 137, "totalPages": 6 } }
```

**Idempotency.** Anything that moves money or stock can be retried safely when you send a client-generated key (8 to 80 URL-safe characters, one per business action):

- `idempotencyKey` in the body of invoice payments, income/expense transactions, transfers, fixed-asset registration and POS sales and returns;
- the `Idempotency-Key` header on the public checkout `POST /api/public/orders`.

Repeating a request with the same key returns the original result (the response says `created: false` where relevant); reusing a key with different data is `409 IDEMPOTENCY_KEY_REUSED`. Generate the key before the first attempt, reuse it on every retry, and use a fresh one for the next action.

**Concurrency.** Some updates (for example tickets) are optimistically locked and answer `409` with a code such as `TICKET_CHANGED`: re-read and retry.

**Files.** PDFs (`GET /api/invoices/{id}/pdf`) and CSV exports (`?format=csv` on reports, `.../export` endpoints) need the same `Authorization`/`x-api-key` header as any call. CSV cells that start with `=`, `+`, `-` or `@` are prefixed so spreadsheets do not execute them.

## Errors

Every error has one envelope. Branch on `code`, not on `message` (English, may change):

```json
{ "statusCode": 422, "code": "INSUFFICIENT_STOCK", "message": "Insufficient stock: 1.0000 on hand, 2.0000 requested", "details": null }
```

| Status | Meaning |
|---|---|
| 400 | Invalid input. `VALIDATION_ERROR` lists the fields in `details`; other codes are specific rule violations |
| 401 | No or invalid credentials (`UNAUTHORIZED`, `INVALID_TOKEN`, `INVALID_API_KEY`, `INVALID_CREDENTIALS`, `ACCOUNT_LOCKED`) |
| 403 | Authenticated but not allowed (`MISSING_PERMISSION`, `MODULE_DISABLED`, `CLIENT_ONLY`, ...) |
| 404 | Not found, or not visible to you |
| 409 | Conflicts with the current state (duplicate, already done, locked, idempotency key reused) |
| 422 | A business rule refused it (closed fiscal period, insufficient stock, overpayment, ...) |
| 429 | Rate limit (see below) |
| 5xx | Our fault; retry with backoff. Idempotent writes are safe to retry |

The full code list with HTTP status is in [ERROR_CODES.md](ERROR_CODES.md).

## Rate limits

Limits stack; the strictest applies.

| Layer | Limit | Applies to |
|---|---|---|
| nginx `api` zone | 20 requests/s per IP (burst 40) | everything under `/api/` |
| nginx `auth` zone | 5 requests/s per IP (burst 10) | `/api/auth/*` and portal sign-in |
| nginx `pay` zone | 10 requests/s per IP (burst 20) | public pay links |
| API, per IP | 120 requests per 60 s (`THROTTLE_LIMIT`) | all routes unless a route sets its own |
| API, per route | for example login 10 per 60 s, password reset 5 per 60 s, refresh 30 per 60 s | public and credential routes |
| API, per key | the key's `rateLimitPerMin` (a one-minute window shared by all API replicas) | requests that authenticate with that key |

A limited request answers `429`. Per-key limits also send `Retry-After` (seconds until the window resets) and `X-RateLimit-Limit` / `X-RateLimit-Remaining` on every request of a limited key. Back off for `Retry-After` and add jitter; do not retry in a tight loop. Payment-provider webhooks (`/api/webhooks/gateways/...`) are exempt so provider retries are never throttled.

## Outgoing webhooks

Tell your systems when something happens. Add an endpoint in **Settings > Webhooks** (or `POST /api/webhooks`, permission `webhook:manage`): an HTTPS URL, the events you want (or `*`), and you receive a signing secret **once**.

**Events:** `invoice.issued`, `invoice.paid`, `invoice.voided`, `payment.recorded`, `quote.accepted`, `contact.created`, `lead.converted`, `ticket.created`, `ticket.resolved`, `license.issued`, `license.revoked`, `hosting.status_changed`, and `*` for all.

**Delivery.** A `POST` with a JSON body:

```json
{
  "id": "invoice.paid:cmx08ok17006ouj1gpe5mu50i",
  "type": "invoice.paid",
  "createdAt": "2026-11-28T06:58:57.436Z",
  "organizationId": "cmx027icz00gaujbsyoiogp2a",
  "data": { "...": "event specific" }
}
```

Headers: `X-670Biz-Event` (type), `X-670Biz-Event-Id` (the `id`, **stable across retries**), `X-670Biz-Delivery` (delivery row id), `X-670Biz-Signature`, `User-Agent: 670Biz-Webhooks/1.0`.

**Verify the signature** over the **raw request body** (not re-serialised JSON): `X-670Biz-Signature: t=<unix seconds>,v1=<hex>` where `v1 = HMAC-SHA256(secret, "<t>.<raw body>")`. Reject signatures older than about five minutes (replay protection) and compare in constant time.

```js
// Node.js
import { createHmac, timingSafeEqual } from 'node:crypto';
export function verify(rawBody, header, secret, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
```

```python
# Python
import hashlib, hmac, time
def verify(raw_body: bytes, header: str, secret: str, tolerance: int = 300) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(","))
    if abs(time.time() - int(parts["t"])) > tolerance:
        return False
    expected = hmac.new(secret.encode(), parts["t"].encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts.get("v1", ""))
```

```php
<?php // PHP
function verify(string $rawBody, string $header, string $secret, int $tolerance = 300): bool {
    parse_str(str_replace(',', '&', $header), $p);
    if (abs(time() - (int)($p['t'] ?? 0)) > $tolerance) return false;
    $expected = hash_hmac('sha256', ($p['t'] ?? '') . '.' . $rawBody, $secret);
    return hash_equals($expected, $p['v1'] ?? '');
}
```

**Your endpoint should:** answer `2xx` within 10 seconds (anything else, a timeout or a redirect counts as a failure; redirects are never followed); de-duplicate on `X-670Biz-Event-Id` because delivery is at-least-once; do the real work asynchronously.

**Retries.** A failed delivery is retried with exponential backoff (10 s, 20 s, 40 s, ... up to 8 attempts, about 21 minutes in total). After that it is `EXHAUSTED` and can be re-queued manually (**Settings > Webhooks > deliveries**, or `POST /api/webhooks/deliveries/{id}/retry`). An endpoint with 10 consecutive exhausted deliveries is disabled automatically; re-enable it after fixing the receiver. **Send test** delivers a sample event to one endpoint.

**Safety.** In production endpoints must be HTTPS and must not resolve to private or internal addresses; this is checked when you save the endpoint **and again at every delivery** (DNS can change). Your secret is stored encrypted and never returned again.

## Payment gateway webhooks (incoming)

Stripe and PayPal call `POST /api/webhooks/gateways/{provider}/{configId}` (`provider` is `stripe` or `paypal`; the exact URL is shown on **Settings > Payment gateways**). The request signature is verified over the raw bytes with the secret you configured, each provider event id is processed once, and settlement is idempotent. Configure the same URL in the provider's dashboard. In test mode use the provider's test keys; see [VERIFICATION.md](VERIFICATION.md) for the go-live check, because the live provider calls could not be exercised during development.

## Public endpoints (no authentication)

All are rate limited and return nothing sensitive.

| Path | Purpose |
|---|---|
| `GET /api/public/plans` | Pricing plans and add-ons for the marketing site |
| `POST /api/public/orders` | Checkout (send an `Idempotency-Key`) |
| `GET /api/public/pay/{token}` and friends | The invoice pay page |
| `GET /api/public/quotes/{token}` and accept/decline | Quote acceptance by link |
| `GET /api/public/portal/{slug}` | Portal branding (name, logo, colours); 404 when the portal is off |
| `POST /api/public/portal/{slug}/login` | Customer portal sign-in |
| `GET /api/public/kb/{orgSlug}` | Published, public knowledge-base articles |
| `GET/POST /api/public/marketing/unsubscribe?token=` | One-click unsubscribe from a campaign |
| `GET /api/health`, `GET /api/health/ready` | Liveness and readiness (database, Redis) |

## Versioning and change policy

This is API v2. Within v2 changes are additive: new routes, new optional fields, new response fields, new error codes. Clients must ignore response fields they do not know and must not depend on the order of fields or items without an explicit sort. Removing or renaming a field, changing a type or tightening validation would be a v3.

## Recipes

Creating a customer, issuing an invoice and recording its payment with an API key is in [examples/api-quickstart.sh](examples/api-quickstart.sh) and is run as part of the release verification. Other common tasks:

```sh
# Unpaid invoices of one customer
curl -s "$BASE/api/invoices?contactId=$CONTACT&status=SENT&pageSize=100" -H "x-api-key: $KEY"

# Trial balance as of today (debits must equal credits; "balanced": true)
curl -s "$BASE/api/accounting/reports/trial-balance" -H "x-api-key: $KEY"

# Profit and loss for a period, as CSV
curl -s "$BASE/api/accounting/reports/profit-and-loss?from=2026-01-01&to=2026-12-31&format=csv" -H "x-api-key: $KEY" -o pnl.csv

# Download an invoice PDF
curl -s "$BASE/api/invoices/$INVOICE/pdf" -H "x-api-key: $KEY" -o invoice.pdf
```

## For maintainers

- After changing any route, permission or error code: `pnpm docs:api` (needs the database reachable) and commit the three regenerated files.
- Add `@ApiOperation({ summary })` to a handler to give it a description in `openapi.json` and `API_REFERENCE.md`; most routes are self-describing by their path, permission and fields.
- A new public route must be `@Public()` **and** throttled, or the route-security test fails.
