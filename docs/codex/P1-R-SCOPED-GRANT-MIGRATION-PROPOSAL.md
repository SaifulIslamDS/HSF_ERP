# P1-R scoped grant and release migration proposal

**Status:** Unapplied. DDL-only review artifact outside the Prisma migration
directory. It follows the accepted baseline, the reviewed COM profile delta and
the reviewed ERP session delta in that order, then the reviewed COM environment
delta. Hosted or shared execution requires separate approval.

The accepted R5 documents are hashed, not modified:

- `docs/codex/COM-PROFILE-MIGRATION-PROPOSAL.md`
- `docs/codex/ERP-SESSION-MIGRATION-PROPOSAL.md`
- `docs/codex/COM-ENVIRONMENT-AND-FLOW-MIGRATION-PROPOSAL.md`

The review runner pins each fence by SHA-256 and refuses drift. This delta adds
only what P1-R needs: one explicit action-and-scope grant per authorization, an
independent default-disabled synthetic release per area, and a constrained
append-only audit. The runtime receives no table privilege and no legacy session
function. Master-data status never authorizes release.

`isolated-test` is the only environment a release may activate in, matching the
existing `ISOLATED_TEST` synthetic-only boundary.

```sql
BEGIN;
SET LOCAL search_path = public, pg_catalog;

-- One explicit grant binds a single user, role, action permission and exact
-- organization/project/unit/location scope. Permission union is impossible.
CREATE TYPE "ScopedGrantStatus" AS ENUM ('PENDING', 'ACTIVE', 'REVOKED');

CREATE TABLE "scoped_area_grants" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "project_id" UUID,
    "unit_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,
    "status" "ScopedGrantStatus" NOT NULL DEFAULT 'PENDING',
    "requested_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "valid_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_to" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scoped_area_grants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "scoped_area_grants_scope_key"
  ON "scoped_area_grants"
  ("organization_id","user_id","role_id","project_id","unit_id","location_id","permission_id")
  NULLS NOT DISTINCT;
CREATE INDEX "scoped_area_grants_active_idx"
  ON "scoped_area_grants"("organization_id","user_id","status");

-- Independent release control. A row is DISABLED unless an isolated synthetic
-- environment explicitly activates it. No master-data column participates.
CREATE TABLE "scoped_area_releases" (
    "environment" VARCHAR(24) NOT NULL,
    "organization_id" UUID NOT NULL,
    "route" VARCHAR(128) NOT NULL,
    "unit_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "state" VARCHAR(16) NOT NULL DEFAULT 'DISABLED',
    "activated_at" TIMESTAMPTZ(6),
    "activated_by_id" UUID,

    CONSTRAINT "scoped_area_releases_pkey" PRIMARY KEY ("environment","organization_id","route")
);

-- Constrained append-only audit. Every protected decision and every grant
-- mutation records actor, action, target, scope, correlation and outcome.
CREATE TABLE "scoped_area_audits" (
    "id" UUID NOT NULL,
    "timestamp" TIMESTAMPTZ(6) NOT NULL,
    "action" VARCHAR(64) NOT NULL,
    "decision" VARCHAR(8) NOT NULL,
    "reason" VARCHAR(32) NOT NULL,
    "outcome" VARCHAR(16) NOT NULL,
    "correlation_id" UUID NOT NULL,
    "actor_id" UUID,
    "organization_id" UUID,
    "target_user_id" UUID,
    "project_id" UUID,
    "unit_id" UUID,
    "location_id" UUID,

    CONSTRAINT "scoped_area_audits_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "scoped_area_audits_timestamp_idx" ON "scoped_area_audits"("timestamp");
CREATE INDEX "scoped_area_audits_org_time_idx" ON "scoped_area_audits"("organization_id","timestamp");
CREATE INDEX "scoped_area_audits_correlation_idx" ON "scoped_area_audits"("correlation_id");

CREATE UNIQUE INDEX "projects_organization_id_id_key" ON "projects"("organization_id","id");

ALTER TABLE "scoped_area_grants"
  ADD CONSTRAINT "scoped_area_grants_user_fkey" FOREIGN KEY ("organization_id","user_id")
    REFERENCES "users"("organization_id","id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "scoped_area_grants_role_fkey" FOREIGN KEY ("organization_id","role_id")
    REFERENCES "roles"("organization_id","id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "scoped_area_grants_user_role_fkey" FOREIGN KEY ("user_id","role_id")
    REFERENCES "user_roles"("user_id","role_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "scoped_area_grants_scope_fkey" FOREIGN KEY ("organization_id","unit_id","location_id")
    REFERENCES "operational_unit_locations"("organization_id","unit_id","location_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "scoped_area_grants_project_fkey" FOREIGN KEY ("organization_id","project_id")
    REFERENCES "projects"("organization_id","id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "scoped_area_grants_permission_fkey" FOREIGN KEY ("permission_id")
    REFERENCES "permissions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "scoped_area_grants_requester_fkey" FOREIGN KEY ("organization_id","requested_by_id")
    REFERENCES "users"("organization_id","id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "scoped_area_grants_approver_fkey" FOREIGN KEY ("organization_id","approved_by_id")
    REFERENCES "users"("organization_id","id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "scoped_area_grants_revoker_fkey" FOREIGN KEY ("organization_id","revoked_by_id")
    REFERENCES "users"("organization_id","id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "scoped_area_releases"
  ADD CONSTRAINT "scoped_area_releases_scope_fkey" FOREIGN KEY ("organization_id","unit_id","location_id")
    REFERENCES "operational_unit_locations"("organization_id","unit_id","location_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "scoped_area_releases_activator_fkey" FOREIGN KEY ("organization_id","activated_by_id")
    REFERENCES "users"("organization_id","id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "scoped_area_grants" ADD CONSTRAINT "scoped_area_grant_window_check"
  CHECK (isfinite(valid_from) AND isfinite(created_at)
    AND (valid_to IS NULL OR (isfinite(valid_to) AND valid_to > valid_from)));
ALTER TABLE "scoped_area_grants" ADD CONSTRAINT "scoped_area_grant_approval_check"
  CHECK ((approved_by_id IS NULL) = (approved_at IS NULL)
    AND (approved_at IS NULL OR (isfinite(approved_at) AND approved_at >= created_at)));
ALTER TABLE "scoped_area_grants" ADD CONSTRAINT "scoped_area_grant_sod_check"
  CHECK (approved_by_id IS NULL OR approved_by_id <> requested_by_id);
ALTER TABLE "scoped_area_grants" ADD CONSTRAINT "scoped_area_grant_revocation_check"
  CHECK ((revoked_at IS NULL) = (revoked_by_id IS NULL)
    AND (revoked_at IS NULL OR isfinite(revoked_at)));
ALTER TABLE "scoped_area_grants" ADD CONSTRAINT "scoped_area_grant_state_check"
  CHECK ((status = 'ACTIVE') = (approved_by_id IS NOT NULL AND revoked_at IS NULL)
    AND (status = 'PENDING') = (approved_by_id IS NULL AND revoked_at IS NULL)
    AND (status = 'REVOKED') = (revoked_at IS NOT NULL));

ALTER TABLE "scoped_area_releases" ADD CONSTRAINT "scoped_area_release_shape_check"
  CHECK (environment ~ '^[a-z][a-z0-9-]{1,23}$' AND route ~ '^/api/v1/pilot/[a-z0-9/-]+$'
    AND state IN ('DISABLED','TEST_APPROVED')
    AND (activated_at IS NULL) = (activated_by_id IS NULL)
    AND (activated_at IS NULL OR isfinite(activated_at))
    AND (state = 'DISABLED' OR (environment = 'isolated-test' AND activated_at IS NOT NULL)));

ALTER TABLE "scoped_area_audits" ADD CONSTRAINT "scoped_area_audit_shape_check"
  CHECK (isfinite("timestamp")
    AND action ~ '^pilot\.(action|grant)\.[a-z_]+$'
    AND decision IN ('ALLOW','DENY')
    AND outcome IN ('SUCCESS','DENIED','FAILED')
    AND reason IN ('AUTHORIZED','INVALID_IDENTITY','ACCESS_DENIED','ACCESS_UNAVAILABLE',
                   'RELEASE_DISABLED','GRANT_DENIED','SELF_GRANT','ESCALATION','SOD_DENIED')
    AND (decision = 'ALLOW') = (reason = 'AUTHORIZED')
    AND (decision <> 'ALLOW' OR (actor_id IS NOT NULL AND organization_id IS NOT NULL))
    AND (unit_id IS NULL) = (location_id IS NULL));

-- The grant's project must equal the location's project. COM is an operational
-- unit whose location has no project, so its grants carry a null project.
CREATE FUNCTION public.hsf_validate_scoped_grant_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE actual uuid;
BEGIN
  SELECT l.project_id INTO actual FROM public.locations l
    WHERE (l.organization_id, l.id) = (NEW.organization_id, NEW.location_id);
  IF actual IS DISTINCT FROM NEW.project_id THEN
    RAISE EXCEPTION 'Scoped grant project does not match the location project';
  END IF;
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER "scoped_area_grant_scope_guard"
  BEFORE INSERT OR UPDATE ON public.scoped_area_grants
  FOR EACH ROW EXECUTE FUNCTION public.hsf_validate_scoped_grant_scope();

CREATE FUNCTION public.hsf_reject_scoped_area_audit_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  RAISE EXCEPTION 'Scoped area audit is append-only';
END;
$fn$;
CREATE TRIGGER "scoped_area_audit_append_only_row"
  BEFORE UPDATE OR DELETE ON public.scoped_area_audits
  FOR EACH ROW EXECUTE FUNCTION public.hsf_reject_scoped_area_audit_mutation();
CREATE TRIGGER "scoped_area_audit_append_only_table"
  BEFORE TRUNCATE ON public.scoped_area_audits
  FOR EACH STATEMENT EXECUTE FUNCTION public.hsf_reject_scoped_area_audit_mutation();

REVOKE ALL ON TABLE public.scoped_area_grants, public.scoped_area_releases,
  public.scoped_area_audits FROM PUBLIC;

-- Shared resolution of the signed identity to a live account. Returns null
-- when no link exists; the caller distinguishes invalid identity from denial.
CREATE FUNCTION public.hsf_scoped_identity(p_issuer text, p_subject text)
RETURNS TABLE (user_id uuid, organization_id uuid, healthy boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT e.user_id, e.organization_id,
         (e.revoked_at IS NULL AND u.status = 'ACTIVE' AND o.status = 'ACTIVE')
    FROM public.external_identities e
    JOIN public.users u ON (u.id, u.organization_id) = (e.user_id, e.organization_id)
    JOIN public.organizations o ON o.id = e.organization_id
   WHERE (e.issuer, e.subject) = (p_issuer, p_subject)
$fn$;

-- Lock the account rows in the accepted R5 order (user, identity, organization)
-- so a concurrent account withdrawal serializes against protected authorization.
CREATE FUNCTION public.hsf_scoped_lock_identity(p_issuer text, p_subject text)
RETURNS TABLE (user_id uuid, organization_id uuid, healthy boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  RETURN QUERY
    SELECT e.user_id, e.organization_id,
           (e.revoked_at IS NULL AND u.status = 'ACTIVE' AND o.status = 'ACTIVE')
      FROM public.external_identities e
      JOIN public.users u ON (u.id, u.organization_id) = (e.user_id, e.organization_id)
      JOIN public.organizations o ON o.id = e.organization_id
     WHERE (e.issuer, e.subject) = (p_issuer, p_subject)
     FOR SHARE OF u, e, o;
END;
$fn$;

-- Lock the durable session and completion row after the account, then confirm
-- the R5 environment-bound possession credential is still active.
CREATE FUNCTION public.hsf_scoped_lock_session(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_org uuid, p_browser text, p_completion text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  PERFORM 1 FROM public.erp_sessions s
    JOIN public.com_session_completions c ON c.session_id = s.id
   WHERE s.issuer = p_issuer AND s.provider_session_id = p_provider
     AND s.organization_id = p_org AND c.environment = p_environment
     AND c.browser_digest = p_browser AND c.completion_digest = p_completion
   FOR SHARE OF s, c;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN public.hsf_com_completion_id(
    p_environment, p_issuer, p_subject, p_provider, p_org, p_browser, p_completion) IS NOT NULL;
END;
$fn$;

-- Signed proof freshness, mirroring the R5 +/-1s / 15s window on database time.
CREATE FUNCTION public.hsf_scoped_fresh(p_signed_at bigint)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT p_signed_at IS NOT NULL AND p_signed_at > 0
     AND ((extract(epoch FROM clock_timestamp()) * 1000)::bigint - p_signed_at)
         BETWEEN -1000 AND 14999
$fn$;

-- Route-selected, caller-bound protected read. The caller cannot supply a
-- scope. Exactly one locked live grant, the independent release, the tenant,
-- the fresh signed proof and the R5 completion credential must all agree. The
-- allow audit commits in the same transaction as the returned row.
CREATE FUNCTION public.hsf_scoped_area_read(
  p_environment text, p_route text, p_action text, p_correlation uuid,
  p_issuer text, p_subject text, p_provider uuid, p_browser text, p_completion text,
  p_signed_at bigint
) RETURNS TABLE (
  allowed boolean, reason text,
  unit_code text, location_code text, location_name text, location_type text,
  project_code text, project_name text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v_user uuid; v_org uuid; v_healthy boolean;
  v_unit uuid; v_location uuid; v_project uuid; v_grant uuid; v_reason text;
BEGIN
  -- p_action is both the exact permission code and the recorded audit action.
  IF p_action !~ '^pilot\.action\.[a-z_]+$' THEN
    RAISE EXCEPTION 'Invalid scoped area action';
  END IF;
  IF NOT public.hsf_com_environment_matches(p_environment, 'api') THEN
    RAISE EXCEPTION 'Scoped area environment unavailable';
  END IF;

  SELECT i.user_id, i.organization_id, i.healthy INTO v_user, v_org, v_healthy
    FROM public.hsf_scoped_lock_identity(p_issuer, p_subject) i;
  IF v_user IS NULL THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id)
    VALUES (gen_random_uuid(), clock_timestamp(), p_action, 'DENY',
            'INVALID_IDENTITY', 'DENIED', p_correlation);
    RETURN QUERY SELECT false, 'INVALID_IDENTITY',
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF NOT v_healthy
     OR NOT public.hsf_scoped_lock_session(
          p_environment, p_issuer, p_subject, p_provider, v_org, p_browser, p_completion)
     OR NOT public.hsf_scoped_fresh(p_signed_at) THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id)
    VALUES (gen_random_uuid(), clock_timestamp(), p_action, 'DENY',
            'ACCESS_DENIED', 'DENIED', p_correlation, v_user, v_org);
    RETURN QUERY SELECT false, 'ACCESS_DENIED',
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  SELECT r.unit_id, r.location_id INTO v_unit, v_location
    FROM public.scoped_area_releases r
   WHERE (r.environment, r.organization_id, r.route) = (p_environment, v_org, p_route)
     AND r.state = 'TEST_APPROVED' AND r.activated_at IS NOT NULL
     AND r.activated_at <= clock_timestamp()
     AND EXISTS (
       SELECT 1 FROM public.operational_units ou
        WHERE (ou.organization_id, ou.id) = (r.organization_id, r.unit_id)
          AND ou.status = 'ACTIVE')
     AND EXISTS (
       SELECT 1 FROM public.locations l
        WHERE (l.organization_id, l.id) = (r.organization_id, r.location_id)
          AND l.status = 'ACTIVE')
   FOR SHARE OF r;
  IF v_unit IS NULL THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id)
    VALUES (gen_random_uuid(), clock_timestamp(), p_action, 'DENY',
            'RELEASE_DISABLED', 'DENIED', p_correlation, v_user, v_org);
    RETURN QUERY SELECT false, 'RELEASE_DISABLED',
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  SELECT l.project_id INTO v_project FROM public.locations l
    WHERE (l.organization_id, l.id) = (v_org, v_location);

  -- Bind authorization to the exact qualifying locked grant row. STRICT plus
  -- LIMIT 2 rejects both zero and duplicate matches without a second lookup.
  BEGIN
    SELECT g.id INTO STRICT v_grant
      FROM public.scoped_area_grants g
      JOIN public.permissions p ON p.id = g.permission_id
      JOIN public.roles r ON (r.organization_id, r.id) = (g.organization_id, g.role_id)
      JOIN public.user_roles ur ON (ur.user_id, ur.role_id) = (g.user_id, g.role_id)
      JOIN public.role_permissions rp ON (rp.role_id, rp.permission_id) = (g.role_id, g.permission_id)
     WHERE g.organization_id = v_org AND g.user_id = v_user AND p.code = p_action
       AND g.unit_id = v_unit AND g.location_id = v_location
       AND g.project_id IS NOT DISTINCT FROM v_project
       AND g.status = 'ACTIVE' AND g.revoked_at IS NULL AND g.approved_by_id IS NOT NULL
       AND g.valid_from <= clock_timestamp()
       AND (g.valid_to IS NULL OR clock_timestamp() < g.valid_to)
       AND r.status = 'ACTIVE'
       AND ur.valid_from <= clock_timestamp()
       AND (ur.valid_to IS NULL OR clock_timestamp() < ur.valid_to)
     FOR SHARE OF g
     LIMIT 2;
  EXCEPTION WHEN NO_DATA_FOUND OR TOO_MANY_ROWS THEN
    v_grant := NULL;
  END;
  IF v_grant IS NULL THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,
       project_id,unit_id,location_id)
    VALUES (gen_random_uuid(), clock_timestamp(), p_action, 'DENY',
            'GRANT_DENIED', 'DENIED', p_correlation, v_user, v_org,
            v_project, v_unit, v_location);
    RETURN QUERY SELECT false, 'GRANT_DENIED',
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- Re-check after any lock wait so a withdrawal, revocation or stale proof
  -- that committed while this decision waited is honoured.
  SELECT i.healthy INTO v_healthy
    FROM public.hsf_scoped_lock_identity(p_issuer, p_subject) i;
  IF v_healthy IS NOT TRUE
     OR NOT public.hsf_scoped_lock_session(
          p_environment, p_issuer, p_subject, p_provider, v_org, p_browser, p_completion)
     OR NOT public.hsf_scoped_fresh(p_signed_at) THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id)
    VALUES (gen_random_uuid(), clock_timestamp(), p_action, 'DENY',
            'ACCESS_DENIED', 'DENIED', p_correlation, v_user, v_org);
    RETURN QUERY SELECT false, 'ACCESS_DENIED',
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  INSERT INTO public.scoped_area_audits
    (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,
     project_id,unit_id,location_id)
  VALUES (gen_random_uuid(), clock_timestamp(), p_action, 'ALLOW',
          'AUTHORIZED', 'SUCCESS', p_correlation, v_user, v_org,
          v_project, v_unit, v_location);

  RETURN QUERY
    SELECT true, 'AUTHORIZED', u.code, l.code, l.name, l.type, pj.code, pj.name
      FROM public.locations l
      JOIN public.operational_units u ON (u.organization_id, u.id) = (v_org, v_unit)
      LEFT JOIN public.projects pj ON (pj.organization_id, pj.id) = (v_org, v_project)
     WHERE (l.organization_id, l.id) = (v_org, v_location);
END;
$fn$;

-- Denial audit for requests that fail before a scope can be resolved.
CREATE FUNCTION public.hsf_scoped_area_deny(
  p_environment text, p_action text, p_reason text, p_correlation uuid,
  p_issuer text, p_subject text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_user uuid; v_org uuid;
BEGIN
  IF NOT public.hsf_com_environment_matches(p_environment, 'api') THEN RETURN false; END IF;
  IF p_action !~ '^pilot\.(action|grant)\.[a-z_]+$'
     OR p_reason NOT IN ('INVALID_IDENTITY','ACCESS_DENIED','ACCESS_UNAVAILABLE') THEN
    RAISE EXCEPTION 'Invalid denial audit';
  END IF;
  SELECT i.user_id, i.organization_id INTO v_user, v_org
    FROM public.hsf_scoped_identity(p_issuer, p_subject) i;
  INSERT INTO public.scoped_area_audits
    (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id)
  VALUES (gen_random_uuid(), clock_timestamp(), p_action, 'DENY', p_reason, 'DENIED',
          p_correlation, v_user, v_org);
  RETURN true;
END;
$fn$;

-- Caller-bound admin context for the fixed grant-administration route. It locks
-- and returns exactly one qualifying grant whose scope equals the independent
-- grant-administration release. It returns a single row carrying a reason so
-- verified-caller denials can be audited.
CREATE FUNCTION public.hsf_scoped_admin_context(
  p_environment text, p_permission text, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint
) RETURNS TABLE (
  actor_id uuid, organization_id uuid, project_id uuid, unit_id uuid, location_id uuid,
  reason text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v_user uuid; v_org uuid; v_healthy boolean;
  v_unit uuid; v_location uuid; v_project uuid; ctx record;
BEGIN
  IF NOT public.hsf_com_environment_matches(p_environment, 'api') THEN
    RAISE EXCEPTION 'Scoped area environment unavailable';
  END IF;
  SELECT i.user_id, i.organization_id, i.healthy INTO v_user, v_org, v_healthy
    FROM public.hsf_scoped_lock_identity(p_issuer, p_subject) i;
  IF v_user IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid,
      'INVALID_IDENTITY';
    RETURN;
  END IF;
  IF NOT v_healthy
     OR NOT public.hsf_scoped_lock_session(
          p_environment, p_issuer, p_subject, p_provider, v_org, p_browser, p_completion)
     OR NOT public.hsf_scoped_fresh(p_signed_at) THEN
    RETURN QUERY SELECT v_user, v_org, NULL::uuid, NULL::uuid, NULL::uuid, 'ACCESS_DENIED';
    RETURN;
  END IF;

  -- Independent, default-disabled release for grant administration.
  SELECT r.unit_id, r.location_id INTO v_unit, v_location
    FROM public.scoped_area_releases r
   WHERE (r.environment, r.organization_id, r.route) = (p_environment, v_org, '/api/v1/pilot/grants')
     AND r.state = 'TEST_APPROVED' AND r.activated_at IS NOT NULL
     AND r.activated_at <= clock_timestamp()
     AND EXISTS (
       SELECT 1 FROM public.operational_units ou
        WHERE (ou.organization_id, ou.id) = (r.organization_id, r.unit_id)
          AND ou.status = 'ACTIVE')
     AND EXISTS (
       SELECT 1 FROM public.locations l
        WHERE (l.organization_id, l.id) = (r.organization_id, r.location_id)
          AND l.status = 'ACTIVE')
   FOR SHARE OF r;
  IF v_unit IS NULL THEN
    RETURN QUERY SELECT v_user, v_org, NULL::uuid, NULL::uuid, NULL::uuid, 'RELEASE_DISABLED';
    RETURN;
  END IF;
  SELECT l.project_id INTO v_project FROM public.locations l
    WHERE (l.organization_id, l.id) = (v_org, v_location);

  BEGIN
    SELECT g.user_id, g.organization_id, g.project_id, g.unit_id, g.location_id
      INTO STRICT ctx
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
     FOR SHARE OF g
     LIMIT 2;
  EXCEPTION WHEN NO_DATA_FOUND OR TOO_MANY_ROWS THEN
    ctx := NULL;
  END;
  IF ctx IS NULL THEN
    RETURN QUERY SELECT v_user, v_org, NULL::uuid, NULL::uuid, NULL::uuid, 'GRANT_DENIED';
    RETURN;
  END IF;

  -- Re-check after the grant lock wait before authorizing.
  SELECT i.healthy INTO v_healthy
    FROM public.hsf_scoped_lock_identity(p_issuer, p_subject) i;
  IF v_healthy IS NOT TRUE
     OR NOT public.hsf_scoped_lock_session(
          p_environment, p_issuer, p_subject, p_provider, v_org, p_browser, p_completion)
     OR NOT public.hsf_scoped_fresh(p_signed_at) THEN
    RETURN QUERY SELECT v_user, v_org, NULL::uuid, NULL::uuid, NULL::uuid, 'ACCESS_DENIED';
    RETURN;
  END IF;

  RETURN QUERY SELECT ctx.user_id, ctx.organization_id, ctx.project_id,
    ctx.unit_id, ctx.location_id, 'AUTHORIZED';
END;
$fn$;

-- The caller's own live grant for an exact action, or false. Read-only check.
CREATE FUNCTION public.hsf_scoped_require(
  p_environment text, p_permission text, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM public.hsf_scoped_admin_context(
    p_environment, p_permission, p_issuer, p_subject, p_provider, p_browser, p_completion, p_signed_at);
  RETURN COALESCE(c.reason = 'AUTHORIZED', false);
END;
$fn$;

CREATE FUNCTION public.hsf_scoped_grant_list(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint
) RETURNS TABLE (
  grant_id uuid, target_user_id uuid, target_email text, role_code text,
  permission_code text, project_id uuid, unit_id uuid, unit_code text,
  location_id uuid, location_code text, status text, effective_status text,
  requested_by_email text, approved_by_email text,
  valid_from timestamptz, valid_to timestamptz, revoked_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE ctx record;
BEGIN
  SELECT * INTO ctx FROM public.hsf_scoped_admin_context(
    p_environment, 'pilot.grant.admin', p_issuer, p_subject, p_provider, p_browser,
    p_completion, p_signed_at);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED' THEN RETURN; END IF;
  RETURN QUERY
    SELECT g.id, g.user_id, tu.email, r.code, p.code, g.project_id, g.unit_id, ou.code,
           g.location_id, l.code, g.status::text,
           CASE WHEN g.status = 'REVOKED' THEN 'REVOKED'
                WHEN g.valid_to IS NOT NULL AND clock_timestamp() >= g.valid_to THEN 'EXPIRED'
                WHEN g.status = 'PENDING' THEN 'PENDING'
                ELSE 'ACTIVE' END,
           ru.email, au.email, g.valid_from, g.valid_to, g.revoked_at
      FROM public.scoped_area_grants g
      JOIN public.users tu ON (tu.organization_id, tu.id) = (g.organization_id, g.user_id)
      JOIN public.roles r ON (r.organization_id, r.id) = (g.organization_id, g.role_id)
      JOIN public.permissions p ON p.id = g.permission_id
      JOIN public.operational_units ou ON (ou.organization_id, ou.id) = (g.organization_id, g.unit_id)
      JOIN public.locations l ON (l.organization_id, l.id) = (g.organization_id, g.location_id)
      JOIN public.users ru ON (ru.organization_id, ru.id) = (g.organization_id, g.requested_by_id)
      LEFT JOIN public.users au ON (au.organization_id, au.id) = (g.organization_id, g.approved_by_id)
     WHERE g.organization_id = ctx.organization_id
       AND g.unit_id = ctx.unit_id AND g.location_id = ctx.location_id
       AND g.project_id IS NOT DISTINCT FROM ctx.project_id
     ORDER BY g.created_at, g.id;
END;
$fn$;

CREATE FUNCTION public.hsf_scoped_grant_create(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint,
  p_target_user uuid, p_role uuid, p_permission uuid,
  p_project uuid, p_unit uuid, p_location uuid, p_valid_to timestamptz
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE ctx record; v_id uuid := gen_random_uuid(); v_escalation boolean;
BEGIN
  SELECT * INTO ctx FROM public.hsf_scoped_admin_context(
    p_environment, 'pilot.grant.admin', p_issuer, p_subject, p_provider, p_browser,
    p_completion, p_signed_at);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED' THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,target_user_id)
    VALUES (gen_random_uuid(), clock_timestamp(), 'pilot.grant.create', 'DENY',
            ctx.reason, 'DENIED', p_correlation, ctx.actor_id, ctx.organization_id, p_target_user);
    RETURN NULL;
  END IF;
  IF p_target_user = ctx.actor_id THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,target_user_id)
    VALUES (gen_random_uuid(), clock_timestamp(), 'pilot.grant.create', 'DENY',
            'SELF_GRANT', 'DENIED', p_correlation, ctx.actor_id, ctx.organization_id, p_target_user);
    RETURN NULL;
  END IF;
  IF (p_unit, p_location) IS DISTINCT FROM (ctx.unit_id, ctx.location_id)
     OR p_project IS DISTINCT FROM ctx.project_id THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,target_user_id)
    VALUES (gen_random_uuid(), clock_timestamp(), 'pilot.grant.create', 'DENY',
            'ACCESS_DENIED', 'DENIED', p_correlation, ctx.actor_id, ctx.organization_id, p_target_user);
    RETURN NULL;
  END IF;
  IF p_valid_to IS NULL OR NOT isfinite(p_valid_to) OR p_valid_to <= clock_timestamp() THEN
    RAISE EXCEPTION 'Scoped grant expiry is invalid';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.role_permissions rp
     WHERE rp.role_id = p_role AND rp.permission_id = p_permission
  ) THEN
    RAISE EXCEPTION 'Scoped grant permission is not part of the role';
  END IF;

  -- No delegated action may exceed the actor's own live, exact-scope grants.
  SELECT EXISTS (
    SELECT 1 FROM public.role_permissions rp
      JOIN public.permissions sp ON sp.id = rp.permission_id
     WHERE rp.role_id = p_role
       AND NOT EXISTS (
         SELECT 1 FROM public.scoped_area_grants cg
           JOIN public.permissions cp ON cp.id = cg.permission_id
           JOIN public.roles cr ON (cr.organization_id, cr.id) = (cg.organization_id, cg.role_id)
           JOIN public.user_roles cur ON (cur.user_id, cur.role_id) = (cg.user_id, cg.role_id)
           JOIN public.role_permissions crp ON (crp.role_id, crp.permission_id) = (cg.role_id, cg.permission_id)
          WHERE cg.organization_id = ctx.organization_id AND cg.user_id = ctx.actor_id
            AND cg.unit_id = ctx.unit_id AND cg.location_id = ctx.location_id
            AND cg.project_id IS NOT DISTINCT FROM ctx.project_id
            AND cg.status = 'ACTIVE' AND cg.revoked_at IS NULL AND cg.approved_by_id IS NOT NULL
            AND cg.valid_from <= clock_timestamp()
            AND (cg.valid_to IS NULL OR clock_timestamp() < cg.valid_to)
            AND cr.status = 'ACTIVE'
            AND cur.valid_from <= clock_timestamp()
            AND (cur.valid_to IS NULL OR clock_timestamp() < cur.valid_to)
            AND cp.code = sp.code
       )
  ) INTO v_escalation;
  IF v_escalation THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,target_user_id)
    VALUES (gen_random_uuid(), clock_timestamp(), 'pilot.grant.create', 'DENY',
            'ESCALATION', 'DENIED', p_correlation, ctx.actor_id, ctx.organization_id, p_target_user);
    RETURN NULL;
  END IF;

  INSERT INTO public.scoped_area_grants
    (id, organization_id, user_id, role_id, project_id, unit_id, location_id, permission_id,
     status, requested_by_id, valid_from, valid_to)
  VALUES (v_id, ctx.organization_id, p_target_user, p_role, p_project, p_unit, p_location,
          p_permission, 'PENDING', ctx.actor_id, clock_timestamp(), p_valid_to);
  INSERT INTO public.scoped_area_audits
    (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,
     target_user_id,project_id,unit_id,location_id)
  VALUES (gen_random_uuid(), clock_timestamp(), 'pilot.grant.create', 'ALLOW',
          'AUTHORIZED', 'SUCCESS', p_correlation, ctx.actor_id, ctx.organization_id,
          p_target_user, p_project, p_unit, p_location);
  RETURN v_id;
END;
$fn$;

CREATE FUNCTION public.hsf_scoped_grant_approve(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint, p_grant uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE ctx record; target record; v_reason text;
BEGIN
  SELECT * INTO ctx FROM public.hsf_scoped_admin_context(
    p_environment, 'pilot.grant.approve', p_issuer, p_subject, p_provider, p_browser,
    p_completion, p_signed_at);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED' THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,target_user_id)
    VALUES (gen_random_uuid(), clock_timestamp(), 'pilot.grant.approve', 'DENY',
            ctx.reason, 'DENIED', p_correlation, ctx.actor_id, ctx.organization_id, NULL);
    RETURN false;
  END IF;
  BEGIN
    SELECT * INTO STRICT target FROM public.scoped_area_grants g
      WHERE g.id = p_grant AND g.organization_id = ctx.organization_id
        AND g.unit_id = ctx.unit_id AND g.location_id = ctx.location_id
        AND g.project_id IS NOT DISTINCT FROM ctx.project_id
      FOR UPDATE
      LIMIT 2;
  EXCEPTION WHEN NO_DATA_FOUND OR TOO_MANY_ROWS THEN
    target := NULL;
  END;
  v_reason := 'ACCESS_DENIED';
  IF target.requested_by_id = ctx.actor_id OR target.user_id = ctx.actor_id THEN
    v_reason := 'SOD_DENIED';
  END IF;
  IF target IS NULL OR target.status <> 'PENDING'
     OR target.requested_by_id = ctx.actor_id OR target.user_id = ctx.actor_id THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,target_user_id)
    VALUES (gen_random_uuid(), clock_timestamp(), 'pilot.grant.approve', 'DENY',
            v_reason, 'DENIED', p_correlation, ctx.actor_id, ctx.organization_id, target.user_id);
    RETURN false;
  END IF;
  UPDATE public.scoped_area_grants
     SET status = 'ACTIVE', approved_by_id = ctx.actor_id, approved_at = clock_timestamp()
   WHERE id = p_grant;
  INSERT INTO public.scoped_area_audits
    (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,target_user_id)
  VALUES (gen_random_uuid(), clock_timestamp(), 'pilot.grant.approve', 'ALLOW',
          'AUTHORIZED', 'SUCCESS', p_correlation, ctx.actor_id, ctx.organization_id, target.user_id);
  RETURN true;
END;
$fn$;

CREATE FUNCTION public.hsf_scoped_grant_revoke(
  p_environment text, p_correlation uuid, p_issuer text, p_subject text,
  p_provider uuid, p_browser text, p_completion text, p_signed_at bigint, p_grant uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE ctx record; target record;
BEGIN
  SELECT * INTO ctx FROM public.hsf_scoped_admin_context(
    p_environment, 'pilot.grant.admin', p_issuer, p_subject, p_provider, p_browser,
    p_completion, p_signed_at);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED' THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,target_user_id)
    VALUES (gen_random_uuid(), clock_timestamp(), 'pilot.grant.revoke', 'DENY',
            ctx.reason, 'DENIED', p_correlation, ctx.actor_id, ctx.organization_id, NULL);
    RETURN false;
  END IF;
  BEGIN
    SELECT * INTO STRICT target FROM public.scoped_area_grants g
      WHERE g.id = p_grant AND g.organization_id = ctx.organization_id
        AND g.unit_id = ctx.unit_id AND g.location_id = ctx.location_id
        AND g.project_id IS NOT DISTINCT FROM ctx.project_id
      FOR UPDATE
      LIMIT 2;
  EXCEPTION WHEN NO_DATA_FOUND OR TOO_MANY_ROWS THEN
    target := NULL;
  END;
  IF target IS NULL OR target.status = 'REVOKED' THEN
    INSERT INTO public.scoped_area_audits
      (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,target_user_id)
    VALUES (gen_random_uuid(), clock_timestamp(), 'pilot.grant.revoke', 'DENY',
            'ACCESS_DENIED', 'DENIED', p_correlation, ctx.actor_id, ctx.organization_id, target.user_id);
    RETURN false;
  END IF;
  UPDATE public.scoped_area_grants
     SET status = 'REVOKED', revoked_at = clock_timestamp(), revoked_by_id = ctx.actor_id
   WHERE id = p_grant;
  INSERT INTO public.scoped_area_audits
    (id,"timestamp",action,decision,reason,outcome,correlation_id,actor_id,organization_id,target_user_id)
  VALUES (gen_random_uuid(), clock_timestamp(), 'pilot.grant.revoke', 'ALLOW',
          'AUTHORIZED', 'SUCCESS', p_correlation, ctx.actor_id, ctx.organization_id, target.user_id);
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.hsf_validate_scoped_grant_scope() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_reject_scoped_area_audit_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_identity(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_lock_identity(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_lock_session(text,text,text,uuid,uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_fresh(bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_area_read(text,text,text,uuid,text,text,uuid,text,text,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_area_deny(text,text,text,uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_admin_context(text,text,text,text,uuid,text,text,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_require(text,text,text,text,uuid,text,text,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_grant_list(text,uuid,text,text,uuid,text,text,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_grant_create(text,uuid,text,text,uuid,text,text,bigint,uuid,uuid,uuid,uuid,uuid,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_grant_approve(text,uuid,text,text,uuid,text,text,bigint,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_scoped_grant_revoke(text,uuid,text,text,uuid,text,text,bigint,uuid) FROM PUBLIC;

COMMIT;
```

