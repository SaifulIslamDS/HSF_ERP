# Finance demonstration read model (synthetic, local only)

**Status:** Unapplied as a production migration; applied only inside the loopback
synthetic demonstration. This is an additive, read-only projection over the
accepted Finance MVP engine. Corrected on 12 December 2026 so every balance is
derived from net journal movements and the workflow history exposes the actual
submitter. It is not part of the reviewed finance migration hash set and does not
change any accepted table, function or privilege.

The projection exists because the accepted engine exposes single-requisition,
cashbook aggregate and dashboard reads only. The management demonstration needs
a scoped list, a requisition detail, a workflow history, per-project cash
movements with a running balance, and the caller's own permitted actions.

Every function reuses `public.hsf_fin_authorize`, so the signed identity, the
durable R5 session and completion credential, the fresh proof, the independent
finance release and the exact-scope grant are all still enforced by the accepted
boundary. The caller never supplies a scope for a requisition detail or history;
the scope is read from the requisition after the same authorization check.

All money is synthetic and all account codes are synthetic labels. The script is
idempotent and may be re-applied to an existing synthetic demonstration database.

```sql
BEGIN;
SET LOCAL search_path = public, pg_catalog;

-- Local demonstration marker. Used only to identify the synthetic database
-- before a reset. No production process reads or writes this table.
CREATE TABLE IF NOT EXISTS "demo_meta" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "demo_meta_pkey" PRIMARY KEY ("key")
);
REVOKE ALL ON TABLE public.demo_meta FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.hsf_fin_list(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_browser text, p_completion text, p_signed_at bigint,
  p_org uuid, p_unit uuid, p_location uuid
) RETURNS TABLE (
  id uuid, reference text, purpose text, amount numeric, status text,
  requested_by_id uuid, requested_by_name text,
  advance_amount numeric, expense_amount numeric, outstanding numeric,
  created_at timestamptz, updated_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE ctx record;
BEGIN
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,'finance.requisition.read',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED' THEN RETURN; END IF;
  RETURN QUERY
    SELECT r.id, r.reference, r.purpose, r.amount, r.status::text,
      r.requested_by_id, COALESCE(u.display_name, 'Synthetic user'),
      COALESCE(a.amount, 0),
      COALESCE(ex.expense, 0),
      COALESCE(a.amount, 0) - COALESCE(ex.expense, 0),
      r.created_at, r.updated_at
    FROM public.fin_requisitions r
    LEFT JOIN public.users u ON u.id = r.requested_by_id
    LEFT JOIN public.fin_advances a ON a.requisition_id = r.id
    LEFT JOIN LATERAL (
      SELECT sum(l.debit - l.credit) AS expense
        FROM public.fin_journal_lines l
        JOIN public.fin_journal_entries e ON e.id = l.entry_id
       WHERE e.requisition_id = r.id AND l.account_code = 'EXPENSE-5000'
    ) ex ON true
    WHERE r.organization_id = p_org AND r.unit_id = p_unit AND r.location_id = p_location
      AND r.project_id IS NOT DISTINCT FROM ctx.project_id
    ORDER BY r.created_at DESC;
END;
$fn$;

DROP FUNCTION IF EXISTS public.hsf_fin_detail(text,text,text,uuid,text,text,bigint,uuid);
CREATE FUNCTION public.hsf_fin_detail(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_browser text, p_completion text, p_signed_at bigint, p_requisition uuid
) RETURNS TABLE (
  id uuid, reference text, purpose text, amount numeric, status text,
  organization_id uuid, project_id uuid, unit_id uuid, location_id uuid,
  requested_by_id uuid, requested_by_name text,
  submitted_by_name text, submitted_at timestamptz,
  reviewed_by_name text, reviewed_at timestamptz,
  approved_by_name text, approved_at timestamptz,
  advance_amount numeric, advance_paid_at timestamptz, advance_paid_by_name text,
  expense_amount numeric, evidence_ref text, expense_submitted_at timestamptz,
  expense_verified_by_name text, expense_verified_at timestamptz,
  voucher_amount numeric, voucher_posted_at timestamptz, voucher_posted_by_name text,
  outstanding numeric,
  created_at timestamptz, updated_at timestamptz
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
  RETURN QUERY
    SELECT base.id, base.reference, base.purpose, base.amount, base.status::text,
      base.organization_id, base.project_id, base.unit_id, base.location_id,
      base.requested_by_id, COALESCE(ru.display_name, 'Synthetic requester'),
      sb.display_name, base.submitted_at,
      rv.display_name, base.reviewed_at,
      ap.display_name, base.approved_at,
      COALESCE(adv.amount, 0), adv.paid_at, pv.display_name,
      COALESCE(exp.amount, 0), exp.evidence_ref, exp.submitted_at,
      ev.display_name, exp.verified_at,
      COALESCE(vou.amount, 0), vou.posted_at, po.display_name,
      COALESCE(adv.amount, 0) - COALESCE(posted.expense, 0),
      base.created_at, base.updated_at
    FROM public.fin_requisitions base
    LEFT JOIN public.users ru ON ru.id = base.requested_by_id
    LEFT JOIN public.users sb ON sb.id = base.submitted_by_id
    LEFT JOIN public.users rv ON rv.id = base.reviewed_by_id
    LEFT JOIN public.users ap ON ap.id = base.approved_by_id
    LEFT JOIN public.fin_advances adv ON adv.requisition_id = base.id
    LEFT JOIN public.users pv ON pv.id = adv.paid_by_id
    LEFT JOIN public.fin_expenses exp ON exp.requisition_id = base.id
    LEFT JOIN public.users ev ON ev.id = exp.verified_by_id
    LEFT JOIN public.fin_vouchers vou ON vou.requisition_id = base.id
    LEFT JOIN public.users po ON po.id = vou.posted_by_id
    LEFT JOIN LATERAL (
      SELECT sum(l.debit - l.credit) AS expense
        FROM public.fin_journal_lines l
        JOIN public.fin_journal_entries e ON e.id = l.entry_id
       WHERE e.requisition_id = base.id AND l.account_code = 'EXPENSE-5000'
    ) posted ON true
    WHERE base.id = p_requisition;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.hsf_fin_history(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_browser text, p_completion text, p_signed_at bigint, p_requisition uuid
) RETURNS TABLE (
  action text, decision text, reason text, actor_name text, occurred_at timestamptz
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
  RETURN QUERY
    SELECT a.action, a.decision, a.reason, COALESCE(u.display_name, 'System'), a."timestamp"
      FROM public.fin_audits a
      LEFT JOIN public.users u ON u.id = a.actor_id
     WHERE a.requisition_id = p_requisition
     ORDER BY a."timestamp", a.action;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.hsf_fin_journal(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_browser text, p_completion text, p_signed_at bigint, p_requisition uuid
) RETURNS TABLE (
  entry_id uuid, kind text, memo text, posted_at timestamptz,
  account_code text, debit numeric, credit numeric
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
  RETURN QUERY
    SELECT e.id, e.kind, e.memo, e.posted_at, l.account_code, l.debit, l.credit
      FROM public.fin_journal_entries e
      JOIN public.fin_journal_lines l ON l.entry_id = e.id
     WHERE e.requisition_id = p_requisition
     ORDER BY e.posted_at, e.id, l.account_code;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.hsf_fin_capabilities(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_browser text, p_completion text, p_signed_at bigint,
  p_org uuid, p_unit uuid, p_location uuid
) RETURNS TABLE (
  actor_id uuid, can_create boolean, can_submit boolean, can_review boolean,
  can_approve boolean, can_disburse boolean, can_expense boolean,
  can_verify boolean, can_post boolean, can_reverse boolean,
  can_read boolean, can_cashbook boolean, can_dashboard boolean
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  c record;
  v_create boolean := false; v_submit boolean := false; v_review boolean := false;
  v_approve boolean := false; v_disburse boolean := false; v_expense boolean := false;
  v_verify boolean := false; v_post boolean := false; v_reverse boolean := false;
  v_read boolean := false; v_cashbook boolean := false; v_dashboard boolean := false;
  r record;
BEGIN
  SELECT * INTO c FROM public.hsf_fin_authorize(p_environment,'finance.requisition.read',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  IF c.reason IS DISTINCT FROM 'AUTHORIZED' THEN
    RETURN QUERY SELECT c.actor_id, false, false, false, false, false, false,
      false, false, false, false, false, false;
    RETURN;
  END IF;
  v_read := true;
  SELECT * INTO r FROM public.hsf_fin_authorize(p_environment,'finance.requisition.create',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  v_create := r.reason = 'AUTHORIZED';
  SELECT * INTO r FROM public.hsf_fin_authorize(p_environment,'finance.requisition.submit',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  v_submit := r.reason = 'AUTHORIZED';
  SELECT * INTO r FROM public.hsf_fin_authorize(p_environment,'finance.requisition.review',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  v_review := r.reason = 'AUTHORIZED';
  SELECT * INTO r FROM public.hsf_fin_authorize(p_environment,'finance.requisition.approve',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  v_approve := r.reason = 'AUTHORIZED';
  SELECT * INTO r FROM public.hsf_fin_authorize(p_environment,'finance.requisition.disburse',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  v_disburse := r.reason = 'AUTHORIZED';
  SELECT * INTO r FROM public.hsf_fin_authorize(p_environment,'finance.expense.submit',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  v_expense := r.reason = 'AUTHORIZED';
  SELECT * INTO r FROM public.hsf_fin_authorize(p_environment,'finance.expense.verify',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  v_verify := r.reason = 'AUTHORIZED';
  SELECT * INTO r FROM public.hsf_fin_authorize(p_environment,'finance.voucher.post',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  v_post := r.reason = 'AUTHORIZED';
  SELECT * INTO r FROM public.hsf_fin_authorize(p_environment,'finance.requisition.reverse',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  v_reverse := r.reason = 'AUTHORIZED';
  SELECT * INTO r FROM public.hsf_fin_authorize(p_environment,'finance.cashbook.read',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  v_cashbook := r.reason = 'AUTHORIZED';
  SELECT * INTO r FROM public.hsf_fin_authorize(p_environment,'finance.dashboard.read',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  v_dashboard := r.reason = 'AUTHORIZED';
  RETURN QUERY SELECT c.actor_id, v_create, v_submit, v_review, v_approve, v_disburse,
    v_expense, v_verify, v_post, v_reverse, v_read, v_cashbook, v_dashboard;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.hsf_fin_cashbook_movements(
  p_environment text, p_issuer text, p_subject text, p_provider uuid,
  p_browser text, p_completion text, p_signed_at bigint,
  p_org uuid, p_unit uuid, p_location uuid
) RETURNS TABLE (
  entry_id uuid, posted_at timestamptz, reference text, description text,
  receipt numeric, payment numeric, balance numeric
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE ctx record;
BEGIN
  SELECT * INTO ctx FROM public.hsf_fin_authorize(p_environment,'finance.cashbook.read',
    p_issuer,p_subject,p_provider,p_browser,p_completion,p_signed_at,p_org,p_unit,p_location);
  IF ctx.reason IS DISTINCT FROM 'AUTHORIZED' THEN RETURN; END IF;
  RETURN QUERY
    SELECT e.id, e.posted_at, r.reference, e.memo,
      COALESCE(l.debit, 0), COALESCE(l.credit, 0),
      sum(COALESCE(l.debit, 0) - COALESCE(l.credit, 0))
        OVER (ORDER BY e.posted_at, l.id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
      FROM public.fin_journal_lines l
      JOIN public.fin_journal_entries e ON e.id = l.entry_id
      JOIN public.fin_requisitions r ON r.id = e.requisition_id
     WHERE l.account_code = 'CASH-1000'
       AND r.organization_id = p_org AND r.unit_id = p_unit AND r.location_id = p_location
       AND r.project_id IS NOT DISTINCT FROM ctx.project_id
     ORDER BY e.posted_at, l.id;
END;
$fn$;

REVOKE ALL ON FUNCTION public.hsf_fin_list(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_detail(text,text,text,uuid,text,text,bigint,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_history(text,text,text,uuid,text,text,bigint,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_journal(text,text,text,uuid,text,text,bigint,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_capabilities(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_fin_cashbook_movements(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) FROM PUBLIC;

COMMIT;
```

