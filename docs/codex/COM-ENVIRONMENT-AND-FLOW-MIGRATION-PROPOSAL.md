# Proposed COM environment and flow migration

**Status** Unapplied. This delta follows the accepted baseline bootstrap,
durable COM authorization and functional-session SQL. The Prisma delta
below matches the initial DDL. Database roles and runtime behavior still
require a separately authorized disposable acceptance run.

One protected ERP database boundary has exactly one owner-provisioned
environment binding. Its API and web logins are distinct. The API verifies
the role, database and environment before each transaction uses the existing
grant, release, session or audit tables. Those tables and their keys are
therefore local to that bound environment. A shared Supabase issuer has no
authority to select the boundary. The pilot uses a staging-only ERP data
boundary. Concurrent live ERP would require independently reviewed physical
or schema isolation. Keep ordinary production disabled. The existing
`ISOLATED_TEST/TEST_APPROVED` release stays limited to synthetic testing.

```sql
BEGIN;
SET LOCAL search_path = public, pg_catalog;

-- AlterTable
ALTER TABLE "com_profile_audits" ADD COLUMN     "environment_key" VARCHAR(24),
ADD COLUMN     "event_kind" VARCHAR(24) NOT NULL DEFAULT 'PROTECTED_ACCESS';

-- CreateTable
CREATE TABLE "com_environment_bindings" (
    "singleton" BOOLEAN NOT NULL DEFAULT true,
    "environment" VARCHAR(24) NOT NULL,
    "database" VARCHAR(63) NOT NULL,
    "api_role" VARCHAR(63) NOT NULL,
    "web_role" VARCHAR(63) NOT NULL,

    CONSTRAINT "com_environment_bindings_pkey" PRIMARY KEY ("singleton")
);

-- CreateTable
CREATE TABLE "com_auth_flows" (
    "environment" VARCHAR(24) NOT NULL,
    "id" VARCHAR(64) NOT NULL,
    "phase" VARCHAR(8) NOT NULL,
    "callback" VARCHAR(512) NOT NULL,
    "context" VARCHAR(64) NOT NULL,
    "browser_digest" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "issuer" VARCHAR(512),
    "subject" UUID,
    "provider_session_id" UUID,

    CONSTRAINT "com_auth_flows_pkey" PRIMARY KEY ("environment","id","phase")
);

-- CreateTable
CREATE TABLE "com_session_completions" (
    "session_id" UUID NOT NULL,
    "environment" VARCHAR(24) NOT NULL,
    "browser_digest" VARCHAR(64) NOT NULL,
    "completion_digest" VARCHAR(64) NOT NULL,
    "deadline" TIMESTAMPTZ(6) NOT NULL,
    "admitted_at" TIMESTAMPTZ(6),

    CONSTRAINT "com_session_completions_pkey" PRIMARY KEY ("session_id")
);

-- CreateIndex
CREATE INDEX "com_auth_flows_expires_at_idx" ON "com_auth_flows"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "com_session_completions_completion_digest_key" ON "com_session_completions"("completion_digest");

-- AddForeignKey
ALTER TABLE "com_session_completions" ADD CONSTRAINT "com_session_completions_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "erp_sessions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE public.com_profile_audits ADD CONSTRAINT com_audit_event_kind CHECK (
  event_kind IN ('PROTECTED_ACCESS','CANDIDATE_ISSUED','ERP_ADMISSION','ACTIVITY','REFRESH_CHECK')
  AND (event_kind = 'PROTECTED_ACCESS' OR (decision = 'ALLOW' AND environment_key IS NOT NULL))
);
ALTER TABLE public.com_session_completions ADD CONSTRAINT com_completion_shape CHECK (
  environment ~ '^[a-z][a-z0-9-]{1,23}$'
  AND browser_digest ~ '^[0-9a-f]{64}$' AND completion_digest ~ '^[0-9a-f]{64}$'
  AND isfinite(deadline) AND (admitted_at IS NULL OR isfinite(admitted_at))
);
ALTER TABLE public.com_environment_bindings ADD CONSTRAINT com_environment_singleton
CHECK (singleton AND environment ~ '^[a-z][a-z0-9-]{1,23}$' AND api_role <> web_role
       AND database <> '' AND api_role <> '' AND web_role <> '');
ALTER TABLE public.com_auth_flows ADD CONSTRAINT com_flow_shape CHECK (
  environment ~ '^[a-z][a-z0-9-]{1,23}$' AND id ~ '^[a-zA-Z0-9_-]{8,64}$'
  AND context ~ '^[0-9a-f]{64}$' AND browser_digest ~ '^[0-9a-f]{64}$'
  AND callback ~ '^https://[^/?#]+/auth/com/callback$'
  AND isfinite(expires_at) AND (consumed_at IS NULL OR consumed_at < expires_at)
  AND (
    (phase = 'callback' AND issuer IS NULL AND subject IS NULL AND provider_session_id IS NULL)
    OR (phase = 'mfa' AND issuer IS NOT NULL AND subject IS NOT NULL AND provider_session_id IS NOT NULL)
  )
);

CREATE FUNCTION public.hsf_com_environment_matches(p_environment text, p_role text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.com_environment_bindings b
    WHERE b.singleton AND b.environment = p_environment AND b.database = current_database()
      AND CASE p_role WHEN 'api' THEN b.api_role WHEN 'web' THEN b.web_role END = session_user
  )
$fn$;

CREATE FUNCTION public.hsf_stamp_com_audit_environment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE expected text;
BEGIN
  SELECT b.environment INTO expected FROM public.com_environment_bindings b
    WHERE b.singleton AND b.database = current_database() AND b.api_role = session_user;
  IF expected IS NULL OR (NEW.environment_key IS NOT NULL AND NEW.environment_key <> expected) THEN
    RAISE EXCEPTION 'COM audit environment unavailable';
  END IF;
  NEW.environment_key := expected;
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER com_audit_environment BEFORE INSERT ON public.com_profile_audits
FOR EACH ROW EXECUTE FUNCTION public.hsf_stamp_com_audit_environment();

CREATE FUNCTION public.hsf_create_com_flow(
  p_environment text, p_id text, p_phase text, p_callback text, p_context text,
  p_browser text, p_expires timestamptz, p_issuer text, p_subject uuid, p_session uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  now_at timestamptz := clock_timestamp();
  deadline timestamptz;
BEGIN
  IF NOT public.hsf_com_environment_matches(p_environment, 'web') THEN
    RAISE EXCEPTION 'COM flow environment unavailable';
  END IF;
  IF p_expires IS NULL OR NOT isfinite(p_expires) OR p_expires <= now_at THEN
    RETURN false;
  END IF;
  IF p_phase = 'mfa' THEN
    SELECT f.expires_at INTO deadline FROM public.com_auth_flows f
      WHERE f.environment=p_environment AND f.id=p_id AND f.phase='callback'
        AND f.callback=p_callback AND f.context=p_context AND f.browser_digest=p_browser
        AND f.consumed_at IS NOT NULL
        AND floor(extract(epoch FROM f.expires_at)*1000) =
            floor(extract(epoch FROM p_expires)*1000)
      FOR SHARE;
    IF NOT FOUND OR deadline <= clock_timestamp() THEN RETURN false; END IF;
  ELSE
    deadline := least(p_expires, now_at + interval '5 minutes');
  END IF;
  INSERT INTO public.com_auth_flows(environment,id,phase,callback,context,browser_digest,expires_at,
                                  issuer,subject,provider_session_id)
  VALUES (p_environment,p_id,p_phase,p_callback,p_context,p_browser,deadline,p_issuer,p_subject,p_session)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;
  IF deadline <= clock_timestamp() THEN
    RAISE SQLSTATE 'HSF03' USING MESSAGE = 'COM flow expired during insert';
  END IF;
  RETURN true;
EXCEPTION WHEN SQLSTATE 'HSF03' THEN
  -- Discard the tentative insert without suppressing unrelated failures.
  RETURN false;
END;
$fn$;

CREATE FUNCTION public.hsf_consume_com_flow(
  p_environment text, p_id text, p_phase text, p_callback text, p_context text, p_browser text
) RETURNS TABLE ("expiresMs" bigint, issuer text, subject uuid, "providerSessionId" uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  selected public.com_auth_flows%ROWTYPE;
  consumed timestamptz;
BEGIN
  IF NOT public.hsf_com_environment_matches(p_environment, 'web') THEN
    RAISE EXCEPTION 'COM flow environment unavailable';
  END IF;
  SELECT f.* INTO selected FROM public.com_auth_flows f
    WHERE f.environment=p_environment AND f.id=p_id AND f.phase=p_phase
      AND f.callback=p_callback AND f.context=p_context AND f.browser_digest=p_browser
    FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  consumed := clock_timestamp();
  IF selected.consumed_at IS NOT NULL OR selected.expires_at <= consumed THEN RETURN; END IF;
  UPDATE public.com_auth_flows f SET consumed_at=consumed
    WHERE f.environment=p_environment AND f.id=p_id AND f.phase=p_phase;
  RETURN QUERY SELECT floor(extract(epoch FROM selected.expires_at)*1000)::bigint,
                      selected.issuer::text, selected.subject, selected.provider_session_id;
END;
$fn$;

CREATE FUNCTION public.hsf_com_api_enforced(p_environment text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT public.hsf_com_environment_matches(p_environment,'api')
    AND NOT has_function_privilege(session_user,
      'public.hsf_issue_erp_session(uuid,text,text,uuid,uuid,uuid,bigint)','EXECUTE')
    AND NOT has_function_privilege(session_user,
      'public.hsf_erp_session_active(text,text,uuid,uuid)','EXECUTE')
    AND NOT has_function_privilege(session_user,
      'public.hsf_record_erp_session_activity(text,text,uuid,uuid,bigint)','EXECUTE')
$fn$;

CREATE FUNCTION public.hsf_com_issue_ready(
  p_environment text, p_flow uuid, p_issuer text, p_subject text, p_provider uuid,
  p_proof_ms bigint, p_deadline_ms bigint, p_browser text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE deadline_ms bigint; checked_ms numeric;
BEGIN
  IF NOT public.hsf_com_api_enforced(p_environment) THEN RETURN false; END IF;
  SELECT floor(extract(epoch FROM f.expires_at)*1000)::bigint INTO deadline_ms
    FROM public.com_auth_flows f
    WHERE f.environment=p_environment AND f.id=p_flow::text AND f.phase='mfa'
      AND f.consumed_at IS NOT NULL AND f.issuer=p_issuer AND f.subject::text=p_subject
      AND f.provider_session_id=p_provider AND f.browser_digest=p_browser;
  checked_ms := extract(epoch FROM clock_timestamp()) * 1000;
  RETURN coalesce(deadline_ms = p_deadline_ms AND checked_ms < deadline_ms
      AND p_proof_ms BETWEEN 1000000000000 AND 9999999999999 AND p_proof_ms < deadline_ms
      AND p_deadline_ms::numeric - p_proof_ms <= 300000
      AND p_proof_ms > checked_ms - 15000 AND p_proof_ms <= checked_ms + 1000, false);
END;
$fn$;

CREATE FUNCTION public.hsf_issue_com_erp_session(
  p_environment text, p_id uuid, p_issuer text, p_subject text, p_provider uuid,
  p_org uuid, p_flow uuid, p_proof_ms bigint, p_deadline_ms bigint, p_browser text, p_completion text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF p_completion IS NULL OR p_completion !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  IF NOT public.hsf_com_issue_ready(p_environment,p_flow,p_issuer,p_subject,p_provider,
       p_proof_ms,p_deadline_ms,p_browser) THEN RETURN false; END IF;
  -- Hold eligibility locks before taking a new deadline reading. The legacy
  -- inner operation reuses these locks and retains its accepted safeguards.
  IF public.hsf_eligible_erp_identity(p_issuer,p_subject,p_org) IS NULL THEN RETURN false; END IF;
  IF NOT public.hsf_com_issue_ready(p_environment,p_flow,p_issuer,p_subject,p_provider,
       p_proof_ms,p_deadline_ms,p_browser) THEN RETURN false; END IF;
  IF NOT public.hsf_issue_erp_session(p_id,p_issuer,p_subject,p_provider,p_org,p_flow,p_proof_ms)
  THEN RETURN false; END IF;
  INSERT INTO public.com_session_completions
    (session_id,environment,browser_digest,completion_digest,deadline)
    SELECT p_id,f.environment,f.browser_digest,p_completion,f.expires_at
    FROM public.com_auth_flows f
    WHERE f.environment=p_environment AND f.id=p_flow::text AND f.phase='mfa';
  IF NOT FOUND THEN
    RAISE SQLSTATE 'HSF04' USING MESSAGE = 'COM completion binding unavailable';
  END IF;
  IF NOT public.hsf_com_issue_ready(p_environment,p_flow,p_issuer,p_subject,p_provider,
       p_proof_ms,p_deadline_ms,p_browser) THEN
    RAISE SQLSTATE 'HSF04' USING MESSAGE = 'COM issuance expired during session insert';
  END IF;
  RETURN true;
EXCEPTION WHEN SQLSTATE 'HSF04' THEN
  RETURN false;
END;
$fn$;

CREATE FUNCTION public.hsf_com_issued_until(
  p_environment text,p_flow uuid,p_issuer text,p_subject text,p_provider uuid,
  p_proof_ms bigint,p_deadline_ms bigint,p_browser text,p_completion text
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE expiry bigint;
BEGIN
  SELECT floor(extract(epoch FROM s.expires_at)*1000)::bigint INTO expiry
  FROM public.erp_sessions s
  JOIN public.com_session_completions c ON c.session_id=s.id
  WHERE s.authentication_flow_id=p_flow AND s.issuer=p_issuer AND s.provider_session_id=p_provider
    AND c.environment=p_environment AND c.browser_digest=p_browser AND c.completion_digest=p_completion;
  IF expiry IS NULL OR NOT public.hsf_com_issue_ready(p_environment,p_flow,p_issuer,p_subject,
    p_provider,p_proof_ms,p_deadline_ms,p_browser) THEN RETURN NULL; END IF;
  RETURN expiry;
END;
$fn$;

CREATE FUNCTION public.hsf_com_completion_id(
  p_environment text,p_issuer text,p_subject text,p_provider uuid,p_org uuid,p_browser text,p_completion text
) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT s.id FROM public.erp_sessions s
    JOIN public.com_session_completions c ON c.session_id=s.id
  WHERE s.issuer=p_issuer AND s.provider_session_id=p_provider AND s.organization_id=p_org
    AND c.environment=p_environment AND c.browser_digest=p_browser AND c.completion_digest=p_completion
    AND public.hsf_com_api_enforced(p_environment)
    AND public.hsf_erp_session_active(p_issuer,p_subject,p_provider,p_org)
$fn$;

CREATE FUNCTION public.hsf_use_com_completion(
  p_environment text,p_issuer text,p_subject text,p_provider uuid,p_org uuid,p_browser text,p_completion text
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE bound_id uuid; first_use boolean;
BEGIN
  bound_id := public.hsf_com_completion_id(p_environment,p_issuer,p_subject,p_provider,p_org,p_browser,p_completion);
  IF bound_id IS NULL THEN RETURN 0; END IF;
  UPDATE public.com_session_completions SET admitted_at=clock_timestamp()
    WHERE session_id=bound_id AND admitted_at IS NULL;
  first_use := FOUND;
  IF NOT public.hsf_erp_session_active(p_issuer,p_subject,p_provider,p_org) THEN
    RAISE SQLSTATE 'HSF07' USING MESSAGE = 'COM completion is no longer active';
  END IF;
  RETURN CASE WHEN first_use THEN 2 ELSE 1 END;
EXCEPTION WHEN SQLSTATE 'HSF07' THEN RETURN 0;
END;
$fn$;

CREATE FUNCTION public.hsf_record_com_activity(
  p_environment text,p_issuer text,p_subject text,p_provider uuid,p_org uuid,
  p_proof_ms bigint,p_browser text,p_completion text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF public.hsf_com_completion_id(p_environment,p_issuer,p_subject,p_provider,p_org,p_browser,p_completion)
     IS NULL THEN RETURN false; END IF;
  RETURN public.hsf_record_erp_session_activity(p_issuer,p_subject,p_provider,p_org,p_proof_ms);
END;
$fn$;

CREATE FUNCTION public.hsf_guard_com_issue_at_commit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE bound_environment text; deadline_ms bigint;
BEGIN
  SELECT b.environment INTO bound_environment FROM public.com_environment_bindings b
    WHERE b.singleton;
  -- The explicitly isolated unbound legacy regression keeps its original contract.
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT public.hsf_com_api_enforced(bound_environment)
  THEN RAISE SQLSTATE 'HSF05' USING MESSAGE = 'COM session environment unavailable'; END IF;
  SELECT floor(extract(epoch FROM f.expires_at)*1000)::bigint INTO deadline_ms
    FROM public.com_auth_flows f
    JOIN public.external_identities e ON e.id=NEW.external_identity_id AND e.subject=f.subject::text
    JOIN public.com_profile_audits a ON a.correlation_id=NEW.authentication_flow_id
      AND a.actor_id=e.user_id AND a.organization_id=NEW.organization_id
    JOIN public.com_session_completions c ON c.session_id=NEW.id
      AND c.environment=f.environment AND c.deadline=f.expires_at AND c.browser_digest=f.browser_digest
    WHERE f.environment=bound_environment AND f.id=NEW.authentication_flow_id::text AND f.phase='mfa'
      AND f.consumed_at IS NOT NULL AND f.issuer=NEW.issuer AND f.provider_session_id=NEW.provider_session_id
      AND a.environment_key=bound_environment AND a.decision='ALLOW' AND a.event_kind='CANDIDATE_ISSUED';
  IF NOT FOUND OR extract(epoch FROM clock_timestamp()) * 1000 >= deadline_ms
  THEN RAISE SQLSTATE 'HSF06' USING MESSAGE = 'COM session authorization or deadline unavailable'; END IF;
  RETURN NULL;
END;
$fn$;
CREATE CONSTRAINT TRIGGER com_issue_commit_guard AFTER INSERT ON public.erp_sessions
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.hsf_guard_com_issue_at_commit();

REVOKE ALL ON public.com_environment_bindings, public.com_auth_flows, public.com_session_completions FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_com_environment_matches(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_stamp_com_audit_environment() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_create_com_flow(text,text,text,text,text,text,timestamptz,text,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_consume_com_flow(text,text,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_com_issue_ready(text,uuid,text,text,uuid,bigint,bigint,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_com_api_enforced(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_issue_com_erp_session(text,uuid,text,text,uuid,uuid,uuid,bigint,bigint,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_com_issued_until(text,uuid,text,text,uuid,bigint,bigint,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_com_completion_id(text,text,text,uuid,uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_use_com_completion(text,text,text,uuid,uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_record_com_activity(text,text,text,uuid,uuid,bigint,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_guard_com_issue_at_commit() FROM PUBLIC;
COMMIT;
```

