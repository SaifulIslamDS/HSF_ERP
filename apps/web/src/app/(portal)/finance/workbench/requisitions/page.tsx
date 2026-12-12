import { RequisitionTable, WorkbenchError } from "@/components/finance-workbench/server-ui";
import { RequisitionForm } from "@/components/finance-workbench/requisition-form";
import { getDemoContext, loadCapabilities, loadRequisitions } from "@/lib/demo-finance.server";

export const dynamic = "force-dynamic";

const groups: readonly { title: string; detail: string; statuses: readonly string[] }[] = [
  {
    title: "Draft requisitions",
    detail: "Created but not submitted. The requester can still submit or leave the draft open.",
    statuses: ["DRAFT"],
  },
  {
    title: "Awaiting coordinator review",
    detail: "Submitted records waiting for an independent coordinator decision.",
    statuses: ["SUBMITTED"],
  },
  {
    title: "Awaiting budget and authority approval",
    detail: "Reviewed records waiting for an independent approver.",
    statuses: ["REVIEWED"],
  },
  {
    title: "Approved · advance disbursement",
    detail: "Approved records waiting for the cashier to record the advance.",
    statuses: ["APPROVED", "ADVANCE_PAID"],
  },
  {
    title: "Expense and voucher",
    detail: "Expenditure submitted, verified and waiting for posting.",
    statuses: ["EXPENSE_SUBMITTED", "EXPENSE_VERIFIED"],
  },
  {
    title: "Completed",
    detail: "Posted or reversed records. Posted entries are immutable.",
    statuses: ["POSTED", "REVERSED"],
  },
];

export default async function RequisitionRegisterPage() {
  const context = await getDemoContext();
  if (!context) return null;

  const [listResult, capabilityResult] = await Promise.allSettled([
    loadRequisitions(context),
    loadCapabilities(context),
  ]);
  const rows = listResult.status === "fulfilled" ? listResult.value.rows : [];
  const capabilities =
    capabilityResult.status === "fulfilled" ? capabilityResult.value.capabilities : null;
  const listError =
    listResult.status === "rejected" && listResult.reason instanceof Error
      ? listResult.reason.message
      : null;

  return (
    <>
      {capabilities?.canCreate ? (
        <RequisitionForm areaKey={context.area.key} areaLabel={context.area.label} />
      ) : (
        <WorkbenchError
          title="This identity cannot create a requisition here"
          message={
            "The backend has no active create grant for " +
            context.actor.displayName +
            " in " +
            context.area.label +
            ". Switch to the Synthetic Requester or another authorized identity."
          }
        />
      )}

      {listError ? (
        <WorkbenchError title="Requisition register unavailable" message={listError} />
      ) : null}

      {groups.map((group) => {
        const filtered = rows.filter((row) => group.statuses.includes(row.status));
        return (
          <section className="erp-panel" key={group.title}>
            <div className="erp-panel-head">
              <div>
                <span>{filtered.length} record(s)</span>
                <h3>{group.title}</h3>
              </div>
              <p className="fw-panel-note">{group.detail}</p>
            </div>
            <RequisitionTable rows={filtered} empty="No records in this stage." />
          </section>
        );
      })}

      <section className="erp-panel">
        <div className="erp-panel-head">
          <div>
            <span>Authorization preview</span>
            <h3>Backend-computed actions for {context.actor.displayName}</h3>
          </div>
        </div>
        <div className="fw-permission-grid">
          {[
            ["Create", capabilities?.canCreate],
            ["Submit", capabilities?.canSubmit],
            ["Review", capabilities?.canReview],
            ["Approve", capabilities?.canApprove],
            ["Disburse", capabilities?.canDisburse],
            ["Submit expense", capabilities?.canExpense],
            ["Verify expense", capabilities?.canVerify],
            ["Post voucher", capabilities?.canPost],
            ["Reverse", capabilities?.canReverse],
            ["Read cashbook", capabilities?.canCashbook],
            ["Read dashboard", capabilities?.canDashboard],
          ].map(([label, allowed]) => (
            <span className={allowed ? "allowed" : "denied"} key={String(label)}>
              <b>{allowed ? "Permitted" : "Denied"}</b>
              {label}
            </span>
          ))}
        </div>
        <p className="fw-note">
          These flags come from the database authorization function for the exact scope. A denied
          action is also refused by the backend if it is attempted directly.
        </p>
      </section>
    </>
  );
}
