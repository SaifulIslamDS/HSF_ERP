"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
import {
  reverseRequisitionAction,
  runRequisitionAction,
  submitExpenseAction,
} from "@/app/(portal)/finance/workbench/actions";
import { useIdempotencyKey } from "./ids";
import type { DemoActionState } from "./types";

export type WorkflowAction = {
  readonly key: "submit" | "review" | "approve" | "pay" | "verify" | "post";
  readonly label: string;
  readonly hint: string;
  readonly tone?: "primary" | "secondary" | "danger";
};

function ActionButton({
  requisitionId,
  action,
}: {
  requisitionId: string;
  action: WorkflowAction;
}) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState<DemoActionState, FormData>(
    runRequisitionAction,
    {},
  );
  const idempotencyKey = useIdempotencyKey();

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state, router]);

  return (
    <div className="fw-action">
      <form action={formAction}>
        <input type="hidden" name="requisitionId" value={requisitionId} />
        <input type="hidden" name="action" value={action.key} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <button
          className={"erp-button " + (action.tone ?? "primary")}
          type="submit"
          disabled={pending}
        >
          {pending ? "Working..." : action.label}
        </button>
      </form>
      <small>{action.hint}</small>
      {state.error ? <p className="fw-error">{state.error}</p> : null}
      {state.ok ? <p className="fw-success">{state.message}</p> : null}
    </div>
  );
}

export function RequisitionActions({
  requisitionId,
  actions,
}: {
  requisitionId: string;
  actions: readonly WorkflowAction[];
}) {
  if (actions.length === 0) return null;
  return (
    <div className="fw-actions">
      {actions.map((action) => (
        <ActionButton key={action.key} requisitionId={requisitionId} action={action} />
      ))}
    </div>
  );
}

export function ExpenseForm({ requisitionId }: { requisitionId: string }) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState<DemoActionState, FormData>(
    submitExpenseAction,
    {},
  );
  const idempotencyKey = useIdempotencyKey();

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state, router]);

  return (
    <form className="fw-form compact" action={formAction}>
      <input type="hidden" name="requisitionId" value={requisitionId} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <div className="fw-form-head">
        <div>
          <span>Record expenditure</span>
          <h3>Submit expense against the advance</h3>
        </div>
        <small>
          The engine rejects an amount above the outstanding advance and requires an evidence
          reference.
        </small>
      </div>
      <div className="erp-form-grid">
        <label>
          Expense amount (BDT)
          <input name="amount" inputMode="decimal" placeholder="8500.00" required />
        </label>
        <label>
          Synthetic evidence reference
          <input
            name="evidence"
            placeholder="synthetic://bogura/camp-receipt-001"
            maxLength={512}
            required
          />
        </label>
      </div>
      {state.error ? <p className="fw-error">{state.error}</p> : null}
      {state.ok ? <p className="fw-success">{state.message}</p> : null}
      <div className="fw-form-actions">
        <button className="erp-button primary" type="submit" disabled={pending}>
          {pending ? "Submitting expense..." : "Submit expense for verification"}
        </button>
      </div>
    </form>
  );
}

export function ReversalForm({ requisitionId }: { requisitionId: string }) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState<DemoActionState, FormData>(
    reverseRequisitionAction,
    {},
  );
  const idempotencyKey = useIdempotencyKey();

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state, router]);

  return (
    <form className="fw-form compact danger" action={formAction}>
      <input type="hidden" name="requisitionId" value={requisitionId} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <div className="fw-form-head">
        <div>
          <span>Controlled reversal</span>
          <h3>Reverse the posted voucher</h3>
        </div>
        <small>
          Posted entries are immutable. A reversal creates one balanced reversing journal entry and
          a reversing cash movement.
        </small>
      </div>
      <label>
        Reversal reason
        <input name="reason" placeholder="Synthetic correction reason" maxLength={512} required />
      </label>
      {state.error ? <p className="fw-error">{state.error}</p> : null}
      {state.ok ? <p className="fw-success">{state.message}</p> : null}
      <div className="fw-form-actions">
        <button className="erp-button danger" type="submit" disabled={pending}>
          {pending ? "Reversing..." : "Reverse voucher"}
        </button>
      </div>
    </form>
  );
}
