# 670Biz Architecture (Phase 1)

## 1. Monorepo layout

`[P1]` = delivered in Phase 1 · `[P2..P5]` = planned phase.

```
670biz/
├─ package.json                  [P1] root scripts (turbo, db:*, docker:*)
├─ pnpm-workspace.yaml           [P1] workspaces + allowBuilds (pnpm 12)
├─ turbo.json                    [P1] build/dev/lint/typecheck/test pipeline
├─ tsconfig.base.json            [P1]
├─ .env.example                  [P1] every variable documented
├─ docker-compose.yml            [P1] nginx · web · api · worker · migrate · postgres 16 · redis 7
├─ docker-compose.dev.yml        [P1] publishes Postgres/Redis on localhost for local dev
│
├─ apps/
│  ├─ web/                       Next.js App Router
│  │  ├─ public/brand/           [P1] official logo SVGs
│  │  ├─ tailwind.config.ts      [P1] brand tokens
│  │  ├─ src/styles/globals.css  [P1] CSS variables, light + dark
│  │  ├─ messages/{en,pt,tet,id}.json                       [P2]
│  │  └─ src/
│  │     ├─ app/[locale]/
│  │     │  ├─ (marketing)/      landing, pricing, estimator, checkout [P2]
│  │     │  ├─ (auth)/           login, register, reset [P2]
│  │     │  ├─ client-hub/       licenses, domains, downloads, hosting, invoices, tickets [P2]
│  │     │  ├─ portal/[org]/     white-label client portal [P4]
│  │     │  ├─ pay/[token]/      public invoice page (no login) [P2/P3]
│  │     │  └─ (backoffice)/     dashboard + all business modules [P4]
│  │     ├─ components/          ui/ (shadcn), brand/ (<BrandLoader/>, Logo), charts/, can.tsx
│  │     ├─ lib/                 api client, query keys, intl, format (money/date in Asia/Dili)
│  │     └─ i18n/                next-intl routing + request config
│  │
│  └─ api/                       NestJS modular monolith + workers  [P3]
│     └─ src/
│        ├─ main.ts · worker.ts  (HTTP entry · BullMQ entry, same image)
│        ├─ common/              guards (jwt, org, permission, module), decorators, interceptors, prisma tenant extension
│        └─ modules/
│           ├─ auth · users · organizations · rbac · api-keys · webhooks
│           ├─ accounting/       chart, journal engine (atomic posting), reports
│           ├─ sales/            quotes, orders, invoices, recurring, credit-notes, pay-link, pos
│           ├─ payments/         gateway adapter layer (stripe, paypal, bank-transfer, local-qr, e-wallet, cash) + webhook inbox
│           ├─ inventory · purchases · crm · marketing · work · support · kb · hrm · payroll
│           ├─ licensing/        plans, orders, license keys, activations, releases, hosting
│           ├─ files · pdf · mail · logs · health
│           └─ queues/           BullMQ processors: pdf, recurring-invoices, reminders, email, webhooks
│
├─ packages/
│  ├─ database/                  [P1]
│  │  ├─ prisma/schema.prisma    129 models · 99 enums
│  │  ├─ prisma/migrations/      init + ledger_integrity (append-only, balanced, tenant-safe)
│  │  ├─ prisma/seed.ts + seed/  RBAC, plans, platform org, demo data
│  │  └─ src/                    PrismaClient singleton
│  ├─ shared/                    [P1: rbac + constants] [P2-P3: zod schemas, DTOs, money/timezone helpers]
│  │  └─ src/rbac/               RESOURCES → permissions → ROLE_GRANTS (single source of truth)
│  └─ ui/                        shared UI primitives                [optional, P2+]
│
├─ infra/
│  ├─ nginx/                     [P1] nginx.conf + templates/670biz.conf.template
│  └─ scripts/bootstrap-ssl.sh   [P1] self-signed → Let's Encrypt
└─ docs/
   ├─ ARCHITECTURE.md · DESIGN_SYSTEM.md · RBAC.md   [P1]
   └─ API.md · DEPLOYMENT.md · VERIFICATION.md        [P5]
```

## 2. Data model map (129 models)

