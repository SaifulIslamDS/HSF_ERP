"use client";

import { useActionState, useEffect, useState } from "react";
import { createRequisitionAction } from "@/app/(portal)/finance/workbench/actions";
import { useIdempotencyKey } from "./ids";
import type { DemoActionState } from "./types";

export function RequisitionForm({ areaKey, areaLabel }: { areaKey: string; areaLabel: string }) {
  const [state, formAction, pending] = useActionState<DemoActionState, FormData>(
    createRequisitionAction,
    {},
  );
  const idempotencyKey = useIdempotencyKey();
  const [reference, setReference] = useState("");

  useEffect(() => {
    setReference(areaKey.toUpperCase() + "-REQ-" + crypto.randomUUID().slice(0, 8).toUpperCase());
  }, [areaKey]);

  return (
    <form className="fw-form" id="new-requisition" action={formAction}>
      <div className="fw-form-head">
        <div>
          <span>Create requisition</span>
          <h3>New synthetic request in {areaLabel}</h3>
        </div>
        <small>Requester identity must hold the create grant for this exact scope.</small>
      </div>
      <div className="erp-form-grid">
        <label>
          Reference
          <input
            name="reference"
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            maxLength={64}
            required
          />
        </label>
        <label>
          Amount (BDT)
          <input name="amount" inputMode="decimal" placeholder="10000.00" required />
        </label>
        <label className="wide">
          Purpose
          <textarea
            name="purpose"
            placeholder="Synthetic camp supplies and service support"
            maxLength={512}
            required
          />
        </label>
      </div>
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {state.error ? <p className="fw-error">{state.error}</p> : null}
      <div className="fw-form-actions">
        <button className="erp-button primary" type="submit" disabled={pending}>
          {pending ? "Creating requisition..." : "Create and open requisition"}
        </button>
        <small>The record is saved in PostgreSQL before the page redirects.</small>
      </div>
    </form>
  );
}
