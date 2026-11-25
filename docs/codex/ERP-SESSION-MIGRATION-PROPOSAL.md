# Proposed ERP functional session migration

**Status:** Applied only to disposable local clusters. G1-I4B-DB-R2
passed Prisma catalog parity, all 44 legacy cases and 40 functional
session checks on PostgreSQL 17.12. Hosted migration and role acceptance
require separate approval. See the [regression runbook](COM-POSTGRES-REGRESSION.md).
Generate and review the schema delta
offline against `3cef3df82231f32f3774afaba2b13ad0d0ad3ce8`.
The existing [COM baseline delta](COM-PROFILE-MIGRATION-PROPOSAL.md)
must precede this proposal in any separately authorized disposable database.
Use a reviewed migration owner and confirm the namespace is `public`.
The schema models the registry. The SQL below adds its procedural and
privilege guards. This proposal leaves existing COM release and
audit protections in place.

```sql
BEGIN;
SET LOCAL search_path = public, pg_catalog;


-- CreateEnum
CREATE TYPE "ErpSessionRevocation" AS ENUM ('LOGOUT', 'ACCOUNT_WITHDRAWAL');

-- CreateTable
CREATE TABLE "erp_sessions" (
    "id" UUID NOT NULL,
    "issuer" TEXT NOT NULL,
    "provider_session_id" UUID NOT NULL,
    "external_identity_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "authentication_flow_id" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "last_activity_at" TIMESTAMPTZ(6) NOT NULL,
    "last_activity_proof_at" BIGINT,
    "revoked_at" TIMESTAMPTZ(6),
    "revocation_reason" "ErpSessionRevocation",

    CONSTRAINT "erp_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "erp_sessions_authentication_flow_id_key" ON "erp_sessions"("authentication_flow_id");

-- CreateIndex
CREATE INDEX "erp_sessions_external_identity_id_revoked_at_idx" ON "erp_sessions"("external_identity_id", "revoked_at");

-- CreateIndex
CREATE UNIQUE INDEX "erp_sessions_issuer_provider_session_id_key" ON "erp_sessions"("issuer", "provider_session_id");

-- CreateIndex
CREATE UNIQUE INDEX "external_identities_id_issuer_org_key" ON "external_identities"("id", "issuer", "organization_id");

-- AddForeignKey
ALTER TABLE "erp_sessions" ADD CONSTRAINT "erp_sessions_identity_scope_fkey" FOREIGN KEY ("external_identity_id", "issuer", "organization_id") REFERENCES "external_identities"("id", "issuer", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE public.erp_sessions ADD CONSTRAINT erp_session_times_check CHECK (
  isfinite(issued_at) AND isfinite(expires_at) AND isfinite(last_activity_at)
  AND expires_at = issued_at + interval '8 hours'
  AND last_activity_at >= issued_at AND last_activity_at < expires_at
  AND (last_activity_proof_at IS NULL OR last_activity_proof_at > 0)
  AND ((revoked_at IS NULL) = (revocation_reason IS NULL))
  AND (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at >= last_activity_at))
);

CREATE FUNCTION public.hsf_guard_erp_session() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'ERP sessions preserve replay history';
  END IF;
  IF ROW(NEW.id, NEW.issuer, NEW.provider_session_id, NEW.external_identity_id,
         NEW.organization_id, NEW.authentication_flow_id, NEW.issued_at, NEW.expires_at)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.issuer, OLD.provider_session_id, OLD.external_identity_id,
         OLD.organization_id, OLD.authentication_flow_id, OLD.issued_at, OLD.expires_at)
     OR (OLD.revoked_at IS NOT NULL AND NEW IS DISTINCT FROM OLD)
     OR NEW.last_activity_at < OLD.last_activity_at
     OR (OLD.last_activity_proof_at IS NOT NULL AND
         (NEW.last_activity_proof_at IS NULL OR NEW.last_activity_proof_at < OLD.last_activity_proof_at))
  THEN
    RAISE EXCEPTION 'Invalid ERP session transition';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER erp_session_protect_row BEFORE UPDATE OR DELETE ON public.erp_sessions
FOR EACH ROW EXECUTE FUNCTION public.hsf_guard_erp_session();
CREATE TRIGGER erp_session_protect_table BEFORE TRUNCATE ON public.erp_sessions
FOR EACH STATEMENT EXECUTE FUNCTION public.hsf_guard_erp_session();

CREATE FUNCTION public.hsf_eligible_erp_identity(p_issuer text, p_subject text, p_org uuid)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT e.id
    FROM public.external_identities e
    JOIN public.users u ON (u.id, u.organization_id) = (e.user_id, e.organization_id)
    JOIN public.organizations o ON o.id = e.organization_id
   WHERE (e.issuer, e.subject, e.organization_id) = (p_issuer, p_subject, p_org)
     AND e.revoked_at IS NULL AND u.status = 'ACTIVE' AND o.status = 'ACTIVE'
   FOR SHARE OF u, e, o
$fn$;

CREATE FUNCTION public.hsf_issue_erp_session(
  p_id uuid, p_issuer text, p_subject text, p_provider uuid, p_org uuid, p_flow uuid,
  p_proof_ms bigint
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  identity_id uuid;
  issued timestamptz;
  checked_ms numeric;
BEGIN
  identity_id := public.hsf_eligible_erp_identity(p_issuer, p_subject, p_org);
  issued := clock_timestamp();
  checked_ms := extract(epoch FROM issued) * 1000;
  IF identity_id IS NULL OR p_proof_ms IS NULL
     OR p_proof_ms > checked_ms + 1000 OR p_proof_ms <= checked_ms - 15000
  THEN RETURN false; END IF;
  INSERT INTO public.erp_sessions
    (id, issuer, provider_session_id, external_identity_id, organization_id,
     authentication_flow_id, issued_at, expires_at, last_activity_at)
  VALUES (p_id, p_issuer, p_provider, identity_id, p_org, p_flow,
          issued, issued + interval '8 hours', issued)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;
  -- The unique indexes can wait on another transaction that subsequently rolls back.
  checked_ms := extract(epoch FROM clock_timestamp()) * 1000;
  IF p_proof_ms > checked_ms + 1000 OR p_proof_ms <= checked_ms - 15000 THEN
    RAISE SQLSTATE 'HSF02' USING MESSAGE = 'ERP issuance proof expired during insert';
  END IF;
  RETURN true;
EXCEPTION WHEN SQLSTATE 'HSF02' THEN
  -- Roll back the tentative insertion without masking other SQL errors.
  RETURN false;
END;
$fn$;

CREATE FUNCTION public.hsf_erp_session_active(
  p_issuer text, p_subject text, p_provider uuid, p_org uuid
) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  WITH timing AS MATERIALIZED (SELECT clock_timestamp() AS checked)
  SELECT EXISTS (
    SELECT 1 FROM public.erp_sessions s
    JOIN public.external_identities e ON e.id = s.external_identity_id
    JOIN public.users u ON (u.id, u.organization_id) = (e.user_id, e.organization_id)
    JOIN public.organizations o ON o.id = e.organization_id CROSS JOIN timing
    WHERE (s.issuer, s.provider_session_id, s.organization_id) = (p_issuer, p_provider, p_org)
      AND e.subject = p_subject AND e.revoked_at IS NULL AND u.status = 'ACTIVE'
      AND o.status = 'ACTIVE' AND s.revoked_at IS NULL
      AND timing.checked < s.expires_at
      AND timing.checked < s.last_activity_at + interval '30 minutes'
  )
$fn$;

CREATE FUNCTION public.hsf_record_erp_session_activity(
  p_issuer text, p_subject text, p_provider uuid, p_org uuid, p_proof_ms bigint
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  identity_id uuid;
  selected public.erp_sessions%ROWTYPE;
  checked timestamptz;
BEGIN
  identity_id := public.hsf_eligible_erp_identity(p_issuer, p_subject, p_org);
  IF identity_id IS NULL OR p_proof_ms IS NULL THEN RETURN false; END IF;
  SELECT * INTO selected FROM public.erp_sessions
   WHERE (issuer, provider_session_id, organization_id, external_identity_id) =
         (p_issuer, p_provider, p_org, identity_id)
   FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Capture authority time after both eligibility and session row locks.
  checked := clock_timestamp();
  IF selected.revoked_at IS NOT NULL OR checked >= selected.expires_at
     OR checked >= selected.last_activity_at + interval '30 minutes'
     OR p_proof_ms <= COALESCE(selected.last_activity_proof_at, 0)
     OR p_proof_ms > extract(epoch FROM checked) * 1000 + 1000
     OR p_proof_ms <= extract(epoch FROM checked) * 1000 - 15000
  THEN RETURN false; END IF;
  UPDATE public.erp_sessions SET
    last_activity_at = greatest(checked, selected.last_activity_at),
    last_activity_proof_at = p_proof_ms WHERE id = selected.id;
  RETURN true;
END;
$fn$;

CREATE FUNCTION public.hsf_revoke_erp_session(p_issuer text, p_subject text, p_provider uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  selected public.erp_sessions%ROWTYPE;
BEGIN
  SELECT s.* INTO selected FROM public.erp_sessions s
   JOIN public.external_identities e ON e.id = s.external_identity_id
   WHERE (s.issuer, s.provider_session_id, e.subject) = (p_issuer, p_provider, p_subject)
   FOR UPDATE OF s;
  IF NOT FOUND THEN RETURN false; END IF;
  IF selected.revoked_at IS NULL THEN
    UPDATE public.erp_sessions SET revoked_at = greatest(clock_timestamp(), selected.last_activity_at),
      revocation_reason = 'LOGOUT' WHERE id = selected.id;
  END IF;
  RETURN true;
END;
$fn$;

CREATE FUNCTION public.hsf_withdraw_user_erp_sessions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  UPDATE public.erp_sessions s SET
    revoked_at = greatest(clock_timestamp(), s.last_activity_at),
    revocation_reason = 'ACCOUNT_WITHDRAWAL'
  FROM public.external_identities e
  WHERE e.id = s.external_identity_id AND (e.organization_id, e.user_id) = (NEW.organization_id, NEW.id)
    AND s.revoked_at IS NULL;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER erp_sessions_account_withdrawal AFTER UPDATE OF status ON public.users
FOR EACH ROW WHEN (OLD.status = 'ACTIVE' AND NEW.status <> 'ACTIVE')
EXECUTE FUNCTION public.hsf_withdraw_user_erp_sessions();

REVOKE ALL ON TABLE public.erp_sessions FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_guard_erp_session() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_eligible_erp_identity(text,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_withdraw_user_erp_sessions() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_issue_erp_session(uuid,text,text,uuid,uuid,uuid,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_erp_session_active(text,text,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_record_erp_session_activity(text,text,uuid,uuid,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_revoke_erp_session(text,text,uuid) FROM PUBLIC;

-- Template for a dedicated, approved server runtime role. Confirm effective privileges.
-- GRANT EXECUTE ON FUNCTION public.hsf_issue_erp_session(uuid,text,text,uuid,uuid,uuid,bigint) TO erp_runtime;
-- GRANT EXECUTE ON FUNCTION public.hsf_erp_session_active(text,text,uuid,uuid) TO erp_runtime;
-- GRANT EXECUTE ON FUNCTION public.hsf_record_erp_session_activity(text,text,uuid,uuid,bigint) TO erp_runtime;
-- GRANT EXECUTE ON FUNCTION public.hsf_revoke_erp_session(text,text,uuid) TO erp_runtime;

COMMIT;
```