Before granting any runtime access, insert the single binding as the
migration owner. Record its exact database and distinct dedicated login
names. Grant the API the existing narrowly scoped permissions and execute
on `hsf_com_environment_matches`, `hsf_issue_com_erp_session`,
`hsf_com_issued_until`, `hsf_use_com_completion` and
`hsf_record_com_activity`. The scoped API may execute the existing
revocation function for durable logout without a completion credential.
Exclude legacy issuance, activity and eligibility read functions and internal
trigger and eligibility functions from all API role grants, inherited
grants and default privileges. The scoped entry and deferred insert guard
also deny a bound API login with effective legacy execute access.
The disposable setup uses the same function owner for the session and
environment migrations. If approved hosted owners differ, the bound
function owner needs internal execute access to the legacy eligibility,
issuance, active-session and activity functions. The API and web logins must have no membership
in the owner roles. Grant the web execute on the two flow functions
only. Retain the separately restricted roster-reader access in
the enrollment proposal. Revoke inherited and explicit access for all
Data API identities. Keep forwarded host validation at the trusted ingress.
Ensure connection pooling preserves the expected login as `session_user`.

Only an authorized janitor may remove expired flow rows. Use the expiry
index and bounded batches. The flow store holds opaque identifiers,
digests and the minimum signed identity tuple after OAuth. It holds no
PKCE verifier, OAuth code, bearer, refresh token, TOTP code or roster.
The SDK verifier remains in its secure scoped cookie. Crash or unverifiable
MFA after consume requires fresh sign-in. On restore, keep runtime access
revoked and discard restored transient flows before reopening.

