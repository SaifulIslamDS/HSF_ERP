# Finance MVP migration proposal (synthetic)

**Status:** Unapplied as a production migration. Additive synthetic financial
engine for the 10 December 2026 demonstration, corrected on 12 December 2026
after independent review (authorization freshness, exact scope, separation of
duties, workflow history, reversal accounting and idempotency binding). It
follows the accepted baseline and the P1-R delta and reuses the P1-R locking and
authorization helpers. It is not an HSF policy, chart of accounts, approval
threshold or production finance design.

One shared engine serves COM Head Office, E4BL Hazaribagh and A2PHC Bogura,
scoped by organization, project, unit and location. Money is exact
`NUMERIC(14,2)`. Account codes are labelled synthetic. Posted journals are
immutable; corrections occur only through a reversing entry.

The script is idempotent: it may be applied to a fresh database or re-applied to
an existing synthetic demonstration database without destroying records. Tables
are created `IF NOT EXISTS`, new columns are added `IF NOT EXISTS`, triggers are
recreated, and every function is dropped and recreated with its current
signature.

```sql
BEGIN;
SET LOCAL search_path = public, pg_catalog;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FinRequisitionStatus') THEN
    CREATE TYPE "FinRequisitionStatus" AS ENUM (
      'DRAFT','SUBMITTED','REVIEWED','APPROVED','ADVANCE_PAID',
      'EXPENSE_SUBMITTED','EXPENSE_VERIFIED','POSTED','REVERSED');
  END IF;
END $do$;

CREATE TABLE IF NOT EXISTS "fin_requisitions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID,
    "unit_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "amount" NUMERIC(14,2) NOT NULL,
    "status" "FinRequisitionStatus" NOT NULL DEFAULT 'DRAFT',
    "requested_by_id" UUID NOT NULL,
    "submitted_by_id" UUID, "submitted_at" TIMESTAMPTZ(6),
    "reviewed_by_id" UUID, "reviewed_at" TIMESTAMPTZ(6),
    "approved_by_id" UUID, "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fin_requisitions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fin_requisition_amount_check" CHECK (amount > 0 AND amount = round(amount, 2)),
    CONSTRAINT "fin_requisition_reference_check" CHECK (reference <> '' AND purpose <> '')
);
ALTER TABLE "fin_requisitions" ADD COLUMN IF NOT EXISTS "submitted_by_id" UUID;
ALTER TABLE "fin_requisitions" ADD COLUMN IF NOT EXISTS "submitted_at" TIMESTAMPTZ(6);
CREATE INDEX IF NOT EXISTS "fin_requisitions_scope_idx" ON "fin_requisitions"("organization_id","unit_id","location_id","status");

CREATE TABLE IF NOT EXISTS "fin_advances" (
    "id" UUID NOT NULL,
    "requisition_id" UUID NOT NULL UNIQUE,
    "amount" NUMERIC(14,2) NOT NULL CHECK (amount > 0 AND amount = round(amount, 2)),
    "paid_by_id" UUID NOT NULL,
    "paid_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "journal_entry_id" UUID NOT NULL,
    CONSTRAINT "fin_advances_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fin_advances_requisition_fkey" FOREIGN KEY ("requisition_id")
      REFERENCES "fin_requisitions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE IF NOT EXISTS "fin_expenses" (
    "id" UUID NOT NULL,
    "requisition_id" UUID NOT NULL UNIQUE,
    "amount" NUMERIC(14,2) NOT NULL CHECK (amount > 0 AND amount = round(amount, 2)),
    "evidence_ref" TEXT NOT NULL CHECK (evidence_ref <> ''),
    "submitted_by_id" UUID NOT NULL,
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verified_by_id" UUID, "verified_at" TIMESTAMPTZ(6),
    CONSTRAINT "fin_expenses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fin_expenses_requisition_fkey" FOREIGN KEY ("requisition_id")
      REFERENCES "fin_requisitions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE IF NOT EXISTS "fin_vouchers" (
    "id" UUID NOT NULL,
    "requisition_id" UUID NOT NULL UNIQUE,
    "amount" NUMERIC(14,2) NOT NULL CHECK (amount > 0 AND amount = round(amount, 2)),
    "posted_by_id" UUID NOT NULL,
    "posted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "journal_entry_id" UUID NOT NULL,
    CONSTRAINT "fin_vouchers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fin_vouchers_requisition_fkey" FOREIGN KEY ("requisition_id")
      REFERENCES "fin_requisitions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE IF NOT EXISTS "fin_journal_entries" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "requisition_id" UUID NOT NULL,
    "kind" TEXT NOT NULL CHECK (kind IN ('ADVANCE','EXPENSE','REVERSAL')),
    "memo" TEXT NOT NULL,
    "posted_by_id" UUID NOT NULL,
    "posted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reverses_id" UUID,
    CONSTRAINT "fin_journal_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fin_journal_entries_requisition_fkey" FOREIGN KEY ("requisition_id")
      REFERENCES "fin_requisitions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS "fin_journal_entries_kind_key" ON "fin_journal_entries"("requisition_id","kind")
  WHERE "kind" <> 'REVERSAL';
CREATE UNIQUE INDEX IF NOT EXISTS "fin_journal_entries_reverses_key" ON "fin_journal_entries"("reverses_id")
  WHERE "reverses_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "fin_journal_lines" (
    "id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "account_code" TEXT NOT NULL,
    "debit" NUMERIC(14,2) NOT NULL DEFAULT 0,
    "credit" NUMERIC(14,2) NOT NULL DEFAULT 0,
    CONSTRAINT "fin_journal_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fin_journal_lines_entry_fkey" FOREIGN KEY ("entry_id")
      REFERENCES "fin_journal_entries"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "fin_journal_line_side_check" CHECK (
      debit >= 0 AND credit >= 0 AND round(debit,2) = debit AND round(credit,2) = credit
      AND ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)))
);
CREATE INDEX IF NOT EXISTS "fin_journal_lines_entry_idx" ON "fin_journal_lines"("entry_id");
CREATE INDEX IF NOT EXISTS "fin_journal_lines_account_idx" ON "fin_journal_lines"("account_code");

CREATE TABLE IF NOT EXISTS "fin_audits" (
    "id" UUID NOT NULL,
    "timestamp" TIMESTAMPTZ(6) NOT NULL,
    "action" TEXT NOT NULL,
    "decision" TEXT NOT NULL CHECK (decision IN ('ALLOW','DENY')),
    "reason" TEXT NOT NULL,
    "correlation_id" UUID NOT NULL,
    "actor_id" UUID,
    "organization_id" UUID,
    "requisition_id" UUID,
    CONSTRAINT "fin_audits_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "fin_audits_correlation_idx" ON "fin_audits"("correlation_id");

-- Idempotency is bound to the authorized actor, the exact operational scope,
-- the operation, the target record and a canonical business payload digest.
CREATE TABLE IF NOT EXISTS "fin_idempotency" (
    "organization_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "actor_id" UUID,
    "unit_id" UUID,
    "location_id" UUID,
    "target_id" UUID,
    "payload_sha256" TEXT,
    "result_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fin_idempotency_pkey" PRIMARY KEY ("organization_id","action","key")
);
ALTER TABLE "fin_idempotency" ADD COLUMN IF NOT EXISTS "actor_id" UUID;
ALTER TABLE "fin_idempotency" ADD COLUMN IF NOT EXISTS "unit_id" UUID;
ALTER TABLE "fin_idempotency" ADD COLUMN IF NOT EXISTS "location_id" UUID;
ALTER TABLE "fin_idempotency" ADD COLUMN IF NOT EXISTS "target_id" UUID;
ALTER TABLE "fin_idempotency" ADD COLUMN IF NOT EXISTS "payload_sha256" TEXT;
UPDATE "fin_idempotency" i
   SET actor_id = COALESCE(i.actor_id, r.requested_by_id),
       unit_id = COALESCE(i.unit_id, r.unit_id),
       location_id = COALESCE(i.location_id, r.location_id),
       target_id = COALESCE(i.target_id, i.result_id),
       payload_sha256 = COALESCE(i.payload_sha256, '')
  FROM "fin_requisitions" r
 WHERE r.id = i.result_id AND i.actor_id IS NULL;

-- Independent, default-disabled release per finance area (unit + location).
CREATE TABLE IF NOT EXISTS "fin_releases" (
    "environment" VARCHAR(24) NOT NULL,
    "organization_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "state" VARCHAR(16) NOT NULL DEFAULT 'DISABLED',
    "activated_at" TIMESTAMPTZ(6),
    "activated_by_id" UUID,
    CONSTRAINT "fin_releases_pkey" PRIMARY KEY ("environment","organization_id","unit_id","location_id"),
    CONSTRAINT "fin_releases_scope_fkey" FOREIGN KEY ("organization_id","unit_id","location_id")
      REFERENCES "operational_unit_locations"("organization_id","unit_id","location_id")
      ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "fin_release_shape_check" CHECK (
      environment ~ '^[a-z][a-z0-9-]{1,23}$'
      AND state IN ('DISABLED','TEST_APPROVED')
      AND (activated_at IS NULL) = (activated_by_id IS NULL)
      AND (state = 'DISABLED' OR (environment = 'isolated-test' AND activated_at IS NOT NULL)))
);

CREATE OR REPLACE FUNCTION public.hsf_fin_assert_balanced() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE d numeric; c numeric;
BEGIN
  SELECT COALESCE(sum(debit),0), COALESCE(sum(credit),0) INTO d, c
    FROM public.fin_journal_lines WHERE entry_id = NEW.entry_id;
  IF d <> c OR d <= 0 THEN RAISE EXCEPTION 'Unbalanced journal entry %', NEW.entry_id; END IF;
  RETURN NULL;
END;
$fn$;
DROP TRIGGER IF EXISTS "fin_journal_balanced" ON public.fin_journal_lines;
CREATE CONSTRAINT TRIGGER "fin_journal_balanced"
  AFTER INSERT ON public.fin_journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.hsf_fin_assert_balanced();

CREATE OR REPLACE FUNCTION public.hsf_fin_reject_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN RAISE EXCEPTION 'Posted financial records are immutable'; END;
$fn$;
DROP TRIGGER IF EXISTS "fin_journal_entries_immutable" ON public.fin_journal_entries;
CREATE TRIGGER "fin_journal_entries_immutable" BEFORE UPDATE OR DELETE ON public.fin_journal_entries
  FOR EACH ROW EXECUTE FUNCTION public.hsf_fin_reject_mutation();
DROP TRIGGER IF EXISTS "fin_journal_lines_immutable" ON public.fin_journal_lines;
CREATE TRIGGER "fin_journal_lines_immutable" BEFORE UPDATE OR DELETE ON public.fin_journal_lines
  FOR EACH ROW EXECUTE FUNCTION public.hsf_fin_reject_mutation();
DROP TRIGGER IF EXISTS "fin_audits_immutable" ON public.fin_audits;
CREATE TRIGGER "fin_audits_immutable" BEFORE UPDATE OR DELETE ON public.fin_audits
  FOR EACH ROW EXECUTE FUNCTION public.hsf_fin_reject_mutation();

REVOKE ALL ON TABLE public.fin_requisitions, public.fin_advances, public.fin_expenses,
  public.fin_vouchers, public.fin_journal_entries, public.fin_journal_lines,
  public.fin_audits, public.fin_idempotency, public.fin_releases FROM PUBLIC;

-- Relational integrity for the stored requisition scope: the trigger rejects a
-- unit/location pair that is not an active operational mapping, or a project
-- that differs from the location's project. COM keeps null-project semantics
-- because both sides are null.
CREATE OR REPLACE FUNCTION public.hsf_fin_validate_requisition_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE actual uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.operational_unit_locations m
     WHERE (m.organization_id, m.unit_id, m.location_id) =
           (NEW.organization_id, NEW.unit_id, NEW.location_id)
       AND m.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'Requisition scope is not an active operational unit/location';
  END IF;
  SELECT l.project_id INTO actual FROM public.locations l
    WHERE (l.organization_id, l.id) = (NEW.organization_id, NEW.location_id);
  IF actual IS DISTINCT FROM NEW.project_id THEN
    RAISE EXCEPTION 'Requisition project does not match the location project';
  END IF;
  RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS "fin_requisition_scope_guard" ON public.fin_requisitions;
CREATE TRIGGER "fin_requisition_scope_guard"
  BEFORE INSERT OR UPDATE ON public.fin_requisitions
  FOR EACH ROW EXECUTE FUNCTION public.hsf_fin_validate_requisition_scope();

DROP FUNCTION IF EXISTS public.hsf_fin_payload_sha256(text);
DROP FUNCTION IF EXISTS public.hsf_fin_claim(uuid,text,text,uuid,uuid,uuid,uuid,text,uuid);
CREATE OR REPLACE FUNCTION public.hsf_fin_payload_sha256(p_payload jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT encode(sha256(convert_to(COALESCE(p_payload,'{}'::jsonb)::text,'UTF8')),'hex')
$fn$;

-- Read-only replay validation. It never inserts, so a completed-state request
-- cannot manufacture an authorized replay by presenting an unrelated key.
CREATE OR REPLACE FUNCTION public.hsf_fin_claim_check(
  p_org uuid, p_action text, p_key text, p_actor uuid, p_unit uuid, p_location uuid,
  p_target uuid, p_payload jsonb
) RETURNS TABLE (found boolean, conflict boolean, result_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v record; v_hash text;
BEGIN
  v_hash := public.hsf_fin_payload_sha256(p_payload);
  SELECT i.result_id, i.actor_id, i.unit_id, i.location_id, i.target_id, i.payload_sha256
    INTO v FROM public.fin_idempotency i
   WHERE (i.organization_id,i.action,i.key) = (p_org,p_action,p_key)
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false, NULL::uuid; RETURN;
  END IF;
  IF v.actor_id IS DISTINCT FROM p_actor
     OR v.unit_id IS DISTINCT FROM p_unit
     OR v.location_id IS DISTINCT FROM p_location
     OR v.target_id IS DISTINCT FROM p_target
     OR v.payload_sha256 IS DISTINCT FROM v_hash THEN
    RETURN QUERY SELECT true, true, v.result_id; RETURN;
  END IF;
  RETURN QUERY SELECT true, false, v.result_id;
END;
$fn$;

-- Claim or replay an idempotency key. The row is bound to the actor, the exact
-- operational scope, the target and the canonical structured payload digest. A
-- conflicting reuse returns conflict=true and must be denied; a matching replay
-- returns the original result without repeating the financial effect.
CREATE OR REPLACE FUNCTION public.hsf_fin_claim(
  p_org uuid, p_action text, p_key text, p_actor uuid, p_unit uuid, p_location uuid,
  p_target uuid, p_payload jsonb, p_result uuid
) RETURNS TABLE (claimed boolean, conflict boolean, result_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v record; v_hash text;
BEGIN
  SELECT * INTO v FROM public.hsf_fin_claim_check(p_org,p_action,p_key,p_actor,p_unit,
    p_location,p_target,p_payload);
  IF v.found THEN
    RETURN QUERY SELECT false, v.conflict, v.result_id; RETURN;
  END IF;
  v_hash := public.hsf_fin_payload_sha256(p_payload);
  INSERT INTO public.fin_idempotency
    (organization_id,action,key,actor_id,unit_id,location_id,target_id,payload_sha256,result_id)
  VALUES (p_org,p_action,p_key,p_actor,p_unit,p_location,p_target,v_hash,p_result)
  ON CONFLICT (organization_id,action,key) DO NOTHING;
  IF FOUND THEN
    RETURN QUERY SELECT true, false, p_result; RETURN;
  END IF;
  SELECT * INTO v FROM public.hsf_fin_claim_check(p_org,p_action,p_key,p_actor,p_unit,
    p_location,p_target,p_payload);
  RETURN QUERY SELECT false, v.conflict, v.result_id;
END;
$fn$;

-- Final authorization freshness check at the protected decision boundary. The
-- account and durable session/completion rows are re-locked (already-held locks
-- are re-acquired) and the signed proof is re-validated after the caller has
-- taken the remaining blocking financial locks, including requisition locks.
CREATE OR REPLACE FUNCTION public.hsf_fin_recheck(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_org uuid, p_browser text, p_completion text, p_signed_at bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_healthy boolean;
BEGIN
  SELECT i.healthy INTO v_healthy
    FROM public.hsf_scoped_lock_identity(p_issuer, p_subject) i;
  IF v_healthy IS NOT TRUE THEN RETURN false; END IF;
  IF NOT public.hsf_scoped_lock_session(
       p_environment, p_issuer, p_subject, p_provider, p_org, p_browser, p_completion) THEN
    RETURN false;
  END IF;
  RETURN public.hsf_scoped_fresh(p_signed_at);
END;
$fn$;

-- Caller-bound finance authorization on the shared grant model. Requires the
-- independent finance release, a live session/completion, a fresh proof and one
-- exact-scope action grant. The account, session, release and grant locks are
-- taken before the proof and session eligibility are re-checked, so a
-- concurrent withdrawal or revocation that committed while this decision waited
-- is honoured. The release row is share-locked, so a concurrent disable
-- serializes against this authorization. Returns the authorized project so the
-- caller can reject a mismatch between the supplied and authorized project.
DROP FUNCTION IF EXISTS public.hsf_fin_authorize(text,text,text,text,uuid,text,text,bigint,uuid,uuid,uuid);
CREATE FUNCTION public.hsf_fin_authorize(
  p_environment text, p_permission text, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_org uuid, p_unit uuid, p_location uuid
) RETURNS TABLE (actor_id uuid, organization_id uuid, project_id uuid, reason text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_user uuid; v_org uuid; v_healthy boolean; v_unit uuid; v_location uuid;
        v_project uuid; ctx record;
BEGIN
  IF NOT public.hsf_com_environment_matches(p_environment, 'api') THEN
    RAISE EXCEPTION 'Finance environment unavailable';
  END IF;
  SELECT i.user_id, i.organization_id, i.healthy INTO v_user, v_org, v_healthy
    FROM public.hsf_scoped_lock_identity(p_issuer, p_subject) i;
  IF v_user IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, p_org, NULL::uuid, 'INVALID_IDENTITY'; RETURN;
  END IF;
  IF v_healthy IS NOT TRUE
     OR NOT public.hsf_scoped_lock_session(
          p_environment, p_issuer, p_subject, p_provider, v_org, p_browser, p_completion)
     OR NOT public.hsf_scoped_fresh(p_signed_at) THEN
    RETURN QUERY SELECT v_user, v_org, NULL::uuid, 'ACCESS_DENIED'; RETURN;
  END IF;
  SELECT r.unit_id, r.location_id INTO v_unit, v_location
    FROM public.fin_releases r
   WHERE (r.environment, r.organization_id, r.unit_id, r.location_id) =
         (p_environment, v_org, p_unit, p_location)
     AND r.state = 'TEST_APPROVED' AND r.activated_at IS NOT NULL
     AND r.activated_at <= clock_timestamp()
     AND EXISTS (SELECT 1 FROM public.operational_units ou
                  WHERE (ou.organization_id, ou.id) = (r.organization_id, r.unit_id)
                    AND ou.status = 'ACTIVE')
     AND EXISTS (SELECT 1 FROM public.locations l
                  WHERE (l.organization_id, l.id) = (r.organization_id, r.location_id)
                    AND l.status = 'ACTIVE')
   FOR SHARE OF r;
  IF v_unit IS NULL THEN
    RETURN QUERY SELECT v_user, v_org, NULL::uuid, 'RELEASE_DISABLED'; RETURN;
  END IF;
  SELECT l.project_id INTO v_project FROM public.locations l
    WHERE (l.organization_id, l.id) = (v_org, v_location);
  BEGIN
    SELECT g.user_id, g.organization_id INTO STRICT ctx
      FROM public.scoped_area_grants g
      JOIN public.permissions p ON p.id = g.permission_id
      JOIN public.roles r ON (r.organization_id, r.id) = (g.organization_id, g.role_id)
      JOIN public.user_roles ur ON (ur.user_id, ur.role_id) = (g.user_id, g.role_id)
      JOIN public.role_permissions rp ON (rp.role_id, rp.permission_id) = (g.role_id, g.permission_id)
     WHERE g.organization_id = v_org AND g.user_id = v_user AND p.code = p_permission
       AND g.unit_id = v_unit AND g.location_id = v_location
       AND g.project_id IS NOT DISTINCT FROM v_project
       AND g.status = 'ACTIVE' AND g.revoked_at IS NULL AND g.approved_by_id IS NOT NULL
       AND g.valid_from <= clock_timestamp()
       AND (g.valid_to IS NULL OR clock_timestamp() < g.valid_to)
       AND r.status = 'ACTIVE'
       AND ur.valid_from <= clock_timestamp()
       AND (ur.valid_to IS NULL OR clock_timestamp() < ur.valid_to)
     FOR SHARE OF g LIMIT 2;
  EXCEPTION WHEN NO_DATA_FOUND OR TOO_MANY_ROWS THEN ctx := NULL;
  END;
  IF ctx IS NULL THEN
    RETURN QUERY SELECT v_user, v_org, v_project, 'GRANT_DENIED'; RETURN;
  END IF;

  -- Re-check after any lock wait. The identity/session helpers re-acquire the
  -- already-held locks, so a withdrawal, revocation or stale proof committed
  -- during the wait is observed and denied.
  SELECT i.healthy INTO v_healthy
    FROM public.hsf_scoped_lock_identity(p_issuer, p_subject) i;
  IF v_healthy IS NOT TRUE
     OR NOT public.hsf_scoped_lock_session(
          p_environment, p_issuer, p_subject, p_provider, v_org, p_browser, p_completion)
     OR NOT public.hsf_scoped_fresh(p_signed_at) THEN
    RETURN QUERY SELECT v_user, v_org, v_project, 'ACCESS_DENIED'; RETURN;
  END IF;
  RETURN QUERY SELECT ctx.user_id, ctx.organization_id, v_project, 'AUTHORIZED';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.hsf_fin_audit(
  p_action text, p_decision text, p_reason text, p_correlation uuid,
  p_actor uuid, p_org uuid, p_requisition uuid
) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  INSERT INTO public.fin_audits
    (id,"timestamp",action,decision,reason,correlation_id,actor_id,organization_id,requisition_id)
  VALUES (gen_random_uuid(), clock_timestamp(), p_action, p_decision, p_reason,
          p_correlation, p_actor, p_org, p_requisition)
$fn$;

-- A NULL result probes for a completed replay before the workflow state check.
-- A non-NULL result reserves the key. Both paths can block, including on an
-- uncommitted unique-index entry. The exception block rolls back only this
-- reservation if eligibility expires, leaving the caller free to audit DENY.
CREATE OR REPLACE FUNCTION public.hsf_fin_guard_claim(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_browser text, p_completion text, p_signed_at bigint,
  p_org uuid, p_action text, p_key text, p_actor uuid, p_unit uuid, p_location uuid,
  p_target uuid, p_payload jsonb, p_result uuid DEFAULT NULL
) RETURNS TABLE (denial text, replayed boolean, result_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v record;
BEGIN
  IF p_result IS NULL THEN
    SELECT * INTO v FROM public.hsf_fin_claim_check(p_org,p_action,p_key,p_actor,
      p_unit,p_location,p_target,p_payload);
    replayed := v.found;
  ELSE
    SELECT * INTO v FROM public.hsf_fin_claim(p_org,p_action,p_key,p_actor,
      p_unit,p_location,p_target,p_payload,p_result);
    replayed := NOT v.claimed;
  END IF;
  IF public.hsf_fin_recheck(p_environment,p_issuer,p_subject,p_provider,p_org,
       p_browser,p_completion,p_signed_at) IS NOT TRUE THEN
    RAISE SQLSTATE 'HF001' USING MESSAGE = 'Finance authorization expired';
  END IF;
  IF v.conflict THEN denial := 'IDEMPOTENCY_CONFLICT'; END IF;
  result_id := v.result_id;
  RETURN NEXT;
EXCEPTION WHEN SQLSTATE 'HF001' THEN
  RETURN QUERY SELECT 'ACCESS_DENIED'::text, false, NULL::uuid;
END;
$fn$;
REVOKE ALL ON FUNCTION public.hsf_fin_guard_claim(text,text,text,uuid,text,text,bigint,
  uuid,text,text,uuid,uuid,uuid,uuid,jsonb,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.hsf_fin_create(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_key text, p_org uuid, p_project uuid, p_unit uuid, p_location uuid,
  p_reference text, p_purpose text, p_amount numeric
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE ctx record; v_id uuid; claim record;
BEGIN
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,'finance.requisition.create',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED' THEN
    PERFORM public.hsf_fin_audit('finance.requisition.create','DENY',ctx.reason,p_correlation,
      ctx.actor_id,ctx.organization_id,NULL);
    RETURN NULL;
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount,2) THEN
    RAISE EXCEPTION 'Invalid requisition amount';
  END IF;
  IF ctx.organization_id <> p_org THEN RAISE EXCEPTION 'Organization mismatch'; END IF;
  -- The caller-supplied project must equal the project authorized by the
  -- locked location scope. COM keeps its null-project semantics.
  IF p_project IS DISTINCT FROM ctx.project_id THEN
    PERFORM public.hsf_fin_audit('finance.requisition.create','DENY','SCOPE_MISMATCH',
      p_correlation,ctx.actor_id,ctx.organization_id,NULL);
    RETURN NULL;
  END IF;
  v_id := gen_random_uuid();
  IF NOT public.hsf_fin_recheck(p_environment,p_issuer,p_subject,p_provider,p_org,
       p_browser,p_completion,p_signed_at) THEN
    PERFORM public.hsf_fin_audit('finance.requisition.create','DENY','ACCESS_DENIED',
      p_correlation,ctx.actor_id,ctx.organization_id,NULL);
    RETURN NULL;
  END IF;
  SELECT * INTO claim FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    p_org,'req.create',p_key,ctx.actor_id,
    p_unit,p_location,NULL,
    jsonb_build_object('reference',p_reference,'purpose',p_purpose,
      'amount',(p_amount::numeric(14,2))), v_id);
  IF claim.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit('finance.requisition.create','DENY',claim.denial,
      p_correlation,ctx.actor_id,ctx.organization_id,NULL);
    RETURN NULL;
  END IF;
  IF claim.replayed THEN RETURN claim.result_id; END IF;
  INSERT INTO public.fin_requisitions
    (id,organization_id,project_id,unit_id,location_id,reference,purpose,amount,status,requested_by_id)
  VALUES (v_id,p_org,p_project,p_unit,p_location,p_reference,p_purpose,p_amount,'DRAFT',ctx.actor_id);
  PERFORM public.hsf_fin_audit('finance.requisition.create','ALLOW','AUTHORIZED',p_correlation,
    ctx.actor_id,p_org,v_id);
  RETURN v_id;
END;
$fn$;

-- Generic transition helper for the linear workflow actions. Identity, session,
-- release and grant locks are acquired before the requisition row, keeping the
-- accepted R5/P1-R lock order. Submission records the submitter; it never
-- overwrites the reviewer identity or timestamp.
CREATE OR REPLACE FUNCTION public.hsf_fin_transition(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_key text, p_requisition uuid, p_action text, p_permission text,
  p_from "FinRequisitionStatus", p_to "FinRequisitionStatus",
  p_actor_column text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE req record; ctx record; claim record; replay record;
BEGIN
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition;
  IF NOT FOUND THEN
    PERFORM public.hsf_fin_audit(p_action,'DENY','ACCESS_DENIED',p_correlation,NULL,NULL,p_requisition);
    RETURN false;
  END IF;
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,p_permission,
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,req.unit_id,req.location_id);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED' THEN
    PERFORM public.hsf_fin_audit(p_action,'DENY',ctx.reason,p_correlation,
      ctx.actor_id,req.organization_id,p_requisition);
    RETURN false;
  END IF;
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition FOR UPDATE;
  IF NOT FOUND
     OR ctx.organization_id <> req.organization_id
     OR ctx.project_id IS DISTINCT FROM req.project_id THEN
    PERFORM public.hsf_fin_audit(p_action,'DENY','SCOPE_MISMATCH',p_correlation,
      ctx.actor_id,req.organization_id,p_requisition);
    RETURN false;
  END IF;
  -- Full replay validation at the protected boundary. A completed state cannot
  -- be used to bypass the actor, scope, target and payload binding.
  SELECT * INTO replay FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,p_action,p_key,
    ctx.actor_id,req.unit_id,req.location_id,req.id,
    jsonb_build_object('operation',p_action));
  IF replay.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit(p_action,'DENY',replay.denial,p_correlation,
      ctx.actor_id,req.organization_id,p_requisition);
    RETURN false;
  END IF;
  IF replay.replayed THEN RETURN true; END IF;
  IF req.status <> p_from THEN
    PERFORM public.hsf_fin_audit(p_action,'DENY','INVALID_STATE',p_correlation,
      ctx.actor_id,req.organization_id,p_requisition);
    RETURN false;
  END IF;
  IF p_actor_column <> 'submitted' AND req.requested_by_id = ctx.actor_id AND p_action IN
     ('finance.requisition.review','finance.requisition.approve',
      'finance.expense.verify','finance.voucher.post','finance.requisition.reverse') THEN
    PERFORM public.hsf_fin_audit(p_action,'DENY','SELF_APPROVAL',p_correlation,
      ctx.actor_id,req.organization_id,p_requisition);
    RETURN false;
  END IF;
  IF NOT public.hsf_fin_recheck(p_environment,p_issuer,p_subject,p_provider,
       req.organization_id,p_browser,p_completion,p_signed_at) THEN
    PERFORM public.hsf_fin_audit(p_action,'DENY','ACCESS_DENIED',p_correlation,
      ctx.actor_id,req.organization_id,p_requisition);
    RETURN false;
  END IF;
  SELECT * INTO claim FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,p_action,p_key,ctx.actor_id,
    req.unit_id,req.location_id,req.id,
    jsonb_build_object('operation',p_action),req.id);
  IF claim.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit(p_action,'DENY',claim.denial,p_correlation,
      ctx.actor_id,req.organization_id,p_requisition);
    RETURN false;
  END IF;
  IF claim.replayed THEN RETURN true; END IF;
  IF p_actor_column = 'submitted' THEN
    UPDATE public.fin_requisitions SET status=p_to, submitted_by_id=ctx.actor_id,
      submitted_at=clock_timestamp(), updated_at=clock_timestamp() WHERE id=p_requisition;
  ELSIF p_actor_column = 'reviewed' THEN
    UPDATE public.fin_requisitions SET status=p_to, reviewed_by_id=ctx.actor_id,
      reviewed_at=clock_timestamp(), updated_at=clock_timestamp() WHERE id=p_requisition;
  ELSE
    UPDATE public.fin_requisitions SET status=p_to, approved_by_id=ctx.actor_id,
      approved_at=clock_timestamp(), updated_at=clock_timestamp() WHERE id=p_requisition;
  END IF;
  PERFORM public.hsf_fin_audit(p_action,'ALLOW','AUTHORIZED',p_correlation,
    ctx.actor_id,req.organization_id,p_requisition);
  RETURN true;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.hsf_fin_submit(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_key text, p_requisition uuid
) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT public.hsf_fin_transition(p_environment,p_correlation,p_issuer,p_subject,p_provider,
    p_browser,p_completion,p_signed_at,p_key,p_requisition,'finance.requisition.submit',
    'finance.requisition.submit','DRAFT','SUBMITTED','submitted')
$fn$;

CREATE OR REPLACE FUNCTION public.hsf_fin_review(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_key text, p_requisition uuid
) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT public.hsf_fin_transition(p_environment,p_correlation,p_issuer,p_subject,p_provider,
    p_browser,p_completion,p_signed_at,p_key,p_requisition,'finance.requisition.review',
    'finance.requisition.review','SUBMITTED','REVIEWED','reviewed')
$fn$;

CREATE OR REPLACE FUNCTION public.hsf_fin_approve(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_key text, p_requisition uuid
) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT public.hsf_fin_transition(p_environment,p_correlation,p_issuer,p_subject,p_provider,
    p_browser,p_completion,p_signed_at,p_key,p_requisition,'finance.requisition.approve',
    'finance.requisition.approve','REVIEWED','APPROVED','approved')
$fn$;

-- Advance disbursement: Dr ADVANCE, Cr CASH. Cash leaves only here.
CREATE OR REPLACE FUNCTION public.hsf_fin_pay(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_key text, p_requisition uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE req record; ctx record; entry uuid; claim record; replay record;
BEGIN
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition;
  IF NOT FOUND THEN
    PERFORM public.hsf_fin_audit('finance.requisition.pay','DENY','ACCESS_DENIED',p_correlation,NULL,NULL,p_requisition);
    RETURN false;
  END IF;
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,'finance.requisition.disburse',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,req.organization_id,req.unit_id,req.location_id);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED'
     OR ctx.organization_id <> req.organization_id
     OR ctx.project_id IS DISTINCT FROM req.project_id THEN
    PERFORM public.hsf_fin_audit('finance.requisition.pay','DENY',
      CASE WHEN ctx.reason = 'AUTHORIZED' THEN 'SCOPE_MISMATCH' ELSE ctx.reason END,
      p_correlation,ctx.actor_id,req.organization_id,p_requisition);
    RETURN false;
  END IF;
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition FOR UPDATE;
  SELECT * INTO replay FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,'finance.requisition.pay',
    p_key,ctx.actor_id,req.unit_id,req.location_id,req.id,
    jsonb_build_object('operation','finance.requisition.pay'));
  IF replay.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit('finance.requisition.pay','DENY',replay.denial,p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF replay.replayed THEN RETURN true; END IF;
  IF req.status <> 'APPROVED' THEN
    PERFORM public.hsf_fin_audit('finance.requisition.pay','DENY','INVALID_STATE',p_correlation,ctx.actor_id,req.organization_id,p_requisition);
    RETURN false;
  END IF;
  IF req.requested_by_id = ctx.actor_id THEN
    PERFORM public.hsf_fin_audit('finance.requisition.pay','DENY','SELF_APPROVAL',p_correlation,ctx.actor_id,req.organization_id,p_requisition);
    RETURN false;
  END IF;
  IF NOT public.hsf_fin_recheck(p_environment,p_issuer,p_subject,p_provider,
       req.organization_id,p_browser,p_completion,p_signed_at) THEN
    PERFORM public.hsf_fin_audit('finance.requisition.pay','DENY','ACCESS_DENIED',p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  SELECT * INTO claim FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,'finance.requisition.pay',p_key,
    ctx.actor_id,req.unit_id,req.location_id,req.id,
    jsonb_build_object('operation','finance.requisition.pay'),req.id);
  IF claim.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit('finance.requisition.pay','DENY',claim.denial,p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF claim.replayed THEN RETURN true; END IF;
  entry := gen_random_uuid();
  INSERT INTO public.fin_journal_entries(id,organization_id,requisition_id,kind,memo,posted_by_id)
    VALUES (entry,req.organization_id,req.id,'ADVANCE','Synthetic advance disbursement',ctx.actor_id);
  INSERT INTO public.fin_journal_lines(id,entry_id,account_code,debit,credit) VALUES
    (gen_random_uuid(),entry,'ADVANCE-2000',req.amount,0),
    (gen_random_uuid(),entry,'CASH-1000',0,req.amount);
  INSERT INTO public.fin_advances(id,requisition_id,amount,paid_by_id,journal_entry_id)
    VALUES (gen_random_uuid(),req.id,req.amount,ctx.actor_id,entry);
  UPDATE public.fin_requisitions SET status='ADVANCE_PAID', updated_at=clock_timestamp() WHERE id=req.id;
  PERFORM public.hsf_fin_audit('finance.requisition.pay','ALLOW','AUTHORIZED',p_correlation,ctx.actor_id,req.organization_id,req.id);
  RETURN true;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.hsf_fin_expense(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_key text, p_requisition uuid, p_amount numeric, p_evidence text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE req record; ctx record; adv numeric; claim record; replay record;
BEGIN
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,'finance.expense.submit',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,req.organization_id,req.unit_id,req.location_id);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED'
     OR ctx.organization_id <> req.organization_id
     OR ctx.project_id IS DISTINCT FROM req.project_id THEN
    PERFORM public.hsf_fin_audit('finance.expense.submit','DENY',
      CASE WHEN ctx.reason = 'AUTHORIZED' THEN 'SCOPE_MISMATCH' ELSE ctx.reason END,
      p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition FOR UPDATE;
  SELECT * INTO replay FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,'finance.expense.submit',
    p_key,ctx.actor_id,req.unit_id,req.location_id,req.id,
    jsonb_build_object('amount',(p_amount::numeric(14,2)),'evidence',p_evidence));
  IF replay.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit('finance.expense.submit','DENY',replay.denial,p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF replay.replayed THEN RETURN true; END IF;
  IF req.status <> 'ADVANCE_PAID' THEN
    PERFORM public.hsf_fin_audit('finance.expense.submit','DENY','INVALID_STATE',p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount,2) OR p_evidence IS NULL OR p_evidence='' THEN
    RAISE EXCEPTION 'Invalid expense';
  END IF;
  SELECT amount INTO adv FROM public.fin_advances WHERE requisition_id=req.id;
  IF p_amount > adv THEN
    PERFORM public.hsf_fin_audit('finance.expense.submit','DENY','OVERSETTLE',p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF NOT public.hsf_fin_recheck(p_environment,p_issuer,p_subject,p_provider,
       req.organization_id,p_browser,p_completion,p_signed_at) THEN
    PERFORM public.hsf_fin_audit('finance.expense.submit','DENY','ACCESS_DENIED',p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  SELECT * INTO claim FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,'finance.expense.submit',p_key,
    ctx.actor_id,req.unit_id,req.location_id,req.id,
    jsonb_build_object('amount',(p_amount::numeric(14,2)),'evidence',p_evidence), req.id);
  IF claim.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit('finance.expense.submit','DENY',claim.denial,p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF claim.replayed THEN RETURN true; END IF;
  INSERT INTO public.fin_expenses(id,requisition_id,amount,evidence_ref,submitted_by_id,submitted_at)
    VALUES (gen_random_uuid(),req.id,p_amount,p_evidence,ctx.actor_id,clock_timestamp());
  UPDATE public.fin_requisitions SET status='EXPENSE_SUBMITTED', updated_at=clock_timestamp() WHERE id=req.id;
  PERFORM public.hsf_fin_audit('finance.expense.submit','ALLOW','AUTHORIZED',p_correlation,ctx.actor_id,req.organization_id,req.id);
  RETURN true;
END;
$fn$;

-- Verification separates the actual expense submitter from the requisition
-- requester: neither may verify the expense.
CREATE OR REPLACE FUNCTION public.hsf_fin_verify(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_key text, p_requisition uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE req record; ctx record; exp record; claim record; replay record;
BEGIN
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,'finance.expense.verify',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,req.organization_id,req.unit_id,req.location_id);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED'
     OR ctx.organization_id <> req.organization_id
     OR ctx.project_id IS DISTINCT FROM req.project_id THEN
    PERFORM public.hsf_fin_audit('finance.expense.verify','DENY',
      CASE WHEN ctx.reason = 'AUTHORIZED' THEN 'SCOPE_MISMATCH' ELSE ctx.reason END,
      p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition FOR UPDATE;
  SELECT * INTO exp FROM public.fin_expenses WHERE requisition_id=req.id FOR UPDATE;
  SELECT * INTO replay FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,'finance.expense.verify',
    p_key,ctx.actor_id,req.unit_id,req.location_id,req.id,
    jsonb_build_object('operation','finance.expense.verify'));
  IF replay.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit('finance.expense.verify','DENY',replay.denial,p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF replay.replayed THEN RETURN true; END IF;
  IF req.status <> 'EXPENSE_SUBMITTED'
     OR req.requested_by_id = ctx.actor_id
     OR exp.submitted_by_id = ctx.actor_id THEN
    PERFORM public.hsf_fin_audit('finance.expense.verify','DENY',
      CASE WHEN req.requested_by_id = ctx.actor_id OR exp.submitted_by_id = ctx.actor_id
           THEN 'SELF_APPROVAL' ELSE 'INVALID_STATE' END,
      p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF NOT public.hsf_fin_recheck(p_environment,p_issuer,p_subject,p_provider,
       req.organization_id,p_browser,p_completion,p_signed_at) THEN
    PERFORM public.hsf_fin_audit('finance.expense.verify','DENY','ACCESS_DENIED',p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  SELECT * INTO claim FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,'finance.expense.verify',p_key,
    ctx.actor_id,req.unit_id,req.location_id,req.id,
    jsonb_build_object('operation','finance.expense.verify'),req.id);
  IF claim.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit('finance.expense.verify','DENY',claim.denial,p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF claim.replayed THEN RETURN true; END IF;
  UPDATE public.fin_expenses SET verified_by_id=ctx.actor_id, verified_at=clock_timestamp()
    WHERE requisition_id=req.id;
  UPDATE public.fin_requisitions SET status='EXPENSE_VERIFIED', updated_at=clock_timestamp() WHERE id=req.id;
  PERFORM public.hsf_fin_audit('finance.expense.verify','ALLOW','AUTHORIZED',p_correlation,ctx.actor_id,req.organization_id,req.id);
  RETURN true;
END;
$fn$;

-- Voucher posting: Dr EXPENSE, Cr ADVANCE. No cash movement, so the advance
-- settlement never creates a second cash outflow.
CREATE OR REPLACE FUNCTION public.hsf_fin_post(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_key text, p_requisition uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE req record; ctx record; exp record; entry uuid; claim record; replay record;
BEGIN
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,'finance.voucher.post',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,req.organization_id,req.unit_id,req.location_id);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED'
     OR ctx.organization_id <> req.organization_id
     OR ctx.project_id IS DISTINCT FROM req.project_id THEN
    PERFORM public.hsf_fin_audit('finance.voucher.post','DENY',
      CASE WHEN ctx.reason = 'AUTHORIZED' THEN 'SCOPE_MISMATCH' ELSE ctx.reason END,
      p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition FOR UPDATE;
  SELECT * INTO replay FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,'finance.voucher.post',
    p_key,ctx.actor_id,req.unit_id,req.location_id,req.id,
    jsonb_build_object('operation','finance.voucher.post'));
  IF replay.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit('finance.voucher.post','DENY',replay.denial,p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF replay.replayed THEN RETURN true; END IF;
  IF req.status <> 'EXPENSE_VERIFIED' OR req.requested_by_id = ctx.actor_id THEN
    PERFORM public.hsf_fin_audit('finance.voucher.post','DENY',
      CASE WHEN req.requested_by_id = ctx.actor_id THEN 'SELF_APPROVAL' ELSE 'INVALID_STATE' END,
      p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF NOT public.hsf_fin_recheck(p_environment,p_issuer,p_subject,p_provider,
       req.organization_id,p_browser,p_completion,p_signed_at) THEN
    PERFORM public.hsf_fin_audit('finance.voucher.post','DENY','ACCESS_DENIED',p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  SELECT * INTO claim FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,'finance.voucher.post',p_key,
    ctx.actor_id,req.unit_id,req.location_id,req.id,
    jsonb_build_object('operation','finance.voucher.post'),req.id);
  IF claim.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit('finance.voucher.post','DENY',claim.denial,p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF claim.replayed THEN RETURN true; END IF;
  SELECT * INTO exp FROM public.fin_expenses WHERE requisition_id=req.id;
  entry := gen_random_uuid();
  INSERT INTO public.fin_journal_entries(id,organization_id,requisition_id,kind,memo,posted_by_id)
    VALUES (entry,req.organization_id,req.id,'EXPENSE','Synthetic expense voucher',ctx.actor_id);
  INSERT INTO public.fin_journal_lines(id,entry_id,account_code,debit,credit) VALUES
    (gen_random_uuid(),entry,'EXPENSE-5000',exp.amount,0),
    (gen_random_uuid(),entry,'ADVANCE-2000',0,exp.amount);
  INSERT INTO public.fin_vouchers(id,requisition_id,amount,posted_by_id,journal_entry_id)
    VALUES (gen_random_uuid(),req.id,exp.amount,ctx.actor_id,entry);
  UPDATE public.fin_requisitions SET status='POSTED', updated_at=clock_timestamp() WHERE id=req.id;
  PERFORM public.hsf_fin_audit('finance.voucher.post','ALLOW','AUTHORIZED',p_correlation,ctx.actor_id,req.organization_id,req.id);
  RETURN true;
END;
$fn$;

-- Controlled reversal of the posted expense voucher. Only a compensating entry
-- is written; the posted voucher and its journal remain immutable. An advance
-- reversal or a cash refund is a separate operation and is not implied here.
CREATE OR REPLACE FUNCTION public.hsf_fin_reverse(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_key text, p_requisition uuid, p_reason text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE req record; ctx record; src record; entry uuid; claim record; replay record;
BEGIN
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,'finance.requisition.reverse',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,req.organization_id,req.unit_id,req.location_id);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED'
     OR ctx.organization_id <> req.organization_id
     OR ctx.project_id IS DISTINCT FROM req.project_id THEN
    PERFORM public.hsf_fin_audit('finance.requisition.reverse','DENY',
      CASE WHEN ctx.reason = 'AUTHORIZED' THEN 'SCOPE_MISMATCH' ELSE ctx.reason END,
      p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  SELECT * INTO req FROM public.fin_requisitions WHERE id=p_requisition FOR UPDATE;
  SELECT * INTO replay FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,'finance.requisition.reverse',
    p_key,ctx.actor_id,req.unit_id,req.location_id,req.id,
    jsonb_build_object('reason',COALESCE(p_reason,'')));
  IF replay.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit('finance.requisition.reverse','DENY',replay.denial,p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF replay.replayed THEN RETURN true; END IF;
  IF req.status <> 'POSTED' OR req.requested_by_id = ctx.actor_id THEN
    PERFORM public.hsf_fin_audit('finance.requisition.reverse','DENY',
      CASE WHEN req.requested_by_id = ctx.actor_id THEN 'SELF_APPROVAL' ELSE 'INVALID_STATE' END,
      p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  SELECT je.* INTO src FROM public.fin_journal_entries je
    JOIN public.fin_vouchers v ON v.journal_entry_id = je.id
   WHERE je.requisition_id = req.id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT public.hsf_fin_recheck(p_environment,p_issuer,p_subject,p_provider,
       req.organization_id,p_browser,p_completion,p_signed_at) THEN
    PERFORM public.hsf_fin_audit('finance.requisition.reverse','DENY','ACCESS_DENIED',p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  SELECT * INTO claim FROM public.hsf_fin_guard_claim(
    p_environment,p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,'finance.requisition.reverse',p_key,
    ctx.actor_id,req.unit_id,req.location_id,req.id,
    jsonb_build_object('reason',COALESCE(p_reason,'')),req.id);
  IF claim.denial IS NOT NULL THEN
    PERFORM public.hsf_fin_audit('finance.requisition.reverse','DENY',claim.denial,p_correlation,ctx.actor_id,req.organization_id,req.id);
    RETURN false;
  END IF;
  IF claim.replayed THEN RETURN true; END IF;
  entry := gen_random_uuid();
  INSERT INTO public.fin_journal_entries(id,organization_id,requisition_id,kind,memo,posted_by_id,reverses_id)
    VALUES (entry,req.organization_id,req.id,'REVERSAL','Synthetic controlled reversal',ctx.actor_id,src.id);
  INSERT INTO public.fin_journal_lines(id,entry_id,account_code,debit,credit)
    SELECT gen_random_uuid(), entry, l.account_code, l.credit, l.debit
      FROM public.fin_journal_lines l WHERE l.entry_id = src.id;
  UPDATE public.fin_requisitions SET status='REVERSED', updated_at=clock_timestamp() WHERE id=req.id;
  PERFORM public.hsf_fin_audit('finance.requisition.reverse','ALLOW','AUTHORIZED',p_correlation,ctx.actor_id,req.organization_id,req.id);
  RETURN true;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.hsf_fin_requisition(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_browser text, p_completion text, p_signed_at bigint, p_requisition uuid
) RETURNS TABLE (
  id uuid, reference text, purpose text, amount numeric, status text,
  organization_id uuid, project_id uuid, unit_id uuid, location_id uuid
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE req record; ctx record;
BEGIN
  SELECT * INTO req FROM public.fin_requisitions r WHERE r.id = p_requisition;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,'finance.requisition.read',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,
    req.organization_id,req.unit_id,req.location_id);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED' THEN RETURN; END IF;
  IF ctx.organization_id IS DISTINCT FROM req.organization_id
     OR ctx.project_id IS DISTINCT FROM req.project_id THEN RETURN; END IF;
  RETURN QUERY SELECT req.id,req.reference,req.purpose,req.amount,req.status::text,
    req.organization_id,req.project_id,req.unit_id,req.location_id;
END;
$fn$;

-- Cashbook and dashboard. Recognized expense, outstanding advance and net cash
-- are derived from net journal movements (debit minus credit), so a compensating
-- reversal restores the advance and reduces recognized expenditure without a
-- second cash outflow. Cashbook receipts and payments stay gross and
-- non-negative; a cash refund would appear as a separate cash debit.
CREATE OR REPLACE FUNCTION public.hsf_fin_cashbook(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_browser text, p_completion text, p_signed_at bigint,
  p_org uuid, p_unit uuid, p_location uuid
) RETURNS TABLE (
  requisition_id uuid, reference text, cash_out numeric, cash_in numeric,
  expense_total numeric, advance_total numeric, outstanding numeric
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE ctx record;
BEGIN
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,'finance.cashbook.read',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED' THEN RETURN; END IF;
  RETURN QUERY
    SELECT r.id, r.reference,
      COALESCE((SELECT sum(l.credit) FROM public.fin_journal_lines l
                 JOIN public.fin_journal_entries e ON e.id=l.entry_id
                WHERE e.requisition_id=r.id AND l.account_code='CASH-1000'),0),
      COALESCE((SELECT sum(l.debit) FROM public.fin_journal_lines l
                 JOIN public.fin_journal_entries e ON e.id=l.entry_id
                WHERE e.requisition_id=r.id AND l.account_code='CASH-1000'),0),
      COALESCE((SELECT sum(l.debit - l.credit) FROM public.fin_journal_lines l
                 JOIN public.fin_journal_entries e ON e.id=l.entry_id
                WHERE e.requisition_id=r.id AND l.account_code='EXPENSE-5000'),0),
      COALESCE((SELECT a.amount FROM public.fin_advances a WHERE a.requisition_id=r.id),0),
      COALESCE((SELECT a.amount FROM public.fin_advances a WHERE a.requisition_id=r.id),0)
        - COALESCE((SELECT sum(l.debit - l.credit) FROM public.fin_journal_lines l
                     JOIN public.fin_journal_entries e ON e.id=l.entry_id
                    WHERE e.requisition_id=r.id AND l.account_code='EXPENSE-5000'),0)
      FROM public.fin_requisitions r
     WHERE r.organization_id=p_org AND r.unit_id=p_unit AND r.location_id=p_location
       AND r.project_id IS NOT DISTINCT FROM ctx.project_id
     ORDER BY r.created_at;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.hsf_fin_dashboard(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_browser text, p_completion text, p_signed_at bigint,
  p_org uuid, p_unit uuid, p_location uuid
) RETURNS TABLE (
  requisition_amount numeric, advance_paid numeric, verified_expense numeric,
  outstanding_advance numeric, net_cash_outflow numeric
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE ctx record;
BEGIN
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,'finance.dashboard.read',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED' THEN RETURN; END IF;
  RETURN QUERY
    SELECT
      COALESCE((SELECT sum(r.amount) FROM public.fin_requisitions r
                 WHERE r.organization_id=p_org AND r.unit_id=p_unit AND r.location_id=p_location
                   AND r.project_id IS NOT DISTINCT FROM ctx.project_id),0),
      COALESCE((SELECT sum(a.amount) FROM public.fin_advances a
                 JOIN public.fin_requisitions r ON r.id=a.requisition_id
                WHERE r.organization_id=p_org AND r.unit_id=p_unit AND r.location_id=p_location
                  AND r.project_id IS NOT DISTINCT FROM ctx.project_id),0),
      COALESCE((SELECT sum(l.debit - l.credit) FROM public.fin_journal_lines l
                 JOIN public.fin_journal_entries e ON e.id=l.entry_id
                 JOIN public.fin_requisitions r ON r.id=e.requisition_id
                WHERE r.organization_id=p_org AND r.unit_id=p_unit AND r.location_id=p_location
                  AND r.project_id IS NOT DISTINCT FROM ctx.project_id
                  AND l.account_code='EXPENSE-5000'),0),
      COALESCE((SELECT sum(a.amount) FROM public.fin_advances a
                 JOIN public.fin_requisitions r ON r.id=a.requisition_id
                WHERE r.organization_id=p_org AND r.unit_id=p_unit AND r.location_id=p_location
                  AND r.project_id IS NOT DISTINCT FROM ctx.project_id),0)
        - COALESCE((SELECT sum(l.debit - l.credit) FROM public.fin_journal_lines l
                     JOIN public.fin_journal_entries e ON e.id=l.entry_id
                     JOIN public.fin_requisitions r ON r.id=e.requisition_id
                    WHERE r.organization_id=p_org AND r.unit_id=p_unit AND r.location_id=p_location
                      AND r.project_id IS NOT DISTINCT FROM ctx.project_id
                      AND l.account_code='EXPENSE-5000'),0),
      COALESCE((SELECT sum(l.credit)-sum(l.debit) FROM public.fin_journal_lines l
                 JOIN public.fin_journal_entries e ON e.id=l.entry_id
                 JOIN public.fin_requisitions r ON r.id=e.requisition_id
                WHERE r.organization_id=p_org AND r.unit_id=p_unit AND r.location_id=p_location
                  AND r.project_id IS NOT DISTINCT FROM ctx.project_id
                  AND l.account_code='CASH-1000'),0);
END;
$fn$;

REVOKE ALL ON FUNCTION public.hsf_fin_assert_balanced() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_reject_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_validate_requisition_scope() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_payload_sha256(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_claim_check(uuid,text,text,uuid,uuid,uuid,uuid,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_claim(uuid,text,text,uuid,uuid,uuid,uuid,jsonb,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_recheck(text,text,text,uuid,uuid,text,text,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_authorize(text,text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_audit(text,text,text,uuid,uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_transition(text,uuid,text,text,uuid,text,text,bigint,text,uuid,text,text,"FinRequisitionStatus","FinRequisitionStatus",text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_create(text,uuid,text,text,uuid,text,text,bigint,text,uuid,uuid,uuid,uuid,text,text,numeric) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_submit(text,uuid,text,text,uuid,text,text,bigint,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_review(text,uuid,text,text,uuid,text,text,bigint,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_approve(text,uuid,text,text,uuid,text,text,bigint,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_pay(text,uuid,text,text,uuid,text,text,bigint,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_expense(text,uuid,text,text,uuid,text,text,bigint,text,uuid,numeric,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_verify(text,uuid,text,text,uuid,text,text,bigint,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_post(text,uuid,text,text,uuid,text,text,bigint,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_reverse(text,uuid,text,text,uuid,text,text,bigint,text,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_requisition(text,text,text,uuid,text,text,bigint,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_cashbook(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_dashboard(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) FROM PUBLIC;

COMMIT;
```