## Runtime privilege template

Grant the dedicated API login `EXECUTE` only on the seven entry points. Grant no
table `SELECT`, `INSERT`, `UPDATE` or `DELETE`, and no legacy session function:

```text
GRANT EXECUTE ON FUNCTION public.hsf_scoped_area_read(text,text,text,uuid,text,text,uuid,text,text,bigint) TO p1a_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_scoped_area_deny(text,text,text,uuid,text,text) TO p1a_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_scoped_require(text,text,text,text,uuid,text,text,bigint) TO p1a_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_scoped_grant_list(text,uuid,text,text,uuid,text,text,bigint) TO p1a_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_scoped_grant_create(text,uuid,text,text,uuid,text,text,bigint,uuid,uuid,uuid,uuid,uuid,uuid,timestamptz) TO p1a_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_scoped_grant_approve(text,uuid,text,text,uuid,text,text,bigint,uuid) TO p1a_runtime;
GRANT EXECUTE ON FUNCTION public.hsf_scoped_grant_revoke(text,uuid,text,text,uuid,text,text,bigint,uuid) TO p1a_runtime;
```

`hsf_scoped_admin_context`, `hsf_scoped_identity`, `hsf_scoped_lock_identity`,
`hsf_scoped_lock_session`, `hsf_scoped_fresh` and the trigger functions stay
internal. `hsf_scoped_require` is granted because it only returns a boolean and
is the guard's read-only permission check. The R5 API entry points
(`hsf_issue_com_erp_session`, `hsf_com_issued_until`, `hsf_use_com_completion`,
`hsf_record_com_activity`, `hsf_com_environment_matches`,
`hsf_revoke_erp_session`) remain granted as in the environment proposal. Legacy
`hsf_issue_erp_session`, `hsf_erp_session_active` and
`hsf_record_erp_session_activity` stay excluded, which `hsf_com_api_enforced`
verifies.

## Concurrency and error model

Every protected decision locks in one fixed order: the account rows
(`users`, `external_identities`, `organizations`) `FOR SHARE`, then the durable
session and completion row `FOR SHARE`, then the qualifying grant row. Account
withdrawal updates the user first and then its sessions, and grant revocation
locks only the grant, so the orders nest without a cycle. A decision that waits
on any of these locks re-checks account health, session eligibility and proof
freshness after the wait; a commit that lands first therefore denies.

Exactly one locked grant must qualify. `SELECT ... INTO STRICT` with
`LIMIT 2` rejects both zero and duplicate matches on the same locked rows, so
there is no weaker secondary scope lookup. Grant administration requires its
own `TEST_APPROVED` release at `/api/v1/pilot/grants`, so master data or a
protected-area release never authorizes it. Approval and revocation match the
exact organization, project, unit and location; approval rejects the requester,
the beneficiary and any caller who does not hold `pilot.grant.approve`. A
verified caller whose authorization fails still produces one constrained DENY
audit in the same transaction. Audit insert failure aborts the enclosing
transaction, so no protected record and no partial audit row survive.