## Authentication and transaction deadlines

The web layer maps the SDK's PKCE flow identifier to a stable UUID used
by both database phases and the session replay key. It still gives the
original PKCE identifier to the provider adapter. The database admits a
second-phase row only from a consumed callback with the same environment,
flow, callback, context and browser digest. It copies the exact expiry
and binds the provider identity and session. Verified AAL2 callbacks and
TOTP completions both consume that second phase before issuance.

Creation uses the capped original deadline and rechecks PostgreSQL wall
time after insertion. The specific expiry error rolls back the tentative
row. Consumption rechecks the clock after locking. Either operation can
be followed by a delay before transaction commit or result delivery. The
expiry stays fixed, so a delayed create or consume result grants no
extension and each later operation enforces the original expiry.

The environment-bound API authenticates the exact bearer, operation,
flow UUID, expiry, browser digest and signed provider-session identity.
The database compares these inputs to the consumed second phase and
keeps the independent 15-second proof age check. Issuance checks the
deadline before the legacy inner operation and after eligibility, row
and uniqueness waits. The enclosing transaction checks again after
authorization and insertion of the required correlated audit. The
initially deferred constraint trigger checks the stored deadline and
correlated audit during end-of-transaction constraint processing. A
failure there rolls back both writes.

The enforcement boundary is database authorization through that deferred
check on the application path. The application leaves the constraint
deferred. Deferred checks can be forced earlier by explicit SQL, so
runtime credentials are dedicated to this service and are not issued to
users or other services. PostgreSQL can still pause after the final
check during commit, WAL handling, or response delivery. This proposal
provides no exact durable-commit timestamp bound. Issuance returns no
protected data. If the API or web observes a late result it denies
completion. The committed registry row keeps its replay marker and is
unusable from provider state alone.