| Domain | Models |
|---|---|
| **Tenancy & access** | Organization, OrganizationModule, User, Membership, Role, Permission, RolePermission, RefreshToken, AuthToken, ApiKey, WebhookEndpoint, WebhookDelivery |
| **Logs & ops** | ActivityLog, EmailLog, JobLog, SystemHealthCheck, InvoiceAccessLog |
| **Shared** | Currency, ExchangeRate, TaxRate, NumberSequence, FileAsset, Note, CustomFieldDefinition |
| **Accounting** | Account, BankAccount, JournalEntry, JournalLine, FiscalPeriod, TransactionCategory, Transaction, Transfer, FixedAsset, FixedAssetDepreciation |
| **Contacts** | Contact (customers, suppliers, companies, people), ContactAddress, CustomerGroup, PortalAccess |
| **Sales** | Quote(+Line), SalesOrder(+Line), Invoice(+Line), RecurringInvoice(+Line), CreditNote(+Line, Allocation) |
| **Payments** | PaymentGatewayConfig, Payment, PaymentAllocation, GatewayTransaction, GatewayWebhookEvent, PayLink, PaymentReminderRule, PaymentReminderLog |
| **POS** | PosRegister, PosSession |
| **Inventory & purchasing** | ProductCategory, Product, Warehouse, StockLevel, StockMovement, PurchaseOrder(+Line), Bill(+Line) |
| **CRM & marketing** | LeadStage, Lead, Interaction, MessageTemplate, Campaign, CampaignRecipient, Sequence, SequenceStep, SequenceEnrollment, MessageSuppression |
| **Work** | Project, ProjectMember, Milestone, Task, TaskComment, TimeEntry, CalendarEvent, Contract, VaultItem, VaultItemShare |
| **Support & KB** | SupportDepartment(+Member), SlaPolicy, Ticket, TicketMessage, CannedReply, KbCategory, KbArticle |
| **HRM & payroll** | Department, Employee, Attendance, Holiday, LeaveType, LeaveBalance, LeaveRequest, ExpenseClaim(+Item), PayComponent, EmployeePayComponent, PayrollRun, Payslip(+Item), HrPolicy, PolicyAcknowledgement, JobOpening, JobApplication, Interview |
| **Part A: licensing & hosting** | PricingPlan, PricingPrice, PricingAddon, B2BQuoteRequest, LicenseOrder(+Item), License, LicenseActivation, Release, ReleaseArtifact, ReleaseDownload, HostingSubscription, HostedInstance, InstanceBackup |

## 3. Key design decisions

