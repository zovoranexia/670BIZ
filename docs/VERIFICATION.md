# End-to-end verification checklist

Use this before the first production launch, and (sections A, B and parts of C) before every release. It is ordered from cheapest to most expensive: automated gates, post-deploy smoke test, functional walkthrough by role, payments go-live, security, operations drills.

Copy this file into your release ticket and tick the boxes. Record the date, version (`git rev-parse --short HEAD`), environment and who ran each section in the sign-off table at the end.

**Environments.** Run C-H on a **staging** copy first (same compose stack, a separate domain, gateways in test mode, `SEED_DEMO_DATA=true` locally or your own test organization). Demo logins (`owner@demo.670biz.test`, ... password `ChangeMe!670Biz`) exist only where the demo seed ran; never seed demo data in production. In production run only A, B, the read-only parts of C, E and F, and the go-live payment check in D.

## A. Automated gates (developer machine or CI, before deploying)

| | Command | Pass means |
|---|---|---|
| [ ] | `pnpm typecheck` | API and web compile with no errors |
| [ ] | `pnpm --filter @670biz/web i18n:check` | `i18n OK`: all four languages have identical keys and placeholders |
| [ ] | `pnpm test:api` (Postgres and Redis up, test database migrated) | all end-to-end tests pass (430+ at the time of writing); this covers authentication, RBAC and tenant isolation, ledger invariants, money and stock races, idempotency, webhooks, every module's rules |
| [ ] | `pnpm --filter @670biz/web build` | production build succeeds |
| [ ] | `pnpm docs:api` then `git diff --stat docs/` | no unexpected change (a changed route, permission or error code must be a reviewed, committed change) |
| [ ] | `docker compose --env-file <generated .env> config -q` | compose file valid |
| [ ] | `docker compose build` | all images build (web, api, worker, migrate) |

`pnpm verify` runs the first four in one go.

## B. Post-deploy smoke test (about 30 seconds, every deploy)

- [ ] `BASE_URL=https://<domain> sh infra/scripts/smoke.sh` ends with `0 failed`
- [ ] Again with `SMOKE_EMAIL` / `SMOKE_PASSWORD` of an administrator: sign-in, dashboard, trial balance `balanced: true`
- [ ] `docker compose ps`: every service `running`/`healthy`, the `migrate` job `exited (0)`
- [ ] `docker compose logs --since 10m api worker | grep -i -E "error|unhandled"` shows nothing alarming
- [ ] Backoffice > Logs > System health: database, Redis and queues green; worker shows recent activity

## C. Functional walkthrough (browser, per role)

Do each flow once on staging with real-looking data. "Expect" is what must happen.

### C1. Sign-in, accounts and basics (administrator)

- [ ] Sign in; change the password; sign out; sign in again
- [ ] Wrong password five times locks the account for 15 minutes with the same generic message as an unknown e-mail
- [ ] Switch language to Portuguese, Tetum, Indonesian and back: all labels change, nothing shows raw keys (`bo.`, `hub.` ...), dates and money format correctly
- [ ] Light and dark theme both readable; mobile width (375 px) usable, tables scroll horizontally, menu opens
- [ ] Ctrl+K opens the command palette; typing a customer name finds it; Esc closes
- [ ] Dates render in the organization timezone (Asia/Dili); an invoice issued late in the evening Dili time has that calendar date

### C2. Organization and access control

- [ ] Settings > Organization: edit profile, brand colour with the contrast check (a low-contrast colour is rejected)
- [ ] Settings > Team: invite a colleague; the invitation e-mail arrives; accepting it creates the account; an existing user accepting does **not** change their password
- [ ] The last owner cannot be removed or demoted
- [ ] Settings > Roles: clone a role, remove a permission, assign it; that user no longer sees the page and a direct URL shows "no access"
- [ ] Settings > Modules: switch a module off; its menu entries disappear and its API returns `MODULE_DISABLED`; switch it on again
- [ ] Settings > API keys: create a key with one scope; it works for that scope and gets 403 elsewhere; the secret is shown once; revoke it and the next call is 401

### C3. Accounting

