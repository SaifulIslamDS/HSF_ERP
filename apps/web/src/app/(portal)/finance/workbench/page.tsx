import Link from "next/link";
import type { FinRequisitionListRow } from "@hsf/database/finance-engine";
import { RequisitionTable, WorkbenchError } from "@/components/finance-workbench/server-ui";
import { money, statusLabel } from "@/components/finance-workbench/format";
import { getDemoContext, loadDashboard, loadRequisitions } from "@/lib/demo-finance.server";

export const dynamic = "force-dynamic";

const approvedStatuses = new Set([
  "APPROVED",
  "ADVANCE_PAID",
  "EXPENSE_SUBMITTED",
  "EXPENSE_VERIFIED",
  "POSTED",
  "REVERSED",
]);

function reason(result: PromiseSettledResult<unknown>): string | null {
  if (result.status === "fulfilled") return null;
  return result.reason instanceof Error ? result.reason.message : "The demo API failed.";
}

export default async function FinanceDashboardPage() {
  const context = await getDemoContext();
  if (!context) return null;

  const [listResult, dashboardResult] = await Promise.allSettled([
    loadRequisitions(context),
    loadDashboard(context),
  ]);
  const rows: readonly FinRequisitionListRow[] =
    listResult.status === "fulfilled" ? listResult.value.rows : [];
  const totals = dashboardResult.status === "fulfilled" ? dashboardResult.value.totals : null;
  const listError = reason(listResult);
  const dashboardError = reason(dashboardResult);

  const pending = rows.filter((row) => row.status === "SUBMITTED" || row.status === "REVIEWED");
  const approvedAmount = rows
    .filter((row) => approvedStatuses.has(row.status))
    .reduce((sum, row) => sum + Number(row.amount), 0);
  const recent = rows.slice(0, 6);

  return (
    <>
      <section className="erp-metric-grid fw-metrics">
        <article className="erp-metric-card tone-1">
          <div>
            <span>Total requisitions</span>
            <b>{rows.length}</b>
          </div>
          <strong>{String(rows.length)}</strong>
          <p>Records in the selected synthetic scope</p>
          <i style={{ width: "100%" }} />
        </article>
        <article className="erp-metric-card tone-2">
          <div>
            <span>Approved amounts</span>
            <b>Reached approval</b>
          </div>
          <strong>{money(approvedAmount)}</strong>
          <p>Sum of requisitions that passed coordinator review</p>
          <i style={{ width: "72%" }} />
        </article>
        <article className="erp-metric-card tone-3">
          <div>
            <span>Disbursed advances</span>
            <b>Cash out</b>
          </div>
          <strong>{totals ? money(totals.advancePaid) : "Restricted"}</strong>
          <p>Posted advance journal entries</p>
          <i style={{ width: "64%" }} />
        </article>
        <article className="erp-metric-card tone-4">
          <div>
            <span>Verified expenditure</span>
            <b>Posted expense</b>
          </div>
          <strong>{totals ? money(totals.verifiedExpense) : "Restricted"}</strong>
          <p>Recognized from posted expense vouchers</p>
          <i style={{ width: "58%" }} />
        </article>
        <article className="erp-metric-card tone-1">
          <div>
            <span>Outstanding advances</span>
            <b>Unsettled</b>
          </div>
          <strong>{totals ? money(totals.outstandingAdvance) : "Restricted"}</strong>
          <p>Advance paid minus recognized expenditure</p>
          <i style={{ width: "36%" }} />
        </article>
        <article className="erp-metric-card tone-2">
          <div>
            <span>Net cash movement</span>
            <b>Cashbook</b>
          </div>
          <strong>{totals ? money(totals.netCashOutflow) : "Restricted"}</strong>
          <p>Cash out minus cash in; advance settlement is not a second payment</p>
          <i style={{ width: "70%" }} />
        </article>
        <article className="erp-metric-card tone-3">
          <div>
            <span>Pending approval</span>
            <b>Action required</b>
          </div>
          <strong>{pending.length}</strong>
          <p>Submitted or reviewed requisitions</p>
          <i style={{ width: pending.length === 0 ? "8%" : "44%" }} />
        </article>
      </section>

      {listError ? (
        <WorkbenchError title="Requisition totals unavailable" message={listError} />
      ) : null}
      {dashboardError ? (
        <WorkbenchError
          title="Financial totals are restricted for this identity"
          message={
            dashboardError +
            " Switch the synthetic identity to the Finance Verifier to read the cashbook and dashboard totals."
          }
        />
      ) : null}

      <section className="erp-two-column wide-left">
        <article className="erp-panel">
          <div className="erp-panel-head">
            <div>
              <span>Recent transactions</span>
              <h3>Latest requisitions in {context.area.label}</h3>
            </div>
            <Link href="/finance/workbench/requisitions">Open requisition register</Link>
          </div>
          <RequisitionTable
            rows={recent}
            empty="No synthetic requisitions yet. Create one from the requisition page."
          />
        </article>
        <article className="erp-panel">
          <div className="erp-panel-head">
            <div>
              <span>Workflow</span>
              <h3>Mandatory demonstration path</h3>
            </div>
          </div>
          <ol className="fw-steps">
            <li>Requester creates and submits the requisition.</li>
            <li>Coordinator reviews it.</li>
            <li>Approver gives independent budget and authority approval.</li>
            <li>Cashier records the advance disbursement.</li>
            <li>Requester submits the expense and synthetic evidence.</li>
            <li>Finance verifies the expense.</li>
            <li>Poster approves and posts the voucher.</li>
            <li>Cashbook and dashboard read the persisted result.</li>
          </ol>
          <p className="fw-note">
            Every step is authorized by the backend for the selected synthetic identity.
            Self-approval is denied even when the identity holds the permission.
          </p>
        </article>
      </section>

      <section className="erp-panel">
        <div className="erp-panel-head">
          <div>
            <span>Status overview</span>
            <h3>Workflow states in this scope</h3>
          </div>
        </div>
        <div className="fw-status-grid">
          {[
            "DRAFT",
            "SUBMITTED",
            "REVIEWED",
            "APPROVED",
            "ADVANCE_PAID",
            "EXPENSE_SUBMITTED",
            "EXPENSE_VERIFIED",
            "POSTED",
            "REVERSED",
          ].map((status) => (
            <div key={status}>
              <span>{statusLabel(status)}</span>
              <strong>{rows.filter((row) => row.status === status).length}</strong>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
