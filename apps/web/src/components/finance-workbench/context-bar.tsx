"use client";

import { usePathname } from "next/navigation";
import { useActionState } from "react";
import { setDemoContext } from "@/app/(portal)/finance/workbench/actions";
import type { DemoActionState } from "./types";

type Option = { readonly key: string; readonly label: string; readonly hint: string };

export function DemoContextBar({
  actors,
  areas,
  actorKey,
  areaKey,
  compact = false,
}: {
  actors: readonly Option[];
  areas: readonly Option[];
  actorKey: string;
  areaKey: string;
  compact?: boolean;
}) {
  const pathname = usePathname();
  const [state, formAction, pending] = useActionState<DemoActionState, FormData>(
    setDemoContext,
    {},
  );

  return (
    <form className={`fw-context ${compact ? "compact" : ""}`} action={formAction}>
      <input type="hidden" name="returnTo" value={pathname} />
      {compact ? null : <div className="fw-context-badge">LOCAL SYNTHETIC DEMO</div>}
      <label>
        <span>Synthetic identity</span>
        <select name="actor" defaultValue={actorKey} disabled={pending}>
          {actors.map((entry) => (
            <option key={entry.key} value={entry.key}>
              {compact ? entry.label : `${entry.label} — ${entry.hint}`}
            </option>
          ))}
        </select>
      </label>
      {areas.length > 0 ? (
        <label>
          <span>Operational scope</span>
          <select name="area" defaultValue={areaKey} disabled={pending}>
            {areas.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {compact ? entry.label : `${entry.label} — ${entry.hint}`}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="fw-error">
          No operational scope is authorized for this identity, so no module is shown.
        </p>
      )}
      <button className="erp-button primary" type="submit" disabled={pending || areas.length === 0}>
        {pending ? "Switching..." : "Use identity and scope"}
      </button>
      {state.error ? <p className="fw-error">{state.error}</p> : null}
    </form>
  );
}