## Transaction, privilege and recovery review

The runtime authenticates signed Google MFA and the server proof before
calling the issuing function. Only a dedicated server role may execute
the four functions. Verify effective inherited and default privileges
and deny direct registry reads, writes, deletes and truncation. Keep
registry functions and data off any browser-facing Data API. The
function owner and provisioning roles must be separately reviewed.
The API enforces the existing exact grant and release check in the
same transaction where it authorizes activity and issuance. It checks
grant validity again after the registry write returns so that expiration
during a lock wait rolls back that write.

Issue and activity take account and identity locks before the session
write. Issuance checks database time after those locks and again after
insertion, including any wait on either unique index. It accepts a proof
up to one second ahead and strictly less than 15 seconds old. If the proof
ages out during insertion, a function-local exception rolls back the
tentative row. A successful issuance keeps the time captured immediately
before insertion and the expiry eight hours from that time.
Withdrawal updates the account then revokes its sessions in
the same transaction. Activity checks the database clock after lock
waits and checks the signed proof again against that clock. Under a
concurrent conflicting update, serialization failure must fail closed
and roll back. New snapshots after withdrawal or logout deny the old
session. Earlier in-flight read snapshots may already have authorized.
Required authorization audits for profile reads, issuance and qualifying
activity must commit before success. Durable revocation is independent of auxiliary audit
delivery, with coarse reason and time stored in the registry.