## Independent browser completion

Immediately before the trusted issue request, the web generates a
32-byte random credential. It sends only the SHA-256 digest to the API
inside the signed issuance proof. The private completion row and
candidate audit commit with the session. The row links to the immutable
registry session, which carries organization, original flow and provider
issuer, identity and session. The private row retains the original
deadline and exact environment and initiating browser digests. Runtime
roles have no direct access to the private table or digest.

The web can attach the credential only as a Secure, HttpOnly,
SameSite=Lax, host-only `__Host-` cookie on the allowed success
response. Its path is `/` and expiry is the registry's actual absolute
expiry. The web prepares that response after the API confirms committed
issuance and audit and after checking the original deadline again.
This is a server-side response preparation boundary. Browser receipt
cannot be established by the server. A lost or denied response has no
recovery endpoint and no provider state can recreate the credential.

Profile and Dashboard data, explicit qualifying activity and provider
refresh each require the credential plus the browser binding and a
fresh action-specific proof over the exact verified bearer. The
environment-bound registry checks the pair and applies the existing
idle, absolute and revocation rules. Refresh requires a still-verifiable
provider JWT and authorized scope. Refresh is denied after JWT expiry
and never creates an ERP credential or advances ERP session time.
Logout clears the cookie and uses valid signed AAL2 identity for
durable revocation even when the ERP credential was withheld or the
ERP session expired. If the provider JWT has expired, a separate
authorized security revocation can use the durable registry.

