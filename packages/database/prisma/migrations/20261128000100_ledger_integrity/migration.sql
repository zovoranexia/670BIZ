-- =============================================================================
-- 670Biz database guards that Prisma cannot express in schema.prisma.
-- Applied automatically by `prisma migrate deploy` right after the init migration.
--
-- 1. Double-entry ledger is APPEND-ONLY and ALWAYS BALANCED.
-- 2. Money/quantity sanity CHECK constraints.
-- 3. Cross-tenant safety for ledger lines.
-- 4. Partial unique indexes (system roles) and polymorphic-reference CHECKs.
--
-- Tenant offboarding: deleting an Organization cascades into JournalEntry /
-- JournalLine, which the append-only triggers (deliberately) refuse. A DBA must
-- archive the ledger, then run the delete inside a transaction with
--   SET LOCAL session_replication_role = replica;
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1a. Append-only: no UPDATE / DELETE / TRUNCATE on the journal
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ledger_forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION
    'Ledger is append-only: % on "%" is not allowed. Post a reversing entry instead.',
    TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER journal_entry_append_only
  BEFORE UPDATE OR DELETE ON "JournalEntry"
  FOR EACH ROW EXECUTE FUNCTION ledger_forbid_mutation();

CREATE TRIGGER journal_line_append_only
  BEFORE UPDATE OR DELETE ON "JournalLine"
  FOR EACH ROW EXECUTE FUNCTION ledger_forbid_mutation();

CREATE TRIGGER journal_entry_no_truncate
  BEFORE TRUNCATE ON "JournalEntry"
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_forbid_mutation();

CREATE TRIGGER journal_line_no_truncate
  BEFORE TRUNCATE ON "JournalLine"
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_forbid_mutation();

-- ---------------------------------------------------------------------------
-- 1b. Each line: non-negative, exactly one side non-zero
-- ---------------------------------------------------------------------------
ALTER TABLE "JournalLine"
  ADD CONSTRAINT journal_line_amounts_chk
  CHECK (
    "debit" >= 0
    AND "credit" >= 0
    AND ("debit" = 0 OR "credit" = 0)
    AND ("debit" + "credit") > 0
  );

-- ---------------------------------------------------------------------------
-- 1c. Each entry: SUM(debit) = SUM(credit) and at least two lines, checked at COMMIT
--     (deferred, so the application may insert lines in any order inside a tx).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ledger_assert_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target_entry text;
  total_debit  numeric;
  total_credit numeric;
  line_count   integer;
BEGIN
  IF TG_TABLE_NAME = 'JournalEntry' THEN
    target_entry := NEW."id";
  ELSE
    target_entry := NEW."entryId";
  END IF;

  SELECT COALESCE(SUM("debit"), 0), COALESCE(SUM("credit"), 0), COUNT(*)
    INTO total_debit, total_credit, line_count
    FROM "JournalLine"
   WHERE "entryId" = target_entry;

  IF line_count < 2 THEN
    RAISE EXCEPTION 'Journal entry % must have at least two lines (has %)', target_entry, line_count
      USING ERRCODE = 'check_violation';
  END IF;

  IF total_debit <> total_credit THEN
    RAISE EXCEPTION 'Unbalanced journal entry %: debit % <> credit %',
      target_entry, total_debit, total_credit
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END;
$$;

-- Fires at COMMIT for every entry that was inserted OR had a line inserted in this
-- transaction. Covering the line table too means a balanced committed entry can
-- never be unbalanced later by sneaking in an extra line (the journal is also
-- append-only, so existing lines cannot be edited or removed).
CREATE CONSTRAINT TRIGGER journal_entry_balanced
  AFTER INSERT ON "JournalEntry"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_balanced();

CREATE CONSTRAINT TRIGGER journal_line_balanced
  AFTER INSERT ON "JournalLine"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_balanced();

-- ---------------------------------------------------------------------------
-- 3. Tenant consistency + closed fiscal periods
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ledger_line_same_tenant() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  entry_org   text;
  account_org text;
BEGIN
  SELECT "organizationId" INTO entry_org   FROM "JournalEntry" WHERE "id" = NEW."entryId";
  SELECT "organizationId" INTO account_org FROM "Account"      WHERE "id" = NEW."accountId";
  IF entry_org IS DISTINCT FROM NEW."organizationId" OR account_org IS DISTINCT FROM NEW."organizationId" THEN
    RAISE EXCEPTION 'Cross-tenant journal line rejected (line org %, entry org %, account org %)',
      NEW."organizationId", entry_org, account_org
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER journal_line_same_tenant
  BEFORE INSERT ON "JournalLine"
  FOR EACH ROW EXECUTE FUNCTION ledger_line_same_tenant();

CREATE OR REPLACE FUNCTION ledger_entry_open_period() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "FiscalPeriod" p
     WHERE p."organizationId" = NEW."organizationId"
       AND p."status" IN ('CLOSED', 'LOCKED')
       AND NEW."entryDate" BETWEEN p."startDate" AND p."endDate"
  ) THEN
    RAISE EXCEPTION 'Cannot post to a closed fiscal period (entry date %). Post in the current open period.',
      NEW."entryDate"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER journal_entry_open_period
  BEFORE INSERT ON "JournalEntry"
  FOR EACH ROW EXECUTE FUNCTION ledger_entry_open_period();