## Runtime privilege template

```text
GRANT EXECUTE ON FUNCTION public.hsf_fin_create(text,uuid,text,text,uuid,text,text,bigint,text,uuid,uuid,uuid,uuid,text,text,numeric) TO fin_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_fin_submit(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO fin_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_fin_review(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO fin_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_fin_approve(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO fin_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_fin_pay(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO fin_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_fin_expense(text,uuid,text,text,uuid,text,text,bigint,text,uuid,numeric,text) TO fin_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_fin_verify(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO fin_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_fin_post(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO fin_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_fin_reverse(text,uuid,text,text,uuid,text,text,bigint,text,uuid,text) TO fin_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_fin_requisition(text,text,text,uuid,text,text,bigint,uuid) TO fin_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_fin_cashbook(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO fin_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_fin_dashboard(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO fin_runtime;
```

## Controls

All actions run in the caller's transaction and take the accepted R5/P1-R lock
order: account/identity, session/completion, release (`FOR SHARE`), grant
(`FOR SHARE`), then the requisition or expense row. Identity, session and proof
freshness are re-checked after every lock wait, so a concurrent withdrawal,
revocation or stale proof is denied. The release row is share-locked, so a
concurrent disable cannot commit while an authorization is in flight.

Caller-supplied organization and project must equal the authorized locked scope;
a mismatch is denied with `SCOPE_MISMATCH` and audited. COM keeps its
null-project semantics.