Candidate issuance is recorded as `CANDIDATE_ISSUED`. First proven
possession is recorded once as `ERP_ADMISSION` in the same transaction
as the operation audit. A committed candidate with no observed
possession remains unconfirmed and must not be counted as completed
admission. A late or denied web response stays distinct from candidate
issuance. `PROTECTED_ACCESS`, `ACTIVITY` and `REFRESH_CHECK` retain
their separate audit meanings. No audit record contains the raw
credential or digest. Access still requires the current proof and a
committed audit even after admission has been recorded.

With database rewind or a reported compromise, keep release disabled and
runtime connectivity denied. Invalidate restored flow state, revoke
affected durable sessions and retain replay markers before restoring
access. Rotate proof keys and coordinate provider revocation where
approved. A key rotation alone cannot invalidate a credential held by a
browser. Require a fresh controlled sign-in.

## Disposable acceptance required

Use two independent API and web logins and database boundaries with the
same synthetic issuer. Verify swapped credentials fail before a profile
transaction, role grants and actual audit context, immutable scope and
release isolation. Race independent flow consumers on a single row and
test expiration after a lock wait, wrong browser digest or callback,
duplicate creation, store outage, privilege denial, and expired-flow
cleanup. Repeat the accepted 44 legacy and 40 session checks only when a
separate task authorizes that database run. Keep database entry points
unregistered in the ordinary application.