## Runtime privileges (demonstration only)

```text
GRANT EXECUTE ON FUNCTION public.hsf_fin_list(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO hsf_demo_api;
GRANT EXECUTE ON FUNCTION public.hsf_fin_detail(text,text,text,uuid,text,text,bigint,uuid) TO hsf_demo_api;
GRANT EXECUTE ON FUNCTION public.hsf_fin_history(text,text,text,uuid,text,text,bigint,uuid) TO hsf_demo_api;
GRANT EXECUTE ON FUNCTION public.hsf_fin_journal(text,text,text,uuid,text,text,bigint,uuid) TO hsf_demo_api;
GRANT EXECUTE ON FUNCTION public.hsf_fin_capabilities(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO hsf_demo_api;
GRANT EXECUTE ON FUNCTION public.hsf_fin_cashbook_movements(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO hsf_demo_api;
```

## Controls

- The runtime still has no table `SELECT` on any finance table; every call is a
  caller-bound `SECURITY DEFINER` function.
- Detail and history derive the scope from the stored requisition and re-run
  `hsf_fin_authorize`; the caller cannot select an unrelated scope.
- Capabilities are computed by the same authorize function for each action, so a
  button is only offered when the database would allow the action. Self-approval
  remains a separate workflow rule in the engine and is still re-checked there.
- Recognized expense and outstanding advance are net journal movements, so a
  compensating reversal restores the advance and reduces expense to zero.
- Cash movements are built only from `CASH-1000` journal lines, so posting the
  expense voucher (Dr EXPENSE / Cr ADVANCE) never creates a second cash outflow.
- `demo_meta` only identifies the synthetic database for a guarded reset.