Submission records the submitter in `submitted_by_id/submitted_at` and never
writes the reviewer or approver columns. Verification rejects both the
requisition requester and the actual expense submitter.

Idempotency is bound to the authorized actor, exact scope, operation, target and
canonical payload digest. A matching replay returns the original result; a
conflicting reuse is denied with `IDEMPOTENCY_CONFLICT` and audited. The
requisition row lock plus the unique journal-kind index and the unique
`reverses_id` index prevent a second posting or reversal.

Journal balance is asserted by a deferred constraint trigger. Posted entries and
audit rows reject update and delete; correction is a compensating entry. Cash
moves only at advance disbursement. Recognized expense, outstanding advance and
cash balances are derived from net journal movements, so reversing the expense
voucher restores the advance (10,000 outstanding) and reduces recognized expense
to zero without a second cash outflow. An advance reversal or a cash refund is a
separate operation and is never inferred from an expense reversal.

## Synthetic fixtures (harness)

The acceptance harness provisions synthetic permissions `finance.requisition.*`
(create, submit, review, approve, disburse, read), `finance.expense.*`
(submit, verify), `finance.voucher.post`, `finance.requisition.reverse`,
`finance.cashbook.read`, `finance.dashboard.read`, synthetic roles, and
`TEST_APPROVED` rows in `scoped_area_releases` at
`/api/v1/pilot/finance` for each area. Account codes `CASH-1000`,
`ADVANCE-2000`, `EXPENSE-5000` are synthetic labels, not an HSF chart of
accounts.