- [ ] Chart of accounts: add an account; system accounts cannot be deleted
- [ ] Journal: a manual entry with unbalanced lines cannot be submitted; a balanced one posts; reversing it creates an opposite entry (a document-generated entry cannot be reversed by hand)
- [ ] Bank account with an opening balance appears in the trial balance
- [ ] Income/expense transaction and transfer post and appear in the journal; voiding creates a reversal
- [ ] Fixed asset: register, run depreciation for a month (twice: the second run adds nothing), dispose
- [ ] Close a fiscal period: posting into it now fails with `PERIOD_CLOSED`
- [ ] Reports: trial balance is balanced; P&L and balance sheet agree with each other; CSV exports open in a spreadsheet without executing formulas
- [ ] Dashboard revenue/expenses for the fiscal year equal the P&L for the same range

### C4. Sales and the public pay page

- [ ] Customer > quote > send > open the public link as an anonymous visitor > accept; convert to an invoice
- [ ] Invoice: issue, download the PDF (correct numbers, logo, footer), e-mail it (arrives, link works)
- [ ] Open the pay link `/pay/<token>` in a private window (no login): amount correct; a wrong token shows the generic "not found"
- [ ] Record a partial bank-transfer payment, then the rest: status goes SENT, PARTIALLY_PAID, PAID; paying more than the balance is refused
- [ ] Credit note applied to an invoice reduces the balance; voiding an invoice reverses its ledger entry
- [ ] Recurring invoice: "run now" creates one invoice; running the schedule twice the same day does not duplicate it
- [ ] An overdue invoice shows as overdue; the reminder e-mail is sent once per reminder interval

### C5. Point of sale

- [ ] Open a shift with an opening float; sell two products with a cash payment larger than the total: change is correct
- [ ] Split tender (cash + card) totals exactly; a non-cash overpayment is refused
- [ ] Stock of the sold product dropped; selling more than is on hand is refused with `INSUFFICIENT_STOCK`
- [ ] Reload the page mid-sale: the cart is restored; pressing Pay twice creates one sale
- [ ] Return a sale: credit note, refund and stock restored
- [ ] Close the shift with a counted amount that differs from expected: the variance is shown and posted; selling on a closed shift is refused

### C6. Inventory and purchasing

- [ ] Product import: the dry run reports row errors, the commit imports the valid rows; duplicate SKU refused
- [ ] Stock adjustment (in and out) and a transfer between warehouses: totals consistent, movement history complete
- [ ] Purchase order > approve > send > receive partially > receive the rest; receiving more than ordered is refused
- [ ] Bill from the PO > post > pay (also in two payments): payable and bank in the ledger, bill PAID; void reverses
- [ ] Dashboard "low stock" lists a product at or below its reorder level and links to its page

### C7. CRM and marketing

- [ ] Contact: create, add interactions, see invoices/tickets on the 360 view; CSV import and export
- [ ] Lead kanban: drag a card to another stage **and** move one with the card menu (keyboard); convert a lead to a customer
- [ ] Campaign to a small test group including an opted-out contact: the opted-out contact receives nothing; recipients arrive; the unsubscribe link opts the contact out; sending the same campaign twice is refused
- [ ] A forged or edited unsubscribe link is rejected

### C8. Work

- [ ] Project with a task board: move a task with the mouse and with the keyboard; completing sets the completed date
- [ ] Start a timer while another is running: refused (one running timer per person); stop it; approve the entries
- [ ] Invoice from approved time: creates one draft invoice; clicking again creates nothing
- [ ] Vault: the list never shows secrets; Reveal shows it and writes an audit-log entry; a user without access gets nothing
- [ ] Calendar shows events, task due dates and milestones in the right days

### C9. Support, knowledge base, Client Hub and portal

- [ ] As a customer in the Client Hub create a ticket; as an agent reply publicly and add an **internal note**; the customer sees the reply and **never** the note
- [ ] The customer replies to a resolved ticket: it reopens
- [ ] SLA: due dates appear, change with priority, a breached one is flagged
- [ ] KB article draft > publish; the public KB page shows only published public articles
- [ ] Customer portal `/portal/<slug>`: sign in as a customer, see only that customer's invoices, quotes, statement and tickets; pay an invoice from the portal; a customer of **another** organization cannot sign in here
- [ ] Licenses: a customer downloads only releases published before their `updatesUntil` date
- [ ] Guest checkout, then register with the same e-mail: the Client Hub is empty until the confirmation link (`/link-account`) from the e-mail is used; afterwards the license shows. A different account never sees it, and *E-mail me a confirmation link* on the empty Licenses page resends the message

### C10. HR and payroll

