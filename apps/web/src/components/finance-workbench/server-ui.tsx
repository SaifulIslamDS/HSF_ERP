import Link from "next/link";
import type { FinRequisitionListRow } from "@hsf/database/finance-engine";
import { money, statusLabel, statusTone } from "./format";

export function StatusPill({ status }: { status: string }) {
  return (
    <span className={"erp-status " + statusTone(status)}>
      <i />
      {statusLabel(status)}
    </span>
  );
}

export function WorkbenchError({ title, message }: { title: string; message: string }) {
  return (
    <article className="erp-panel fw-error-panel">
      <div className="erp-panel-head">
        <div>
          <span>Synthetic demo</span>
          <h3>{title}</h3>
        </div>
      </div>
      <p>{message}</p>
    </article>
  );
}

export function RequisitionTable({
  rows,
  empty,
}: {
  rows: readonly FinRequisitionListRow[];
  empty: string;
}) {
  if (rows.length === 0) return <p className="fw-empty">{empty}</p>;
  return (
    <div className="erp-table-wrap fw-table">
      <table>
        <thead>
          <tr>
            <th>Reference</th>
            <th>Purpose</th>
            <th>Requested by</th>
            <th>Amount</th>
            <th>Advance</th>
            <th>Recognized expense</th>
            <th>Outstanding</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                <Link href={"/finance/workbench/requisitions/" + row.id}>
                  <strong>{row.reference}</strong>
                </Link>
              </td>
              <td>{row.purpose}</td>
              <td>{row.requestedByName}</td>
              <td>{money(row.amount)}</td>
              <td>{money(row.advanceAmount)}</td>
              <td>{money(row.expenseAmount)}</td>
              <td>{money(row.outstanding)}</td>
              <td>
                <StatusPill status={row.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