ALTER TABLE "FiscalPeriod"
  ADD CONSTRAINT fiscal_period_dates_chk CHECK ("endDate" >= "startDate");

-- ---------------------------------------------------------------------------
-- 2. Money sanity
-- ---------------------------------------------------------------------------
ALTER TABLE "Invoice"
  ADD CONSTRAINT invoice_amounts_chk
  CHECK ("total" >= 0 AND "amountPaid" >= 0 AND "amountCredited" >= 0 AND "balanceDue" >= 0);

ALTER TABLE "Bill"
  ADD CONSTRAINT bill_amounts_chk
  CHECK ("total" >= 0 AND "amountPaid" >= 0 AND "balanceDue" >= 0);

ALTER TABLE "CreditNote"
  ADD CONSTRAINT credit_note_amounts_chk
  CHECK ("total" >= 0 AND "amountApplied" >= 0 AND "balance" >= 0);

ALTER TABLE "Payment"
  ADD CONSTRAINT payment_amounts_chk
  CHECK ("amount" > 0 AND "unallocatedAmount" >= 0 AND "unallocatedAmount" <= "amount");

ALTER TABLE "PaymentAllocation"
  ADD CONSTRAINT payment_allocation_amount_chk CHECK ("amount" > 0),
  ADD CONSTRAINT payment_allocation_target_chk
  CHECK ((("invoiceId" IS NOT NULL)::int + ("billId" IS NOT NULL)::int) = 1);

ALTER TABLE "CreditNoteAllocation"
  ADD CONSTRAINT credit_note_allocation_amount_chk CHECK ("amount" > 0);

ALTER TABLE "Transfer"
  ADD CONSTRAINT transfer_amounts_chk
  CHECK ("amount" > 0 AND "toAmount" > 0 AND "feeAmount" >= 0 AND "fromBankAccountId" <> "toBankAccountId");

ALTER TABLE "Transaction"
  ADD CONSTRAINT transaction_amount_chk CHECK ("amount" > 0);

ALTER TABLE "StockLevel"
  ADD CONSTRAINT stock_level_avg_cost_chk CHECK ("averageCost" >= 0);

ALTER TABLE "NumberSequence"
  ADD CONSTRAINT number_sequence_chk CHECK ("nextNumber" >= 1 AND "padding" >= 0);

ALTER TABLE "PricingPrice"
  ADD CONSTRAINT pricing_price_amount_chk CHECK ("amount" >= 0);

ALTER TABLE "ExchangeRate"
  ADD CONSTRAINT exchange_rate_positive_chk CHECK ("rate" > 0 AND "fromCode" <> "toCode");

-- ---------------------------------------------------------------------------
-- 4. Partial unique indexes and polymorphic-reference CHECKs
-- ---------------------------------------------------------------------------
-- Global system roles have organizationId NULL (NULLs are distinct in plain UNIQUE).
CREATE UNIQUE INDEX "Role_system_key_unique"
  ON "Role" ("key") WHERE "organizationId" IS NULL AND "key" <> 'CUSTOM';

CREATE UNIQUE INDEX "Role_system_name_unique"
  ON "Role" ("name") WHERE "organizationId" IS NULL;

-- At most one default bank account / gateway / warehouse per org.
CREATE UNIQUE INDEX "BankAccount_one_default" ON "BankAccount" ("organizationId") WHERE "isDefault";
CREATE UNIQUE INDEX "PaymentGatewayConfig_one_default" ON "PaymentGatewayConfig" ("organizationId") WHERE "isDefault";
CREATE UNIQUE INDEX "Warehouse_one_default" ON "Warehouse" ("organizationId") WHERE "isDefault";
CREATE UNIQUE INDEX "TaxRate_one_default" ON "TaxRate" ("organizationId") WHERE "isDefault";

-- Only one active production activation per license + domain is already covered by
-- UNIQUE(licenseId, domain). Only one platform-owner organization may exist.
CREATE UNIQUE INDEX "Organization_one_platform_owner"
  ON "Organization" ((true)) WHERE "isPlatformOwner";

-- One open POS session per register.
CREATE UNIQUE INDEX "PosSession_one_open_per_register"
  ON "PosSession" ("registerId") WHERE "status" = 'OPEN';

ALTER TABLE "Interaction"
  ADD CONSTRAINT interaction_target_chk CHECK ("contactId" IS NOT NULL OR "leadId" IS NOT NULL);

ALTER TABLE "CampaignRecipient"
  ADD CONSTRAINT campaign_recipient_target_chk
  CHECK ("contactId" IS NOT NULL OR "leadId" IS NOT NULL OR "email" IS NOT NULL OR "phone" IS NOT NULL);

ALTER TABLE "SequenceEnrollment"
  ADD CONSTRAINT sequence_enrollment_target_chk CHECK ("contactId" IS NOT NULL OR "leadId" IS NOT NULL);

ALTER TABLE "LicenseOrderItem"
  ADD CONSTRAINT license_order_item_amount_chk CHECK ("quantity" > 0 AND "unitAmount" >= 0 AND "total" >= 0);

ALTER TABLE "License"
  ADD CONSTRAINT license_limits_chk CHECK ("maxInstallations" >= 1 AND ("maxUsers" IS NULL OR "maxUsers" >= 1));