1. **One billing engine for both products.** 670Biz sells licenses/hosting *through its own Invoice → PayLink → gateway flow*. The vendor is a normal tenant (`Organization.isPlatformOwner`), buyers are `Contact`s, hosting is billed by a `RecurringInvoice`. No second billing system to build or reconcile.
2. **Multi-tenant by row.** Every business table carries `organizationId` with `ON DELETE CASCADE`. The API injects the tenant filter through a Prisma client extension plus an `OrganizationGuard`; one DB, one schema.
3. **Ledger integrity lives in the database, not just the app.** Migration `ledger_integrity` makes `JournalEntry`/`JournalLine` append-only (UPDATE/DELETE/TRUNCATE rejected), forces `SUM(debit)=SUM(credit)` and ≥2 lines per entry at COMMIT, rejects cross-tenant lines and posting into closed fiscal periods, and `UNIQUE(reversalOfId)` means an entry can be reversed once. `postingKey` makes system postings idempotent. These are verified by test (see §5).
4. **Money & time.** All money/quantity columns are `Decimal(19,4)` (FX `Decimal(19,8)`, percentages `Decimal(9,4)`). Instants are UTC; business dates (invoice date, due date, journal date, leave) are `DATE` in the org's calendar, so `Asia/Dili` (UTC+9) never shifts a date.
5. **Single contact table.** Customers, suppliers, companies and people are one `Contact` (flags + parent company), so a supplier who is also a customer is one record and the AR/AP sub-ledgers key off the same id.
6. **RBAC is data + code-generated.** `packages/shared` defines 73 resources / 243 permissions and the role grants; the seed syncs them to the DB; `docs/RBAC.md` is generated from the same source so docs cannot drift. System roles are global (`Role.organizationId = NULL`); orgs may add custom roles.
7. **Secrets at rest.** Gateway credentials, webhook secrets and vault items are AES-256-GCM ciphertext columns with a `keyVersion` for rotation; API keys and refresh tokens are stored only as SHA-256 hashes.
8. **Idempotency everywhere money moves.** `Payment.idempotencyKey`, `GatewayTransaction.idempotencyKey`, `GatewayWebhookEvent(provider, externalEventId)`, `WebhookDelivery(endpointId, eventId)`, `PaymentReminderLog(invoice, rule, sequence)`, `JournalEntry.postingKey`.
9. **Module toggles.** `OrganizationModule` + `AppModule` enum; each permission belongs to a module, and a disabled module blocks all its permissions in the API (`ModuleGuard`) and hides it in the UI. Inventory is optional per product (`Product.trackInventory`) so service-only companies never see stock UI.
10. **Statutory rules are data.** Payroll deductions/contributions are `PayComponent` rows (percent/fixed), not code, so Timor-Leste rules (and any other country's) can be configured without a release. Seeded rates are labelled *sample*.

## 4. Assumptions to confirm (these shape Phase 2+)

| # | Assumption | Impact if wrong |
|---|---|---|
| A1 | **Prisma 6.19** (stable). Prisma 8 is only at RC and changes the config model (`prisma.config.ts`). | Small: swap generator/config when 8 is GA. |
| A2 | `packages/shared` is consumed as TypeScript source ("just-in-time"). Fine for Next.js and `tsx`; Phase 3 may add a build step for NestJS. | Minor build-config change. |
| A3 | **Perpetual-license prices, hosting fees and add-ons are sample numbers** I invented ($1,490 / $2,990 one-time; $490 / $1,490 setup (lowered from $990 / $2,490); $149 / $349 per month). | Edit `seed/platform.ts` or use the pricing admin in Phase 4. |
| A4 | **Tetum/Portuguese/Indonesian copy is machine-drafted** (plan names in the seed; full UI strings in Phase 2). | Needs native-speaker review before launch, especially Tetum. |
| A5 | Seeded tax (`Sample Tax 10%`), income-tax and social-security rates, and Timor-Leste holidays are **placeholders**, not tax advice. | Must be configured/verified by the client's accountant. |
| A6 | Typography: Inter + Nunito (closest free match to the rounded logo wordmark). | One-line `next/font` change. |
| A7 | **Phase 2 UI runs on stubs.** Quote requests, checkout, login and the whole Client Hub use in-memory fakes with the real endpoint shapes. No order, account or license is actually created yet. | Replaced one function at a time in Phase 3. |
| A8 | The Tetum, Portuguese and Indonesian UI strings were drafted by AI agents, not native speakers (key parity and placeholders are machine-verified). | Needs native review before launch, Tetum most of all. |
| A9 | Next.js 16 + `next-intl` 4 + Tailwind 3.4 + Framer Motion 12. `proxy.ts` replaces `middleware.ts`. | Pinned by `pnpm-lock.yaml`. |

## 5. Phase 2 implementation notes

- **i18n pitfall (fixed):** nested layouts render in parallel with the root layout, so **every layout and page must call `setRequestLocale(locale)` itself** (`[locale]`, `(marketing)`, `(auth)`, `client-hub`). Missing it silently renders the whole site in English even on `/pt`.
- **Proxy matcher:** a negative-lookahead `matcher` regex matched only `/`, which 404'd every default-locale route. `src/proxy.ts` now matches `/:path*` and skips `/api`, `/_next` and files in code.
- **Money in the UI is integer cents**; the estimator math lives in `packages/shared/src/pricing.ts` (shared with the API in Phase 3, which recomputes totals server-side). Formatting divides by 100 once, at display time.
- **Motion:** every parallax transform and the loader animation collapse under `prefers-reduced-motion` (`MotionConfig reducedMotion="user"` plus `useReducedMotion()`).
- **Entitlement rule shown in the hub:** a release is downloadable only if it was published on or before the license's `updatesUntil` (enforced again server-side in Phase 3).

## 6. Phase 3 implementation notes (API)

**Request pipeline (global, in order):** Throttler -> `JwtAuthGuard` (Bearer JWT or `x-api-key`) -> `OrganizationGuard` (active membership, org status, enabled modules, CLIENT contact scope) -> `PermissionsGuard` (every route needs `@RequirePermission`, `@Public` or `@NoTenant`: **deny by default**) -> `ValidationInterceptor` (Zod, also published to OpenAPI) -> handler -> `AuditInterceptor` -> `AllExceptionsFilter` (one error envelope: `{statusCode, code, message, details?}`).

**Tenant isolation:** services use `prisma.tenant(orgId)`, a client extension that ANDs `organizationId` into every read/update/delete on tenant models and stamps it on creates (rejecting a different value). Nested writes and raw SQL set it explicitly. Verified by e2e tests (cross-tenant reads 404, forged org switch 403).

**Tokens:** 15-minute access JWT (HS256, pinned algorithm) + opaque 48-byte refresh token stored as SHA-256. Refresh is single-use with rotation; presenting a used token revokes the whole family (theft detection). Refresh travels as an httpOnly SameSite=Lax cookie and in the body for non-browser clients. Login locks for 15 minutes after 5 failures and compares against a dummy hash for unknown emails (no timing/enumeration signal).

**Ledger engine** (`accounting/ledger.service.ts`): one `post()` for all postings; exact decimal balance check; idempotent via `postingKey`; `reverse()` is the only correction path. The database enforces the same rules independently (migration `ledger_integrity`). Reports are set-based SQL over the journal, so they cannot drift from it.

**Money movement:** `InvoicePaymentsService.apply()` is the single place payments hit an invoice (manual, pay link, gateway webhook). It row-locks the invoice, re-checks idempotency *after* the lock, refuses overpayment, and posts Dr Bank / Cr AR in the same transaction. Gateway settlement is idempotent under key `gw:<transactionId>`; webhooks go through a unique-keyed inbox and a signature check over the raw bytes.

**Gateways:** `PaymentGatewayAdapter` interface; manual (bank transfer, QR, e-wallet, cash), Stripe Checkout and PayPal Orders adapters. Stripe signature verification is covered by tests with locally signed events; **Stripe charge creation and the PayPal adapter are not exercised against the live services** (no credentials here) and must be verified in each provider's test mode.

**Queues (BullMQ):** `mail`, `pdf`, `billing`, `webhooks`. Schedulers: recurring invoices hourly, overdue marking and reminders daily. Every run writes a `JobLog`. Outgoing webhooks are HMAC-signed (`X-670Biz-Signature: t=..,v1=..`), retried with exponential backoff (8 attempts), auto-disable a dead endpoint after 10 exhausted deliveries, and re-validate the target URL at send time (SSRF/DNS-rebinding guard).

**Known limitation:** documents are posted in the organization's base currency only; other currencies are rejected with `FX_NOT_ENABLED` until FX posting is built.

## 7. Phase 4 implementation notes (backoffice)

**Shell and navigation.** `/app` is one client shell (`components/bo/shell.tsx`): auth guard (signed-out goes to `/login`, CLIENT users get a "customers use the Client Hub" screen), a collapsible sidebar built from the single list in `components/bo/nav-config.ts` (each item names the permission that shows it; the module that permission belongs to must also be enabled), an organization switcher (`POST /auth/switch-organization`, then every cached query is dropped), a Ctrl+K command palette (page navigation plus `GET /api/search`), light/dark and four languages. Page-level gate: the shell looks up the nav item that owns the current path and shows "no access" or "module off" instead of the page. This is UX only; the API stays the authority.

**Convention: detail page = `<list path>/<id>`** (contacts, leads, invoices, products, tickets, projects, employees), so search results and dashboard links need no per-resource routing table.

**UI kit** (`components/bo/index.ts`): `useListState` + `useList` + `DataTable` (server pagination, search, sort, skeleton, empty and error states), `useApiMutation` (success/error toasts and prefix invalidation of `['bo', <resource>]`), `FormSheet`, `useConfirm`, `useToast`, `StatCard`, chart wrappers that read the design tokens, `Can`/`useCan`.

**Translations per module.** Each module owns `messages/bo/<module>/{en,pt,tet,id}.json`, merged under `bo.<module>` in `i18n/request.ts` and typed from the English files. `pnpm --filter @670biz/web i18n:check` fails on any key or placeholder mismatch. Pt/Tet/Id text is AI-drafted and needs native review.

**Dashboard (`GET /api/dashboard`).** Revenue, expenses, cash, AR and AP come from the journal (so they agree with the reports; a test compares them with the P&L endpoint). Each section is present only when the caller holds its permission and the module is on; an absent section means "not allowed", never zero. **Search (`GET /api/search`)** applies the same per-resource rule, goes through the tenant client, and returns nothing for portal customers.

**Stock.** `inventory/stock.service.ts` (`StockService.adjust`) is the only writer of `StockLevel`/`StockMovement`: row lock, moving-average cost, immutable movement with balance after, `INSUFFICIENT_STOCK` instead of negative stock. POS sales, invoice issue, goods receipts, bills, adjustments and transfers all use it inside their own transaction.

**POS.** A sale is one transaction: PAID invoice (source POS), stock out, revenue/tax posting, COGS (`POSCOGS:<invoice>`), and every tender applied through `InvoicePaymentsService.applyInTx`. Double submit is idempotent per sale key. Shift close posts any cash variance to the ledger.

**Purchasing.** Goods receipts move stock but do not post to the ledger; inventory and the payable are recognised when the bill is posted (a PO-less bill also receives its tracked lines into stock). Supplier payments use `Payment` + `PaymentAllocation(billId)` with the same row-lock discipline as customer payments.

**Accounting operations.** Income/expense transactions, transfers and fixed-asset depreciation post through `LedgerService` with posting keys (idempotent, advisory-lock serialised); posting into a closed period fails with `PERIOD_CLOSED`. Manual reversal is limited to manual/system entries: a document-sourced entry returns `ENTRY_OWNED_BY_DOCUMENT` so a document and its ledger entry cannot diverge.

**Payroll.** Decimal-only, rounded half-up per line, so totals are exact sums of cents. Run lifecycle DRAFT, CALCULATED, APPROVED, then post (one balanced entry), then paid; no edits after approval. Tax brackets and social-security rates are **sample values, off by default, not tax advice**. Compensation fields are masked unless the caller holds `employee:read_compensation`; employees see only their own payslips.

**Client portal (`/portal/[org]`).** Public, throttled branding and login endpoints (identical 401 for every failure, including a customer of another organization); everything else runs through the normal guard chain with the CLIENT role and `ctx.contactIds` row scope. Drafts and internal ticket notes are never returned.

**Vault.** Secrets are AES-GCM encrypted at rest; list/detail never carry the secret; `POST /work/vault/:id/reveal` is audited fail-closed. There is no dedicated `vault:reveal` permission yet (reveal needs `vault:read` plus ownership, a share, or `vault:manage`).

**Known limitations (Phase 4).** SMS campaigns are blocked (no SMS provider; `SMS_NOT_CONFIGURED`) and drip sequences are not built. Support SLA breach is computed on read plus a lazy sweep, not by a scheduled job. Transactions and transfers have no detail page. Calendar events have no colour column or recurrence. Payroll posts at the period end; a closed fiscal period returns the ledger integrity error. CSV product import is limited by the 100 KB JSON body (about 600-1000 rows). Non-base-currency documents remain rejected everywhere (`FX_NOT_ENABLED`). The web UI was exercised in the browser for navigation, rendering, one POS sale and portal sign-in; most create/edit forms are covered by API tests but have not all been clicked through.

## 8. Phase 5 implementation notes (operations)

**Documentation is generated where it can drift.** `pnpm docs:api` boots the app and writes `docs/openapi.json`, `docs/API_REFERENCE.md` (every route with its permission, read from the same decorator metadata the guards enforce) and `docs/ERROR_CODES.md` (scanned from the error helpers). Swagger UI is off in production (`API_DOCS_ENABLED`), so the committed spec is what integrators use.

**Per-key rate limit (new in Phase 5).** `ApiKey.rateLimitPerMin` existed in the schema and UI but nothing enforced it. `JwtAuthGuard` now counts requests per key in Redis (fixed one-minute window, shared across API replicas), answers `429 RATE_LIMITED` with `Retry-After`, and falls back to an in-memory counter if Redis is down rather than letting a key bypass its limit.

**Production bootstrap.** The seed no longer creates the administrator as `superadmin@670biz.test`: in production it requires `SEED_ADMIN_EMAIL` (a deliverable address) and refuses the default password, but only when the administrator has to be created, so `update.sh` can re-run it to sync roles/permissions/currencies. Compose treats the SEED variables as optional so the first-run password can be deleted from `.env` afterwards.

**Inert configuration removed.** `STRIPE_*`, `PAYPAL_*`, `S3_*`, `STORAGE_DRIVER`, `SMS_*` and `SENTRY_DSN` were listed in `.env.example` and compose but never read by any code. Payment-gateway credentials are per organization, entered in the app, encrypted with `ENCRYPTION_KEY`. File storage is a local volume only.

**nginx.** Added the portal sign-in to the credential rate-limit zone, a limit on the public pay API, 429 status for limited requests, an https `www` redirect, dotfile blocking, `Permissions-Policy`, and `ssl_session_tickets off`. Exercised with a real nginx container: redirects, headers and the `auth` zone (200 parallel requests produced 56 rejections).

**Dockerfile bug fixed.** `apps/web/Dockerfile` ran the repository's root `postinstall` (which builds `@670biz/shared`) before the shared sources were copied, so the image could not build. It now installs with `--ignore-scripts` and builds shared explicitly, as the API image does.

**Backups.** `infra/scripts/backup.sh` (custom-format dump verified with `pg_restore --list`, files archive, checksums, retention, optional off-server hook) and `restore.sh` (scratch-database drills or a full restore). A restore drill reproduced the database exactly (same row counts, ledger still balanced).

**Known gaps.** The Ubuntu-specific steps in the deployment guide and Let's Encrypt issuance against real DNS were not run on a fresh VPS. No two-factor authentication, no Content-Security-Policy on the web app, single-server topology.

