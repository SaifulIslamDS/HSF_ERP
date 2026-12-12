import type { FinCashbookMovement } from "@hsf/database/finance-engine";
import { WorkbenchError } from "@/components/finance-workbench/server-ui";
import { dateTime, money } from "@/components/finance-workbench/format";
import { DemoFinanceError, getDemoContext, loadCashbook } from "@/lib/demo-finance.server";

export const dynamic = "force-dynamic";

export default async function CashbookPage() {
  const context = await getDemoContext();
  if (!context) return null;

  let rows: readonly FinCashbookMovement[];
  try {
    rows = (await loadCashbook(context)).rows;
  } catch (error) {
    return (
      <WorkbenchError
        title="Cashbook is restricted for this identity"
        message={
          (error instanceof DemoFinanceError ? error.message : "The demo API failed.") +
          " Switch the synthetic identity to the Finance Verifier to read the cashbook."
        }
      />
    );
  }

  const receipts = rows.reduce((sum, row) => sum + Number(row.receipt), 0);
  const payments = rows.reduce((sum, row) => sum + Number(row.payment), 0);
  const netOutflow = payments - receipts;

  return (
    <>
      <section className="erp-metric-grid fw-metrics">
        <article className="erp-metric-card tone-1">
          <div>
            <span>Receipts</span>
            <b>Cash in</b>
          </div>
          <strong>{money(receipts)}</strong>
          <p>Debit movements on the synthetic cash account</p>
          <i style={{ width: receipts > 0 ? "40%" : "4%" }} />
        </article>
        <article className="erp-metric-card tone-2">
          <div>
            <span>Payments</span>
            <b>Cash out</b>
          </div>
          <strong>{money(payments)}</strong>
          <p>Credit movements on the synthetic cash account</p>
          <i style={{ width: payments > 0 ? "82%" : "4%" }} />
        </article>
        <article className="erp-metric-card tone-3">
          <div>
            <span>Net cash movement</span>
            <b>Outflow</b>
          </div>
          <strong>{money(netOutflow)}</strong>
          <p>Payments minus receipts for this exact scope</p>
          <i style={{ width: netOutflow > 0 ? "68%" : "4%" }} />
        </article>
        <article className="erp-metric-card tone-4">
          <div>
            <span>Movements</span>
            <b>Posted lines</b>
          </div>
          <strong>{rows.length}</strong>
          <p>Cash journal lines; expense settlement adds none</p>
          <i style={{ width: rows.length > 0 ? "30%" : "4%" }} />
        </article>
      </section>

      <section className="erp-panel">
        <div className="erp-panel-head">
          <div>
            <span>Database-derived cashbook</span>
            <h3>Cash movements for {context.area.label}</h3>
          </div>
          <p className="fw-panel-note">
            Built only from posted CASH-1000 journal lines. Settling the advance posts Dr EXPENSE /
            Cr ADVANCE, so it never appears as a second cash payment.
          </p>
        </div>
        {rows.length === 0 ? (
          <p className="fw-empty">
            No cash movements yet. Disburse an approved requisition to create the first advance.
          </p>
        ) : (
          <div className="erp-table-wrap fw-table">
            <table>
              <thead>
                <tr>
                  <th>Transaction date</th>
                  <th>Reference</th>
                  <th>Description</th>
                  <th>Receipt</th>
                  <th>Payment</th>
                  <th>Running balance</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.entryId}>
                    <td>{dateTime(row.postedAt)}</td>
                    <td>
                      <strong>{row.reference}</strong>
                    </td>
                    <td>{row.description}</td>
                    <td>{Number(row.receipt) > 0 ? money(row.receipt) : "—"}</td>
                    <td>{Number(row.payment) > 0 ? money(row.payment) : "—"}</td>
                    <td>{money(row.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="fw-note">
          Running balance is computed by the database over the ordered cash lines. A controlled
          reversal adds its own balanced reversing cash movement.
        </p>
      </section>
    </>
  );
}
