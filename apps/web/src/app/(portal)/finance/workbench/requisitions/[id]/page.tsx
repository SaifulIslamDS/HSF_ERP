import Link from "next/link";
import type {
  FinCapabilities,
  FinHistoryRow,
  FinJournalRow,
  FinRequisitionDetail,
} from "@hsf/database/finance-engine";
import {
  ExpenseForm,
  RequisitionActions,
  ReversalForm,
  type WorkflowAction,
} from "@/components/finance-workbench/requisition-actions";
import { StatusPill, WorkbenchError } from "@/components/finance-workbench/server-ui";
import { actionLabel, dateTime, money } from "@/components/finance-workbench/format";
import {
  DemoFinanceError,
  getDemoContext,
  loadCapabilities,
  loadRequisition,
} from "@/lib/demo-finance.server";

export const dynamic = "force-dynamic";

type PageProps = { params: Promise<{ id: string }> };

function permitted(
  detail: { status: string; requestedById: string },
  capabilities: FinCapabilities | null,
): { actions: WorkflowAction[]; self: boolean; guidance: string | null } {
  if (!capabilities) {
    return {
      actions: [],
      self: false,
      guidance: "The backend did not return permitted actions for this identity.",
    };
  }
  const self = capabilities.actorId === detail.requestedById;
  const actions: WorkflowAction[] = [];
  if (detail.status === "DRAFT" && capabilities.canSubmit) {
    actions.push({
      key: "submit",
      label: "Submit requisition",
      hint: "Moves the draft to coordinator review.",
    });
  }
  if (detail.status === "SUBMITTED" && capabilities.canReview && !self) {
    actions.push({
      key: "review",
      label: "Record coordinator review",
      hint: "Independent coordinator review. Self-review is denied.",
    });
  }
  if (detail.status === "REVIEWED" && capabilities.canApprove && !self) {
    actions.push({
      key: "approve",
      label: "Approve budget and authority",
      hint: "Independent approval. The requester can never final-approve.",
    });
  }
  if (detail.status === "APPROVED" && capabilities.canDisburse && !self) {
    actions.push({
      key: "pay",
      label: "Record advance disbursement",
      hint: "Posts Dr ADVANCE / Cr CASH. This is the only cash outflow.",
    });
  }
  if (detail.status === "EXPENSE_SUBMITTED" && capabilities.canVerify && !self) {
    actions.push({
      key: "verify",
      label: "Verify expense",
      hint: "Finance verification is independent of the requester.",
    });
  }
  if (detail.status === "EXPENSE_VERIFIED" && capabilities.canPost && !self) {
    actions.push({
      key: "post",
      label: "Approve and post voucher",
      hint: "Posts Dr EXPENSE / Cr ADVANCE. No second cash movement.",
      tone: "primary",
    });
  }

  let guidance: string | null = null;
  if (actions.length === 0) {
    if (
      self &&
      ["SUBMITTED", "REVIEWED", "APPROVED", "EXPENSE_SUBMITTED", "EXPENSE_VERIFIED"].includes(
        detail.status,
      )
    ) {
      guidance =
        "This requisition was created by the current synthetic identity. The backend blocks self-approval. Switch to an independent identity for the next step.";
    } else {
      guidance =
        "No further workflow action is offered for " +
        detail.status +
        " with the current identity's exact-scope grants.";
    }
  }
  return { actions, self, guidance };
}

