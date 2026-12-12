export function money(value: string | number | null | undefined): string {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) return "BDT 0.00";
  return (
    "BDT " +
    amount.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

export function dateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function statusLabel(status: string): string {
  return status
    .toLowerCase()
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function statusTone(status: string): "success" | "warning" | "danger" | "neutral" {
  const value = status.toLowerCase();
  if (value === "posted" || value === "approved" || value === "expense_verified") return "success";
  if (value === "reversed") return "danger";
  if (value === "draft" || value === "submitted" || value === "reviewed") return "warning";
  return "neutral";
}

export function actionLabel(action: string): string {
  const labels: Record<string, string> = {
    "finance.requisition.create": "Requisition created",
    "finance.requisition.submit": "Requisition submitted",
    "finance.requisition.review": "Coordinator reviewed",
    "finance.requisition.approve": "Approved",
    "finance.requisition.pay": "Advance disbursed",
    "finance.expense.submit": "Expense submitted",
    "finance.expense.verify": "Expense verified",
    "finance.voucher.post": "Voucher posted",
    "finance.requisition.reverse": "Controlled reversal",
  };
  return labels[action] ?? action;
}
