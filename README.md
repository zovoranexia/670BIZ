# 670Biz

All-in-one Business Management Suite and commercial licensing platform
(accounting, sales/POS, inventory, CRM, projects, support, HRM/payroll), sold as a
**self-hosted perpetual license** or **setup fee + managed hosting**.

Status: **Phases 1-5 complete** (design system, RBAC, database + seed, infrastructure,
marketing site, checkout and Client Hub UI, NestJS API with ledger, invoicing, payments,
CRM, licensing and BullMQ workers, and the backoffice: executive dashboard, accounting,
sales and POS, inventory and purchasing, CRM and marketing, projects, support and
knowledge base, HR and payroll, settings, logs, platform admin and the `/portal/[org]`
client portal; API documentation, the Ubuntu deployment guide and the verification checklist).

| Read this | For |
|---|---|
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Blank Ubuntu VPS to HTTPS production: Docker, Nginx, Let's Encrypt, backups, updates, rollback |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | End-to-end go-live checklist (automated gates, smoke test, functional, payments, security, drills) |
| [docs/API.md](docs/API.md) | API guide: authentication, API keys, errors, rate limits, webhooks. Generated: [API_REFERENCE.md](docs/API_REFERENCE.md), [openapi.json](docs/openapi.json), [ERROR_CODES.md](docs/ERROR_CODES.md) |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md), [docs/RBAC.md](docs/RBAC.md) | How it is built, the design tokens, the permission matrix |

`pnpm verify` runs typecheck, translation parity, the full API test suite and the web build. `pnpm docs:api`
regenerates the API reference from the code.

## Open the backoffice (Phase 4)

Sign in at `/login` with a team account; staff land on `/app`, customers on `/client-hub`
(or their organization's `/portal/<slug>`). Seeded demo logins (password `ChangeMe!670Biz`, change it):
`owner@demo.670biz.test`, `accountant@`, `sales@`, `hr@`, `support@`, `staff@demo.670biz.test`,
`superadmin@670biz.test` (platform administration), `portalclient@demo.670biz.test` (customer portal).
Press **Ctrl+K** anywhere for the command palette. Backoffice strings live in
`apps/web/messages/bo/<module>/<locale>.json`; `pnpm --filter @670biz/web i18n:check` verifies parity.

## Run the API and worker (Phase 3)

Requires the database setup below plus Redis (`pnpm docker:dev` starts both).

```powershell
Copy-Item .env.example .env        # set DATABASE_URL, REDIS_URL, JWT_ACCESS_SECRET (32+ chars),
                                   # ENCRYPTION_KEY (openssl rand -base64 32), LICENSE_SIGNING_SECRET
pnpm api:build
pnpm api:start                     # http://localhost:4000  (Swagger: /api/docs, JSON: /api/openapi.json)
pnpm api:worker                    # BullMQ workers + schedulers (separate process)
pnpm test:api                      # 420+ end-to-end tests against the real database and Redis
```

The API refuses to boot with missing or short secrets. `EMBED_WORKERS=true` runs the workers inside
the API process for local development. The website proxies `/api/*` to the API
(`API_INTERNAL_URL`, default `http://localhost:4000`).

## Run the website (Phase 2)

Requires Node 22+ and pnpm 10+.

```powershell
pnpm install
pnpm --filter @670biz/web dev          # http://localhost:3000 (set PORT to change it)
```

- Languages: `/` (English), `/pt`, `/tet`, `/id`. Theme and language persist across visits.
- Pages: landing (parallax, modules, pricing, B2B estimator), `/estimator`,
  `/checkout?plan=...`, `/login`, `/register`, `/client-hub/*`, `/pay/[token]`.
- Forms and the Client Hub use **stub data** (`apps/web/src/lib/api.ts`,
  `apps/web/src/lib/mock/hub-data.ts`); each function names the Phase 3 endpoint that replaces it.

## Database (Phase 1)

Requires Docker.

```powershell
Copy-Item .env.example .env        # then edit secrets
pnpm docker:dev                    # Postgres 16 + Redis 7 on localhost
pnpm db:generate
pnpm db:deploy                     # applies migrations incl. ledger integrity guards
pnpm db:seed                       # roles, permissions, sample pricing, platform org, demo data
```

If port 5432 or 6379 is already in use, set `POSTGRES_PORT` / `REDIS_PORT` in `.env`
and use the same port in `DATABASE_URL` / `REDIS_URL`.

Seeded logins (password from `SEED_DEFAULT_PASSWORD`, default `ChangeMe!670Biz`):

| Email | Role | Where |
|---|---|---|
| superadmin@670biz.test | SUPER_ADMIN | platform |
| hubclient@670biz.test / hybridclient@670biz.test | CLIENT | `/client-hub` |
| owner / admin / accountant / sales / hr / support / staff / portalclient `@demo.670biz.test` | one per role | demo org |

## Scripts

| Command | Purpose |
|---|---|
| `pnpm --filter @670biz/web dev` | run the website |
| `pnpm api:build` / `api:start` / `api:worker` | build and run the API / worker |
| `pnpm test:api` | API end-to-end tests |
| `pnpm --filter @670biz/web build` | production build (standalone output) |
| `pnpm db:migrate` | create a new dev migration |
| `pnpm db:deploy` | apply migrations (production) |
| `pnpm db:seed` | seed (idempotent) |
| `pnpm db:reset` | drop, migrate and re-seed (dev only) |
| `pnpm docs:rbac` | regenerate `docs/RBAC.md` from `packages/shared` |
| `pnpm typecheck` | typecheck all packages |