- [ ] Employee list as HR shows salary; as a user without compensation permission shows masked values
- [ ] An employee sees only their own leave, attendance and payslips (try another employee's payslip URL: 404)
- [ ] Clock in twice the same day: refused; request leave overlapping another request: refused; approve: balance drops once
- [ ] Payroll run: calculate, review a payslip against a hand calculation, approve (no more edits), post (one journal entry), pay; payslip PDF downloads
- [ ] **The payroll tax and social-security rates are replaced with your legal rates** (the shipped ones are samples) and reviewed by your accountant
- [ ] Expense claim: submit, approve, reimburse; posts to the ledger once
- [ ] Recruitment: move an applicant through stages, hire: creates one employee even if you click twice

### C11. Platform administration (vendor organization only)

- [ ] Quote request > order > mark paid > license issued; revoke and reactivate it; the customer's Client Hub reflects it
- [ ] Release: publish a version; only entitled customers can download it
- [ ] Hosting subscription status changes notify as configured; pricing plans edited here match the public pricing page

## D. Payments go-live (Stripe and PayPal were not exercised against the live services during development)

Do this in each provider's **test mode** first, then once live with a small real payment.

- [ ] Settings > Payment gateways: enter the provider's keys (stored encrypted; the page shows "configured" and never the secret again)
- [ ] Add the shown webhook URL (`/api/webhooks/gateways/<provider>/<id>`) in the provider's dashboard with the signing secret
- [ ] Pay a test invoice through the pay page with the provider's test card (Stripe `4242 4242 4242 4242`) or PayPal sandbox account: the invoice becomes PAID, one payment and one ledger entry exist
- [ ] Resend the same provider event: no second payment (de-duplicated)
- [ ] A webhook with a wrong signature is rejected (400), nothing changes
- [ ] A declined/cancelled payment leaves the invoice open
- [ ] Refund in the provider dashboard / in 670Biz behaves as expected; reconcile the provider's report with Payments in 670Biz
- [ ] Switch to live keys, take one real small payment, refund it, confirm the bank/clearing account entries

## E. Security

- [ ] Anonymous access: protected URLs and API routes redirect to sign-in / return 401 (smoke test)
- [ ] **Tenant isolation:** with two test organizations, an id from organization A requested while signed in to B returns 404 for invoices, contacts, products, tickets, employees; API keys of A never see B
- [ ] **Role boundaries:** sign in as STAFF, ACCOUNTANT, SALES_CRM, SUPPORT_AGENT, HR_MANAGER and a customer; each can do exactly what [RBAC.md](RBAC.md) says (spot-check three forbidden actions each, by URL and by API)
- [ ] API key rate limit: a key with `rateLimitPerMin` 5 gets 429 with `Retry-After` on the sixth call in a minute
- [ ] Rate limits at the edge: the smoke test's login burst returns 429
- [ ] Refresh-token theft detection: reuse an already-used refresh token (from the browser's network log or the API): the session family is revoked and the user must sign in again
- [ ] HTTPS only: `http://` redirects; HSTS present; TLS grade A or better on SSL Labs; no mixed content in the browser console
- [ ] Cookies: the refresh cookie is `HttpOnly; Secure; SameSite=Lax` (smoke test)
- [ ] `/api/docs` and `/api/openapi.json` return 404 in production
- [ ] No secrets in logs: `docker compose logs api worker nginx | grep -i -E "password|secret|token|authorization"` shows no values
- [ ] `docker compose ps` publishes only 80 and 443; `nmap -p- <server ip>` from outside shows only 22, 80, 443
- [ ] Webhook endpoints: an endpoint pointing at a private address (`http://127.0.0.1`, `http://169.254.169.254`) is refused
- [ ] SQL/HTML injection spot checks: a customer named `<img src=x onerror=alert(1)>` and `'; DROP TABLE "Invoice"; --` renders as plain text everywhere (lists, PDFs, e-mails) and breaks nothing
- [ ] Dependency check: `pnpm audit --prod` reviewed, no unaddressed high/critical issues

## F. Operations drills

- [ ] **Backup:** `sh infra/scripts/backup.sh` succeeds; files appear in `/var/backups/670biz` with checksums; a copy reached the off-server location
- [ ] **Restore drill:** `TARGET_DB=biz670_drill sh infra/scripts/restore.sh <dump>` reports the expected organization and journal-line counts; drop the scratch database afterwards
- [ ] **Full restore rehearsal on staging:** restore a production-shaped backup plus `.env` onto a fresh server; sign in; open an old invoice PDF and a vault item (proves the encryption key backup works)
- [ ] **Update and rollback rehearsal on staging:** `update.sh` to the new version, then roll back as described in DEPLOYMENT.md 10.4
- [ ] **Certificate renewal:** `docker compose --profile ssl run --rm certbot renew --dry-run` succeeds; the systemd timers are listed (`systemctl list-timers`)
- [ ] **Reboot:** `sudo reboot`; the whole stack returns by itself (`restart: unless-stopped`) and the smoke test passes
- [ ] **Failure behaviour:** `docker compose stop redis` makes `/api/health/ready` return 503 and the uptime monitor alert; start it and the API recovers without a restart
- [ ] **Disk:** alerts exist for disk above 80 %; `docker system df` and the backups folder are within plan
- [ ] **E-mail deliverability:** an invoice e-mail reaches Gmail and Outlook inboxes (not spam); SPF, DKIM and DMARC records are in place

## G. Performance sanity

Not a full load test; it catches obvious mistakes. With realistic data (thousands of invoices and journal lines):

- [ ] `curl -w '%{time_total}\n' -o /dev/null -s -H "x-api-key: $KEY" "https://<domain>/api/invoices?pageSize=100"` under about 0.5 s; the dashboard under about 1 s; the trial balance under about 1 s
- [ ] `hey -n 500 -c 20 https://<domain>/api/health` (or `ab`) shows no errors and low latency
- [ ] First page load of the marketing site and the sign-in page feel fast on a mobile connection (Lighthouse performance 80+)
- [ ] `docker stats --no-stream` during use: no container near its memory limit; the database is not CPU-bound

## H. Accessibility, language and responsive spot checks

- [ ] Keyboard only: tab through sign-in, the dashboard, the command palette, creating an invoice and the POS (F2/F4/F9); focus is always visible and never trapped
- [ ] Screen reader: buttons and icons have names, dialogs announce a title, toasts are announced, status is never conveyed by colour alone
- [ ] Contrast: both themes pass WCAG AA (browser dev tools or axe); the brand orange is never used behind small white text (use the strong variant)
- [ ] Each language: no truncated or overflowing labels in the sidebar, tables and buttons; **Portuguese, Tetum and Indonesian text reviewed by a native speaker** (the shipped translations were drafted by AI; Tetum most of all)
- [ ] 375 px and 768 px widths: no page-level horizontal scroll, dialogs fit

## I. Data and legal readiness

- [ ] Sample data replaced: pricing plans and prices, tax rates, payroll rates, public holidays, invoice terms and footers, legal entity details on documents
- [ ] Privacy and terms pages and the checkout wording match your jurisdiction (the shipped texts are templates, not legal advice)
- [ ] A retention and deletion policy exists for customer and employee data, and you know where it lives (database, PDFs, backups, e-mail logs)
- [ ] Payroll and tax outputs were reviewed by a qualified accountant before use

## J. Known limitations you are accepting

Tick when the business owner has read and accepted each (full detail in [ARCHITECTURE.md](ARCHITECTURE.md) section 7).

- [ ] Documents are posted in the base currency only (`FX_NOT_ENABLED` for others)
- [ ] No SMS provider: SMS campaigns are blocked; no drip sequences
- [ ] No two-factor authentication; no Content-Security-Policy on the web app
- [ ] File storage is a local volume (no S3); single server, no automatic failover
- [ ] Support SLA breaches are evaluated when tickets are read plus a lazy sweep, not by a scheduled job
- [ ] Secrets can be revealed by anyone with `vault:read` who owns/shares the item (no separate `vault:reveal` permission yet); every reveal is audited
- [ ] Stripe and PayPal flows were verified only through section D on your own accounts
- [ ] Translations are AI-drafted until reviewed

## Sign-off

| Section | Date | Version | Environment | Done by | Notes |
|---|---|---|---|---|---|
| A Automated gates | | | | | |
| B Smoke test | | | | | |
| C Functional walkthrough | | | | | |
| D Payments go-live | | | | | |
| E Security | | | | | |
| F Operations drills | | | | | |
| G Performance | | | | | |
| H Accessibility and language | | | | | |
| I Data and legal | | | | | |
| J Limitations accepted | | | | | |

Go-live approved by: ______________________  Date: ______________