Keep expired and revoked rows as replay markers. Retention, any
archiving, and lifecycle audit need separate approval. Before restore,
remove runtime access independently of the restored release row. A backup
can predate revocations or omit rows issued later. Verify replay markers
against the recovery record, or invalidate the restored sessions and
retire the provider sessions affected by the rewind. Require fresh provider
sessions and MFA before reopening. If the revocation history or invalidation
cannot be established, leave the release disabled. Operational rollback
also starts by disabling the release and removing runtime access.

## Disposable verification requiring separate authorization

1. Confirm the candidate, a newly isolated loopback PostgreSQL
   instance, approved test roles and synthetic fixtures. Verify the
   target before each mutation. Apply the reviewed baseline bootstrap
   and COM delta, then this additive delta. Compare the catalog with
   Prisma and inspect custom constraints, trigger/function owners,
   SQL signatures and effective privileges. Use a separate synthetic
   runtime role to exercise the four functions.
2. Prove issuer/provider-session and flow uniqueness, wrong linked
   identity and organization rejection, exact time invariants, durable
   tombstones and write/deletion denial. Exercise immutable expiry
   and UTC after refresh, exact 30-minute and eight-hour boundaries,
   activity-proof freshness/replay, ordinary GETs and rollback after
   allow-audit insert or commit failure.
3. Use independent connections to hold locks across the idle and
   absolute deadlines. Verify fresh database time after release, no
   activity after expiry, and fail-closed races with logout and account
   withdrawal. Exercise duplicate logout, reactivation of a suspended
   account, multi-session withdrawal, store outages and valid stale
   signed bearers on the real API after commit.
4. Repeat the accepted COM 44-case disposable checks with this delta.
   Test restart and backup/restore without resurrecting sessions,
   separately validate release disablement and rollback, then shut down
   and clean up the disposable instance. Record actual evidence
   before considering hosted work.
