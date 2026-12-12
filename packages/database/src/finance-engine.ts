import type { Prisma, PrismaClient } from "./generated/client.js";

/** Synthetic finance engine client. Function-only; no table privilege. */

export interface FinIdentity {
  readonly environment: string;
  readonly issuer: string;
  readonly subject: string;
  readonly providerSessionId: string;
  readonly browserDigest: string;
  readonly completionDigest: string;
  readonly signedAt: number;
}

export interface FinScope {
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly unitId: string;
  readonly locationId: string;
}

export interface FinRequisitionView {
  readonly id: string;
  readonly reference: string;
  readonly purpose: string;
  readonly amount: string;
  readonly status: string;
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly unitId: string;
  readonly locationId: string;
}

export interface FinCashbookRow {
  readonly requisitionId: string;
  readonly reference: string;
  readonly cashOut: string;
  readonly cashIn: string;
  readonly expenseTotal: string;
  readonly advanceTotal: string;
  readonly outstanding: string;
}

export interface FinDashboard {
  readonly requisitionAmount: string;
  readonly advancePaid: string;
  readonly verifiedExpense: string;
  readonly outstandingAdvance: string;
  readonly netCashOutflow: string;
}

export interface FinRequisitionListRow {
  readonly id: string;
  readonly reference: string;
  readonly purpose: string;
  readonly amount: string;
  readonly status: string;
  readonly requestedById: string;
  readonly requestedByName: string;
  readonly advanceAmount: string;
  readonly expenseAmount: string;
  readonly outstanding: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface FinRequisitionDetail extends FinRequisitionListRow {
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly unitId: string;
  readonly locationId: string;
  readonly submittedByName: string | null;
  readonly submittedAt: string | null;
  readonly reviewedByName: string | null;
  readonly reviewedAt: string | null;
  readonly approvedByName: string | null;
  readonly approvedAt: string | null;
  readonly advancePaidAt: string | null;
  readonly advancePaidByName: string | null;
  readonly evidenceRef: string | null;
  readonly expenseSubmittedAt: string | null;
  readonly expenseVerifiedByName: string | null;
  readonly expenseVerifiedAt: string | null;
  readonly voucherAmount: string;
  readonly voucherPostedAt: string | null;
  readonly voucherPostedByName: string | null;
}

export interface FinHistoryRow {
  readonly action: string;
  readonly decision: string;
  readonly reason: string;
  readonly actorName: string;
  readonly occurredAt: string;
}

export interface FinJournalRow {
  readonly entryId: string;
  readonly kind: string;
  readonly memo: string;
  readonly postedAt: string;
  readonly accountCode: string;
  readonly debit: string;
  readonly credit: string;
}

export interface FinCapabilities {
  readonly actorId: string | null;
  readonly canCreate: boolean;
  readonly canSubmit: boolean;
  readonly canReview: boolean;
  readonly canApprove: boolean;
  readonly canDisburse: boolean;
  readonly canExpense: boolean;
  readonly canVerify: boolean;
  readonly canPost: boolean;
  readonly canReverse: boolean;
  readonly canRead: boolean;
  readonly canCashbook: boolean;
  readonly canDashboard: boolean;
}

export interface FinCashbookMovement {
  readonly entryId: string;
  readonly postedAt: string;
  readonly reference: string;
  readonly description: string;
  readonly receipt: string;
  readonly payment: string;
  readonly balance: string;
}

export type FunctionOnlyClient = Pick<PrismaClient, "$queryRaw" | "$transaction">;

// ReadCommitted keeps concurrent idempotent retries correct: a blocked
// ON CONFLICT insert observes the committed winner and replays its result
// instead of raising a serialization failure.
const budget = { isolationLevel: "ReadCommitted", maxWait: 500, timeout: 2000 } as const;

interface RawRequisition {
  id: string;
  reference: string;
  purpose: string;
  amount: string;
  status: string;
  organization_id: string;
  project_id: string | null;
  unit_id: string;
  location_id: string;
}
interface RawCash {
  requisition_id: string;
  reference: string;
  cash_out: string;
  cash_in: string;
  expense_total: string;
  advance_total: string;
  outstanding: string;
}
interface RawDash {
  requisition_amount: string;
  advance_paid: string;
  verified_expense: string;
  outstanding_advance: string;
  net_cash_outflow: string;
}
interface RawList {
  id: string;
  reference: string;
  purpose: string;
  amount: string;
  status: string;
  requested_by_id: string;
  requested_by_name: string;
  advance_amount: string;
  expense_amount: string;
  outstanding: string;
  created_at: Date;
  updated_at: Date;
}
interface RawDetail extends RawList {
  organization_id: string;
  project_id: string | null;
  unit_id: string;
  location_id: string;
  submitted_by_name: string | null;
  submitted_at: Date | null;
  reviewed_by_name: string | null;
  reviewed_at: Date | null;
  approved_by_name: string | null;
  approved_at: Date | null;
  advance_paid_at: Date | null;
  advance_paid_by_name: string | null;
  evidence_ref: string | null;
  expense_submitted_at: Date | null;
  expense_verified_by_name: string | null;
  expense_verified_at: Date | null;
  voucher_amount: string;
  voucher_posted_at: Date | null;
  voucher_posted_by_name: string | null;
}
interface RawHistory {
  action: string;
  decision: string;
  reason: string;
  actor_name: string;
  occurred_at: Date;
}
interface RawJournal {
  entry_id: string;
  kind: string;
  memo: string;
  posted_at: Date;
  account_code: string;
  debit: string;
  credit: string;
}
interface RawCapabilities {
  actor_id: string | null;
  can_create: boolean;
  can_submit: boolean;
  can_review: boolean;
  can_approve: boolean;
  can_disburse: boolean;
  can_expense: boolean;
  can_verify: boolean;
  can_post: boolean;
  can_reverse: boolean;
  can_read: boolean;
  can_cashbook: boolean;
  can_dashboard: boolean;
}
interface RawMovement {
  entry_id: string;
  posted_at: Date;
  reference: string;
  description: string;
  receipt: string;
  payment: string;
  balance: string;
}

const money = (value: string | number): string => String(value);
const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

function toListRow(row: RawList): FinRequisitionListRow {
  return {
    id: row.id,
    reference: row.reference,
    purpose: row.purpose,
    amount: money(row.amount),
    status: row.status,
    requestedById: row.requested_by_id,
    requestedByName: row.requested_by_name,
    advanceAmount: money(row.advance_amount),
    expenseAmount: money(row.expense_amount),
    outstanding: money(row.outstanding),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export function createFinanceEngine(database: FunctionOnlyClient) {
  const snapshot = async <T>(
    environment: string,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> =>
    database.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL statement_timeout = '1500ms'`;
      await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
      const [binding] = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT public.hsf_com_environment_matches(${environment}, 'api') AS ok`;
      if (binding?.ok !== true) throw new Error("Finance environment unavailable");
      return work(tx);
    }, budget);

  return {
    create(
      i: FinIdentity,
      correlation: string,
      key: string,
      scope: FinScope,
      reference: string,
      purpose: string,
      amount: string,
    ) {
      return snapshot(i.environment, async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string | null }[]>`
          SELECT public.hsf_fin_create(
            ${i.environment}, ${correlation}::uuid, ${i.issuer}, ${i.subject},
            ${i.providerSessionId}::uuid, ${i.browserDigest}, ${i.completionDigest},
            ${BigInt(i.signedAt)}::bigint, ${key}, ${scope.organizationId}::uuid,
            ${scope.projectId}::uuid, ${scope.unitId}::uuid, ${scope.locationId}::uuid,
            ${reference}, ${purpose}, ${amount}::numeric) AS id`;
        return row?.id ?? null;
      });
    },
    transition(
      i: FinIdentity,
      correlation: string,
      key: string,
      requisition: string,
      action: "submit" | "review" | "approve" | "pay" | "verify" | "post",
    ) {
      return snapshot(i.environment, async (tx) => {
        const args = [
          i.environment,
          correlation,
          i.issuer,
          i.subject,
          i.providerSessionId,
          i.browserDigest,
          i.completionDigest,
          BigInt(i.signedAt),
          key,
          requisition,
        ] as const;
        const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
          SELECT CASE ${action}
            WHEN 'submit' THEN public.hsf_fin_submit(
              ${args[0]}, ${args[1]}::uuid, ${args[2]}, ${args[3]}, ${args[4]}::uuid,
              ${args[5]}, ${args[6]}, ${args[7]}::bigint, ${args[8]}, ${args[9]}::uuid)
            WHEN 'review' THEN public.hsf_fin_review(
              ${args[0]}, ${args[1]}::uuid, ${args[2]}, ${args[3]}, ${args[4]}::uuid,
              ${args[5]}, ${args[6]}, ${args[7]}::bigint, ${args[8]}, ${args[9]}::uuid)
            WHEN 'approve' THEN public.hsf_fin_approve(
              ${args[0]}, ${args[1]}::uuid, ${args[2]}, ${args[3]}, ${args[4]}::uuid,
              ${args[5]}, ${args[6]}, ${args[7]}::bigint, ${args[8]}, ${args[9]}::uuid)
            WHEN 'pay' THEN public.hsf_fin_pay(
              ${args[0]}, ${args[1]}::uuid, ${args[2]}, ${args[3]}, ${args[4]}::uuid,
              ${args[5]}, ${args[6]}, ${args[7]}::bigint, ${args[8]}, ${args[9]}::uuid)
            WHEN 'verify' THEN public.hsf_fin_verify(
              ${args[0]}, ${args[1]}::uuid, ${args[2]}, ${args[3]}, ${args[4]}::uuid,
              ${args[5]}, ${args[6]}, ${args[7]}::bigint, ${args[8]}, ${args[9]}::uuid)
            ELSE public.hsf_fin_post(
              ${args[0]}, ${args[1]}::uuid, ${args[2]}, ${args[3]}, ${args[4]}::uuid,
              ${args[5]}, ${args[6]}, ${args[7]}::bigint, ${args[8]}, ${args[9]}::uuid)
          END AS ok`;
        return row?.ok === true;
      });
    },
    expense(
      i: FinIdentity,
      correlation: string,
      key: string,
      requisition: string,
      amount: string,
      evidence: string,
    ) {
      return snapshot(i.environment, async (tx) => {
        const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
          SELECT public.hsf_fin_expense(
            ${i.environment}, ${correlation}::uuid, ${i.issuer}, ${i.subject},
            ${i.providerSessionId}::uuid, ${i.browserDigest}, ${i.completionDigest},
            ${BigInt(i.signedAt)}::bigint, ${key}, ${requisition}::uuid,
            ${amount}::numeric, ${evidence}) AS ok`;
        return row?.ok === true;
      });
    },
    reverse(i: FinIdentity, correlation: string, key: string, requisition: string, reason: string) {
      return snapshot(i.environment, async (tx) => {
        const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
          SELECT public.hsf_fin_reverse(
            ${i.environment}, ${correlation}::uuid, ${i.issuer}, ${i.subject},
            ${i.providerSessionId}::uuid, ${i.browserDigest}, ${i.completionDigest},
            ${BigInt(i.signedAt)}::bigint, ${key}, ${requisition}::uuid, ${reason}) AS ok`;
        return row?.ok === true;
      });
    },
    get(i: FinIdentity, requisition: string) {
      return snapshot(i.environment, async (tx) => {
        const [row] = await tx.$queryRaw<RawRequisition[]>`
          SELECT * FROM public.hsf_fin_requisition(
            ${i.environment}, ${i.issuer}, ${i.subject}, ${i.providerSessionId}::uuid,
            ${i.browserDigest}, ${i.completionDigest}, ${BigInt(i.signedAt)}::bigint,
            ${requisition}::uuid)`;
        return row
          ? {
              id: row.id,
              reference: row.reference,
              purpose: row.purpose,
              amount: row.amount,
              status: row.status,
              organizationId: row.organization_id,
              projectId: row.project_id,
              unitId: row.unit_id,
              locationId: row.location_id,
            }
          : null;
      });
    },
    cashbook(i: FinIdentity, scope: FinScope) {
      return snapshot(i.environment, async (tx) => {
        const rows = await tx.$queryRaw<RawCash[]>`
          SELECT * FROM public.hsf_fin_cashbook(
            ${i.environment}, ${i.issuer}, ${i.subject}, ${i.providerSessionId}::uuid,
            ${i.browserDigest}, ${i.completionDigest}, ${BigInt(i.signedAt)}::bigint,
            ${scope.organizationId}::uuid, ${scope.unitId}::uuid, ${scope.locationId}::uuid)`;
        return rows.map((row) => ({
          requisitionId: row.requisition_id,
          reference: row.reference,
          cashOut: row.cash_out,
          cashIn: row.cash_in,
          expenseTotal: row.expense_total,
          advanceTotal: row.advance_total,
          outstanding: row.outstanding,
        }));
      });
    },
    dashboard(i: FinIdentity, scope: FinScope) {
      return snapshot(i.environment, async (tx) => {
        const [row] = await tx.$queryRaw<RawDash[]>`
          SELECT * FROM public.hsf_fin_dashboard(
            ${i.environment}, ${i.issuer}, ${i.subject}, ${i.providerSessionId}::uuid,
            ${i.browserDigest}, ${i.completionDigest}, ${BigInt(i.signedAt)}::bigint,
            ${scope.organizationId}::uuid, ${scope.unitId}::uuid, ${scope.locationId}::uuid)`;
        return row
          ? {
              requisitionAmount: money(row.requisition_amount),
              advancePaid: money(row.advance_paid),
              verifiedExpense: money(row.verified_expense),
              outstandingAdvance: money(row.outstanding_advance),
              netCashOutflow: money(row.net_cash_outflow),
            }
          : null;
      });
    },
    list(i: FinIdentity, scope: FinScope) {
      return snapshot(i.environment, async (tx) => {
        const rows = await tx.$queryRaw<RawList[]>`
          SELECT * FROM public.hsf_fin_list(
            ${i.environment}, ${i.issuer}, ${i.subject}, ${i.providerSessionId}::uuid,
            ${i.browserDigest}, ${i.completionDigest}, ${BigInt(i.signedAt)}::bigint,
            ${scope.organizationId}::uuid, ${scope.unitId}::uuid, ${scope.locationId}::uuid)`;
        return rows.map(toListRow);
      });
    },
    detail(i: FinIdentity, requisition: string) {
      return snapshot(i.environment, async (tx) => {
        const [row] = await tx.$queryRaw<RawDetail[]>`
          SELECT * FROM public.hsf_fin_detail(
            ${i.environment}, ${i.issuer}, ${i.subject}, ${i.providerSessionId}::uuid,
            ${i.browserDigest}, ${i.completionDigest}, ${BigInt(i.signedAt)}::bigint,
            ${requisition}::uuid)`;
        if (!row) return null;
        return {
          ...toListRow(row),
          organizationId: row.organization_id,
          projectId: row.project_id,
          unitId: row.unit_id,
          locationId: row.location_id,
          submittedByName: row.submitted_by_name,
          submittedAt: iso(row.submitted_at),
          reviewedByName: row.reviewed_by_name,
          reviewedAt: iso(row.reviewed_at),
          approvedByName: row.approved_by_name,
          approvedAt: iso(row.approved_at),
          advancePaidAt: iso(row.advance_paid_at),
          advancePaidByName: row.advance_paid_by_name,
          evidenceRef: row.evidence_ref,
          expenseSubmittedAt: iso(row.expense_submitted_at),
          expenseVerifiedByName: row.expense_verified_by_name,
          expenseVerifiedAt: iso(row.expense_verified_at),
          voucherAmount: money(row.voucher_amount),
          voucherPostedAt: iso(row.voucher_posted_at),
          voucherPostedByName: row.voucher_posted_by_name,
        } satisfies FinRequisitionDetail;
      });
    },
    history(i: FinIdentity, requisition: string) {
      return snapshot(i.environment, async (tx) => {
        const rows = await tx.$queryRaw<RawHistory[]>`
          SELECT * FROM public.hsf_fin_history(
            ${i.environment}, ${i.issuer}, ${i.subject}, ${i.providerSessionId}::uuid,
            ${i.browserDigest}, ${i.completionDigest}, ${BigInt(i.signedAt)}::bigint,
            ${requisition}::uuid)`;
        return rows.map((row): FinHistoryRow => ({
          action: row.action,
          decision: row.decision,
          reason: row.reason,
          actorName: row.actor_name,
          occurredAt: row.occurred_at.toISOString(),
        }));
      });
    },
    journal(i: FinIdentity, requisition: string) {
      return snapshot(i.environment, async (tx) => {
        const rows = await tx.$queryRaw<RawJournal[]>`
          SELECT * FROM public.hsf_fin_journal(
            ${i.environment}, ${i.issuer}, ${i.subject}, ${i.providerSessionId}::uuid,
            ${i.browserDigest}, ${i.completionDigest}, ${BigInt(i.signedAt)}::bigint,
            ${requisition}::uuid)`;
        return rows.map((row): FinJournalRow => ({
          entryId: row.entry_id,
          kind: row.kind,
          memo: row.memo,
          postedAt: row.posted_at.toISOString(),
          accountCode: row.account_code,
          debit: money(row.debit),
          credit: money(row.credit),
        }));
      });
    },
    capabilities(i: FinIdentity, scope: FinScope) {
      return snapshot(i.environment, async (tx) => {
        const [row] = await tx.$queryRaw<RawCapabilities[]>`
          SELECT * FROM public.hsf_fin_capabilities(
            ${i.environment}, ${i.issuer}, ${i.subject}, ${i.providerSessionId}::uuid,
            ${i.browserDigest}, ${i.completionDigest}, ${BigInt(i.signedAt)}::bigint,
            ${scope.organizationId}::uuid, ${scope.unitId}::uuid, ${scope.locationId}::uuid)`;
        return row
          ? ({
              actorId: row.actor_id,
              canCreate: row.can_create,
              canSubmit: row.can_submit,
              canReview: row.can_review,
              canApprove: row.can_approve,
              canDisburse: row.can_disburse,
              canExpense: row.can_expense,
              canVerify: row.can_verify,
              canPost: row.can_post,
              canReverse: row.can_reverse,
              canRead: row.can_read,
              canCashbook: row.can_cashbook,
              canDashboard: row.can_dashboard,
            } satisfies FinCapabilities)
          : null;
      });
    },
    cashbookMovements(i: FinIdentity, scope: FinScope) {
      return snapshot(i.environment, async (tx) => {
        const rows = await tx.$queryRaw<RawMovement[]>`
          SELECT * FROM public.hsf_fin_cashbook_movements(
            ${i.environment}, ${i.issuer}, ${i.subject}, ${i.providerSessionId}::uuid,
            ${i.browserDigest}, ${i.completionDigest}, ${BigInt(i.signedAt)}::bigint,
            ${scope.organizationId}::uuid, ${scope.unitId}::uuid, ${scope.locationId}::uuid)`;
        return rows.map((row): FinCashbookMovement => ({
          entryId: row.entry_id,
          postedAt: row.posted_at.toISOString(),
          reference: row.reference,
          description: row.description,
          receipt: money(row.receipt),
          payment: money(row.payment),
          balance: money(row.balance),
        }));
      });
    },
  };
}
