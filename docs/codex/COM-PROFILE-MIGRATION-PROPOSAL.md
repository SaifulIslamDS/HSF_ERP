# COM profile migration proposal

**Status:** Tested on disposable PostgreSQL only. This DDL-only review
artifact is outside the Prisma migration directory. Review against the exact
accepted baseline. Shared-environment execution requires separate approval.
See the [acceptance and recovery procedure](COM-PILOT-STAGING-CHECKLIST.md).

```sql
-- Tested on disposable PostgreSQL. Obtain separate approval for any other target.
-- G1-I3B delta against c8d610f. Requires the exact baseline schema.

BEGIN;

-- CreateEnum
CREATE TYPE "ComProfileEnvironment" AS ENUM ('ISOLATED_TEST', 'STAGING', 'PRODUCTION');

-- CreateEnum
CREATE TYPE "ComProfileReleaseState" AS ENUM ('DISABLED', 'TEST_APPROVED');

-- CreateEnum
CREATE TYPE "ComProfileAuditDecision" AS ENUM ('ALLOW', 'DENY');

-- CreateEnum
CREATE TYPE "ComProfileAuditReason" AS ENUM ('AUTHORIZED', 'INVALID_IDENTITY', 'ACCESS_DENIED', 'ACCESS_UNAVAILABLE');

-- CreateTable
CREATE TABLE "external_identities" (
    "id" UUID NOT NULL,
    "issuer" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "external_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operational_units" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'INACTIVE',

    CONSTRAINT "operational_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operational_unit_locations" (
    "organization_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'INACTIVE',

    CONSTRAINT "operational_unit_locations_pkey" PRIMARY KEY ("organization_id","unit_id","location_id")
);

-- CreateTable
CREATE TABLE "com_profile_grants" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'INACTIVE',
    "valid_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_to" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_id" UUID,

    CONSTRAINT "com_profile_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "com_profile_releases" (
    "environment" "ComProfileEnvironment" NOT NULL,
    "organization_id" UUID NOT NULL,
    "route" TEXT NOT NULL,
    "unit_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "state" "ComProfileReleaseState" NOT NULL DEFAULT 'DISABLED',
    "activated_at" TIMESTAMPTZ(6),
    "activated_by_id" UUID,

    CONSTRAINT "com_profile_releases_pkey" PRIMARY KEY ("environment","organization_id","route")
);

-- CreateTable
CREATE TABLE "com_profile_audits" (
    "id" UUID NOT NULL,
    "timestamp" TIMESTAMPTZ(6) NOT NULL,
    "action" TEXT NOT NULL,
    "decision" "ComProfileAuditDecision" NOT NULL,
    "reason" "ComProfileAuditReason" NOT NULL,
    "correlation_id" UUID NOT NULL,
    "actor_id" UUID,
    "organization_id" UUID,
    "unit_id" UUID,
    "location_id" UUID,

    CONSTRAINT "com_profile_audits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "external_identities_organization_id_user_id_idx" ON "external_identities"("organization_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "external_identities_issuer_subject_key" ON "external_identities"("issuer", "subject");

-- CreateIndex
CREATE UNIQUE INDEX "operational_units_organization_id_id_key" ON "operational_units"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "operational_units_organization_id_code_key" ON "operational_units"("organization_id", "code");

-- CreateIndex
CREATE INDEX "operational_unit_locations_organization_id_location_id_idx" ON "operational_unit_locations"("organization_id", "location_id");

-- CreateIndex
CREATE INDEX "com_profile_grants_organization_id_role_id_idx" ON "com_profile_grants"("organization_id", "role_id");

-- CreateIndex
CREATE UNIQUE INDEX "com_profile_grants_scope_role_key" ON "com_profile_grants"("organization_id", "user_id", "unit_id", "location_id", "role_id");

-- CreateIndex
CREATE INDEX "com_profile_releases_organization_id_unit_id_location_id_idx" ON "com_profile_releases"("organization_id", "unit_id", "location_id");

-- CreateIndex
CREATE INDEX "com_profile_audits_timestamp_idx" ON "com_profile_audits"("timestamp");

-- CreateIndex
CREATE INDEX "com_profile_audits_organization_id_timestamp_idx" ON "com_profile_audits"("organization_id", "timestamp");

-- CreateIndex
CREATE INDEX "com_profile_audits_correlation_id_idx" ON "com_profile_audits"("correlation_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_organization_id_id_key" ON "users"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "roles_organization_id_id_key" ON "roles"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "locations_organization_id_id_key" ON "locations"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "external_identities" ADD CONSTRAINT "external_identities_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operational_units" ADD CONSTRAINT "operational_units_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operational_unit_locations" ADD CONSTRAINT "operational_unit_locations_organization_id_unit_id_fkey" FOREIGN KEY ("organization_id", "unit_id") REFERENCES "operational_units"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operational_unit_locations" ADD CONSTRAINT "operational_unit_locations_organization_id_location_id_fkey" FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "com_profile_grants" ADD CONSTRAINT "com_profile_grants_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "com_profile_grants" ADD CONSTRAINT "com_profile_grants_organization_id_role_id_fkey" FOREIGN KEY ("organization_id", "role_id") REFERENCES "roles"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "com_profile_grants" ADD CONSTRAINT "com_profile_grants_user_id_role_id_fkey" FOREIGN KEY ("user_id", "role_id") REFERENCES "user_roles"("user_id", "role_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "com_profile_grants" ADD CONSTRAINT "com_profile_grants_organization_id_unit_id_location_id_fkey" FOREIGN KEY ("organization_id", "unit_id", "location_id") REFERENCES "operational_unit_locations"("organization_id", "unit_id", "location_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "com_profile_grants" ADD CONSTRAINT "com_profile_grants_organization_id_revoked_by_id_fkey" FOREIGN KEY ("organization_id", "revoked_by_id") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "com_profile_releases" ADD CONSTRAINT "com_profile_releases_organization_id_unit_id_location_id_fkey" FOREIGN KEY ("organization_id", "unit_id", "location_id") REFERENCES "operational_unit_locations"("organization_id", "unit_id", "location_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "com_profile_releases" ADD CONSTRAINT "com_profile_releases_organization_id_activated_by_id_fkey" FOREIGN KEY ("organization_id", "activated_by_id") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Controls Prisma cannot express. Validate these and the runtime grants on an
-- explicitly authorized, disposable PostgreSQL instance before creating a migration.
ALTER TABLE "external_identities" ADD CONSTRAINT "external_identity_values_check"
  CHECK (issuer <> '' AND issuer = btrim(issuer) AND subject <> '' AND subject = btrim(subject)
    AND isfinite(created_at) AND (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at >= created_at)));

CREATE FUNCTION preserve_external_identity() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'External identity links cannot be removed';
  END IF;
  IF ROW(NEW.id, NEW.issuer, NEW.subject, NEW.user_id, NEW.organization_id, NEW.created_at)
      IS DISTINCT FROM ROW(OLD.id, OLD.issuer, OLD.subject, OLD.user_id, OLD.organization_id, OLD.created_at)
    OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
  THEN
    RAISE EXCEPTION 'External identity linkage and recorded revocation are immutable';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "preserve_external_identity_row"
  BEFORE UPDATE OR DELETE ON "external_identities" FOR EACH ROW EXECUTE FUNCTION preserve_external_identity();
CREATE TRIGGER "preserve_external_identity_table"
  BEFORE TRUNCATE ON "external_identities" FOR EACH STATEMENT EXECUTE FUNCTION preserve_external_identity();

ALTER TABLE "com_profile_grants" ADD CONSTRAINT "com_profile_grant_validity_check"
  CHECK (isfinite(valid_from) AND (valid_to IS NULL OR (isfinite(valid_to) AND valid_to > valid_from)));
ALTER TABLE "com_profile_grants" ADD CONSTRAINT "com_profile_grant_revocation_check"
  CHECK ((revoked_at IS NULL) = (revoked_by_id IS NULL) AND (revoked_at IS NULL OR isfinite(revoked_at)));

ALTER TABLE "com_profile_releases" ADD CONSTRAINT "com_profile_release_check"
  CHECK (route = '/api/v1/administration/organization-profile'
    AND (activated_at IS NULL) = (activated_by_id IS NULL)
    AND (activated_at IS NULL OR isfinite(activated_at))
    AND (state = 'DISABLED' OR (environment = 'ISOLATED_TEST' AND activated_at IS NOT NULL)));

ALTER TABLE "com_profile_audits" ADD CONSTRAINT "com_profile_audit_fields_check"
  CHECK (action = 'administration.organization.view' AND isfinite("timestamp")
    AND (decision = 'ALLOW') = (reason = 'AUTHORIZED')
    AND (actor_id IS NULL) = (organization_id IS NULL)
    AND (unit_id IS NULL) = (location_id IS NULL)
    AND (decision <> 'ALLOW' OR (actor_id IS NOT NULL AND unit_id IS NOT NULL))
    AND (decision <> 'DENY' OR unit_id IS NULL)
    AND (reason NOT IN ('INVALID_IDENTITY', 'ACCESS_UNAVAILABLE') OR actor_id IS NULL));

CREATE FUNCTION reject_com_profile_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'COM profile authorization audit is append-only';
END;
$fn$;

CREATE TRIGGER "com_profile_audit_append_only_row"
  BEFORE UPDATE OR DELETE ON "com_profile_audits" FOR EACH ROW EXECUTE FUNCTION reject_com_profile_audit_mutation();
CREATE TRIGGER "com_profile_audit_append_only_table"
  BEFORE TRUNCATE ON "com_profile_audits" FOR EACH STATEMENT EXECUTE FUNCTION reject_com_profile_audit_mutation();

REVOKE ALL ON TABLE "external_identities", "operational_units", "operational_unit_locations",
  "com_profile_grants", "com_profile_releases", "com_profile_audits" FROM PUBLIC;

-- Proposed role template. Select an isolated, non-owner runtime role without inherited
-- broad grants. Grant schema usage separately and verify effective role privileges.
-- Prisma also selects the internal identity and grant primary keys when loading relations.
-- GRANT SELECT (id, issuer, subject, revoked_at, user_id, organization_id) ON "external_identities" TO com_test_runtime;
-- GRANT SELECT (id, organization_id, status) ON "users", "roles", "operational_units", "locations" TO com_test_runtime;
-- GRANT SELECT (id, status) ON "organizations" TO com_test_runtime;
-- GRANT SELECT (id, organization_id, user_id, unit_id, location_id, role_id, status, valid_from, valid_to, revoked_at)
--   ON "com_profile_grants" TO com_test_runtime;
-- GRANT SELECT (user_id, role_id, valid_from, valid_to) ON "user_roles" TO com_test_runtime;
-- GRANT SELECT (organization_id, unit_id, location_id, status) ON "operational_unit_locations" TO com_test_runtime;
-- GRANT SELECT (role_id, permission_id) ON "role_permissions" TO com_test_runtime;
-- GRANT SELECT (id, code) ON "permissions" TO com_test_runtime;
-- GRANT SELECT (environment, organization_id, route, unit_id, location_id, state, activated_at, activated_by_id)
--   ON "com_profile_releases" TO com_test_runtime;
-- GRANT INSERT ON "com_profile_audits" TO com_test_runtime;
-- Use separate migration, provisioning and audit-review identities.

COMMIT;
```
