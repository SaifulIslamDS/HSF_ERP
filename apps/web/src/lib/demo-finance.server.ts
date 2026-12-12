import "server-only";
import { cookies } from "next/headers";
import {
  DEMO_ACTORS,
  DEMO_AREAS,
  DEMO_DEFAULT_ACTOR,
  DEMO_DEFAULT_AREA,
  findDemoActor,
  findDemoArea,
  type DemoAreaKey,
} from "@hsf/database/demo-fixtures";
import type {
  FinCapabilities,
  FinCashbookMovement,
  FinDashboard,
  FinHistoryRow,
  FinJournalRow,
  FinRequisitionDetail,
  FinRequisitionListRow,
} from "@hsf/database/finance-engine";
import { isDemoModeConfigured } from "./demo-mode";

/**
 * Server-only bridge to the loopback synthetic finance API.
 *
 * The browser never receives the synthetic bearer or session proof. Every call
 * exchanges the selected demo actor for a short-lived credential over loopback
 * and forwards it to the real finance guard, which still enforces the accepted
 * R5 session, completion, release and exact-scope grant checks.
 */

export const DEMO_ACTOR_COOKIE = "hsf_demo_actor";
export const DEMO_AREA_COOKIE = "hsf_demo_area";

export type DemoActor = (typeof DEMO_ACTORS)[number];
export type DemoArea = (typeof DEMO_AREAS)[number];

export type DemoContext = {
  readonly actor: DemoActor;
  readonly area: DemoArea;
};

export class DemoFinanceError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "DemoFinanceError";
  }
}

function apiBase(): string {
  return (process.env.HSF_DEMO_API_URL?.trim() ?? "").replace(/\/+$/, "");
}

function bridgeSecret(): string {
  return process.env.HSF_DEMO_BRIDGE_SECRET?.trim() ?? "";
}

export function isDemoEnabled(): boolean {
  // Ordinary production compositions never reach the loopback credential
  // exchange, even if HSF_DEMO_MODE or the bridge secret were injected.
  if (process.env.NODE_ENV === "production") return false;
  return isDemoModeConfigured();
}

const defaultActor = findDemoActor(DEMO_DEFAULT_ACTOR) ?? DEMO_ACTORS[0];
const defaultArea: DemoAreaKey = DEMO_DEFAULT_AREA;
const defaultAreaEntry = findDemoArea(defaultArea) ?? DEMO_AREAS[0];

export async function getDemoContext(): Promise<DemoContext | null> {
  if (!isDemoEnabled()) return null;
  const jar = await cookies();
  const actor = findDemoActor(jar.get(DEMO_ACTOR_COOKIE)?.value ?? "") ?? defaultActor ?? null;
  const area = findDemoArea(jar.get(DEMO_AREA_COOKIE)?.value ?? "") ?? defaultAreaEntry ?? null;
  if (!actor || !area) return null;
  return { actor, area };
}

function requireContext(context: DemoContext | null): DemoContext {
  if (!context) throw new DemoFinanceError("The local synthetic demo is not enabled.", 404);
  return context;
}

interface CredentialMaterial {
  readonly authorization: string;
  readonly readProof: string;
  readonly activityProof: string;
}

