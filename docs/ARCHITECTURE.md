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
| A3 | **Perpetual-license prices, hosting fees and add-ons are sample numbers** I invented ($1,490 / $2,990 one-time; $990 / $2,490 setup; $149 / $349 per month). | Edit `seed/platform.ts` or use the pricing admin in Phase 4. |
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