function JournalPanel({ rows }: { rows: readonly FinJournalRow[] }) {
  const groups = new Map<string, FinJournalRow[]>();
  for (const row of rows) {
    const entry = groups.get(row.entryId) ?? [];
    entry.push(row);
    groups.set(row.entryId, entry);
  }
  return (
    <section className="erp-panel">
      <div className="erp-panel-head">
        <div>
          <span>Double-entry journal</span>
          <h3>Posted journal entries</h3>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="fw-empty">No journal entry has been posted yet.</p>
      ) : (
        <div className="fw-journal">
          {[...groups.entries()].map(([entryId, lines]) => {
            const first = lines[0];
            if (!first) return null;
            const debit = lines.reduce((sum, line) => sum + Number(line.debit), 0);
            const credit = lines.reduce((sum, line) => sum + Number(line.credit), 0);
            const balanced = Math.abs(debit - credit) < 0.005;
            return (
              <article className="fw-journal-entry" key={entryId}>
                <header>
                  <strong>{first.kind}</strong>
                  <span>{first.memo}</span>
                  <small>{dateTime(first.postedAt)}</small>
                  <b className={balanced ? "balanced" : "unbalanced"}>
                    {balanced ? "Balanced" : "Unbalanced"}
                  </b>
                </header>
                <div className="erp-table-wrap fw-table">
                  <table>
                    <thead>
                      <tr>
                        <th>Account</th>
                        <th>Debit</th>
                        <th>Credit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((line, index) => (
                        <tr key={line.accountCode + index}>
                          <td>{line.accountCode}</td>
                          <td>{Number(line.debit) > 0 ? money(line.debit) : "—"}</td>
                          <td>{Number(line.credit) > 0 ? money(line.credit) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <th>Total</th>
                        <th>{money(debit)}</th>
                        <th>{money(credit)}</th>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default async function RequisitionDetailPage({ params }: PageProps) {
  const { id } = await params;
  const context = await getDemoContext();
  if (!context) return null;

  let detail: FinRequisitionDetail;
  let history: readonly FinHistoryRow[];
  let journal: readonly FinJournalRow[];
  try {
    const loaded = await loadRequisition(context, id);
    detail = loaded.detail;
    history = loaded.history;
    journal = loaded.journal;
  } catch (error) {
    return (
      <WorkbenchError
        title="Requisition unavailable"
        message={error instanceof DemoFinanceError ? error.message : "The demo API failed."}
      />
    );
  }

  let capabilities: FinCapabilities | null = null;
  try {
    capabilities = (await loadCapabilities(context)).capabilities;
  } catch {
    capabilities = null;
  }
  const flow = permitted(detail, capabilities);

  return (
    <>
      <section className="erp-panel">
        <div className="erp-panel-head">
          <div>
            <span>Requisition record</span>
            <h3>
              {detail.reference} <StatusPill status={detail.status} />
            </h3>
          </div>
          <Link href="/finance/workbench/requisitions">Back to register</Link>
        </div>
        <div className="erp-detail-grid">
          <div>
            <small>Purpose</small>
            <strong>{detail.purpose}</strong>
          </div>
          <div>
            <small>Amount</small>
            <strong>{money(detail.amount)}</strong>
          </div>
          <div>
            <small>Requested by</small>
            <strong>{detail.requestedByName}</strong>
          </div>
          <div>
            <small>Created</small>
            <strong>{dateTime(detail.createdAt)}</strong>
          </div>
          <div>
            <small>Submitted by</small>
            <strong>
              {detail.submittedByName ?? "Not submitted"} · {dateTime(detail.submittedAt)}
            </strong>
          </div>
          <div>
            <small>Coordinator review</small>
            <strong>
              {detail.reviewedByName ?? "Pending"} · {dateTime(detail.reviewedAt)}
            </strong>
          </div>
          <div>
            <small>Approved by</small>
            <strong>
              {detail.approvedByName ?? "Pending"} · {dateTime(detail.approvedAt)}
            </strong>
          </div>
          <div>
            <small>Advance paid</small>
            <strong>
              {money(detail.advanceAmount)} · {detail.advancePaidByName ?? "Not paid"} ·{" "}
              {dateTime(detail.advancePaidAt)}
            </strong>
          </div>
          <div>
            <small>Expense</small>
            <strong>
              {money(detail.expenseAmount)} · {detail.expenseVerifiedByName ?? "Not verified"} ·{" "}
              {dateTime(detail.expenseVerifiedAt)}
            </strong>
          </div>
          <div>
            <small>Evidence reference</small>
            <strong>{detail.evidenceRef ?? "—"}</strong>
          </div>
          <div>
            <small>Voucher posted</small>
            <strong>
              {money(detail.voucherAmount)} · {detail.voucherPostedByName ?? "Not posted"} ·{" "}
              {dateTime(detail.voucherPostedAt)}
            </strong>
          </div>
          <div>
            <small>Outstanding advance</small>
            <strong>{money(detail.outstanding)}</strong>
          </div>
          <div>
            <small>Scope</small>
            <strong>{context.area.label}</strong>
          </div>
        </div>
      </section>

      <section className="erp-two-column">
        <article className="erp-panel">
          <div className="erp-panel-head">
            <div>
              <span>Permitted workflow</span>
              <h3>Actions for {context.actor.displayName}</h3>
            </div>
          </div>
          {flow.guidance ? <p className="fw-note">{flow.guidance}</p> : null}
          <RequisitionActions requisitionId={detail.id} actions={flow.actions} />
          {detail.status === "ADVANCE_PAID" && capabilities?.canExpense ? (
            <ExpenseForm requisitionId={detail.id} />
          ) : null}
          {detail.status === "POSTED" && capabilities?.canReverse && !flow.self ? (
            <ReversalForm requisitionId={detail.id} />
          ) : null}
          <p className="fw-note">
            The browser only offers actions returned by the database authorization function. The
            backend independently re-checks the identity, session, proof freshness, release, exact
            scope grant and workflow state on every request.
          </p>
        </article>

        <article className="erp-panel">
          <div className="erp-panel-head">
            <div>
              <span>Audit trail</span>
              <h3>Transaction history</h3>
            </div>
          </div>
          {history.length === 0 ? (
            <p className="fw-empty">No committed workflow events yet.</p>
          ) : (
            <div className="erp-timeline">
              {history.map((entry, index) => (
                <div key={entry.action + entry.occurredAt + index}>
                  <i className={"t-" + ((index % 4) + 1)} />
                  <span>
                    <strong>{actionLabel(entry.action)}</strong>
                    <small>
                      {entry.actorName} · {dateTime(entry.occurredAt)} · {entry.decision}
                      {entry.decision === "DENY" ? " · " + entry.reason : ""}
                    </small>
                  </span>
                </div>
              ))}
            </div>
          )}
        </article>
      </section>

      <JournalPanel rows={journal} />
    </>
  );
}