async function credentials(actor: string): Promise<CredentialMaterial> {
  if (process.env.NODE_ENV === "production") {
    throw new DemoFinanceError("The local synthetic demo is not available in production.", 404);
  }
  let response: Response;
  try {
    response = await fetch(apiBase() + "/api/v1/demo/credentials/" + encodeURIComponent(actor), {
      headers: { "x-demo-bridge": bridgeSecret() },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new DemoFinanceError(
      "The loopback demo API is not reachable. Run start-demo.ps1 and retry.",
      503,
    );
  }
  if (!response.ok) {
    throw new DemoFinanceError("The synthetic credential exchange was refused.", 503);
  }
  const body = (await response.json()) as Partial<CredentialMaterial>;
  if (!body.authorization || !body.readProof || !body.activityProof) {
    throw new DemoFinanceError("The synthetic credential response was incomplete.", 503);
  }
  return {
    authorization: body.authorization,
    readProof: body.readProof,
    activityProof: body.activityProof,
  };
}

async function financeCall<T>(
  context: DemoContext,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown } = { method: "GET" },
): Promise<T> {
  const material = await credentials(context.actor.key);
  const headers: Record<string, string> = {
    authorization: material.authorization,
    "x-hsf-session-proof": init.method === "POST" ? material.activityProof : material.readProof,
  };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(apiBase() + "/api/v1/pilot/finance/" + context.area.key + path, {
      method: init.method,
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new DemoFinanceError(
      "The loopback demo API did not answer. Check that the demo is running.",
      503,
    );
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const detail = typeof record.message === "string" ? record.message : "";
    if (response.status === 403) {
      throw new DemoFinanceError(
        context.actor.displayName +
          " is not permitted to perform this action in " +
          context.area.label +
          ". The backend denied the request (403). Switch to an authorized synthetic identity.",
        403,
      );
    }
    if (response.status === 404) {
      throw new DemoFinanceError("The record was not found in the selected synthetic scope.", 404);
    }
    if (response.status === 401) {
      throw new DemoFinanceError(
        "The synthetic session was not accepted. Restart the demo environment.",
        401,
      );
    }
    throw new DemoFinanceError(
      detail || "The demonstration request failed (" + response.status + ").",
      response.status,
    );
  }
  return body as T;
}

export type WorkbenchList = {
  readonly rows: readonly FinRequisitionListRow[];
};

export function loadRequisitions(context: DemoContext | null) {
  return financeCall<WorkbenchList>(requireContext(context), "/requisitions");
}

export function loadDashboard(context: DemoContext | null) {
  return financeCall<{ totals: FinDashboard | null }>(requireContext(context), "/dashboard");
}

export function loadCapabilities(context: DemoContext | null) {
  return financeCall<{ capabilities: FinCapabilities }>(requireContext(context), "/capabilities");
}

export async function loadRequisition(context: DemoContext | null, id: string) {
  const current = requireContext(context);
  const [detail, history, journal] = await Promise.all([
    financeCall<{ detail: FinRequisitionDetail }>(current, "/detail/" + encodeURIComponent(id)),
    financeCall<{ rows: readonly FinHistoryRow[] }>(
      current,
      "/requisitions/" + encodeURIComponent(id) + "/history",
    ),
    financeCall<{ rows: readonly FinJournalRow[] }>(
      current,
      "/requisitions/" + encodeURIComponent(id) + "/journal",
    ),
  ]);
  return { detail: detail.detail, history: history.rows, journal: journal.rows };
}

export function loadCashbook(context: DemoContext | null) {
  return financeCall<{ rows: readonly FinCashbookMovement[] }>(
    requireContext(context),
    "/cashbook/movements",
  );
}

export function createDemoRequisition(
  context: DemoContext,
  input: {
    reference: string;
    purpose: string;
    amount: string;
    idempotencyKey: string;
  },
) {
  return financeCall<{ requisitionId: string }>(context, "/requisitions", {
    method: "POST",
    body: input,
  });
}

export type RequisitionAction = "submit" | "review" | "approve" | "pay" | "verify" | "post";

export function actOnDemoRequisition(
  context: DemoContext,
  requisitionId: string,
  action: RequisitionAction,
  idempotencyKey: string,
) {
  return financeCall<{ action: string }>(
    context,
    "/requisitions/" + encodeURIComponent(requisitionId) + "/" + action,
    { method: "POST", body: { idempotencyKey } },
  );
}

export function submitDemoExpense(
  context: DemoContext,
  input: {
    requisitionId: string;
    amount: string;
    evidence: string;
    idempotencyKey: string;
  },
) {
  return financeCall<{ status: string }>(
    context,
    "/requisitions/" + encodeURIComponent(input.requisitionId) + "/expense",
    {
      method: "POST",
      body: {
        amount: input.amount,
        evidence: input.evidence,
        idempotencyKey: input.idempotencyKey,
      },
    },
  );
}

export function reverseDemoRequisition(
  context: DemoContext,
  input: {
    requisitionId: string;
    reason: string;
    idempotencyKey: string;
  },
) {
  return financeCall<{ status: string }>(
    context,
    "/requisitions/" + encodeURIComponent(input.requisitionId) + "/reverse",
    {
      method: "POST",
      body: { reason: input.reason, idempotencyKey: input.idempotencyKey },
    },
  );
}

export type DemoContact = {
  readonly actors: readonly { key: string; displayName: string; summary: string }[];
  readonly areas: readonly { key: string; label: string; description: string }[];
};
