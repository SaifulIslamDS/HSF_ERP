"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { findDemoActor, findDemoArea } from "@hsf/database/demo-fixtures";
import {
  actOnDemoRequisition,
  createDemoRequisition,
  DemoFinanceError,
  DEMO_ACTOR_COOKIE,
  DEMO_AREA_COOKIE,
  getDemoContext,
  isDemoEnabled,
  reverseDemoRequisition,
  submitDemoExpense,
  type RequisitionAction,
} from "@/lib/demo-finance.server";
import type { DemoActionState } from "@/components/finance-workbench/types";

const actions: readonly RequisitionAction[] = [
  "submit",
  "review",
  "approve",
  "pay",
  "verify",
  "post",
];

function text(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function errorMessage(error: unknown): string {
  if (error instanceof DemoFinanceError) return error.message;
  return "The synthetic demonstration request failed.";
}

function key(formData: FormData): string {
  const supplied = text(formData, "idempotencyKey");
  return /^[A-Za-z0-9_-]{8,128}$/.test(supplied) ? supplied : randomUUID();
}

const allowedReturnPrefixes = ["/finance/workbench", "/dashboard", "/development/blueprint"];

function safeReturnTo(value: string): string {
  const internal = value.startsWith("/") && !value.startsWith("//") && !value.includes("\\");
  if (!internal || !allowedReturnPrefixes.some((prefix) => value.startsWith(prefix))) {
    return "/finance/workbench";
  }
  return value;
}

export async function setDemoContext(
  _previous: DemoActionState,
  formData: FormData,
): Promise<DemoActionState> {
  if (!isDemoEnabled()) return { error: "The local synthetic demo is not enabled." };
  const actor = findDemoActor(text(formData, "actor"));
  const area = findDemoArea(text(formData, "area"));
  if (!actor || !area) return { error: "Choose a valid synthetic identity and scope." };
  const jar = await cookies();
  const options = {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: 8 * 60 * 60,
  };
  jar.set(DEMO_ACTOR_COOKIE, actor.key, options);
  jar.set(DEMO_AREA_COOKIE, area.key, options);
  const returnTo = safeReturnTo(text(formData, "returnTo"));
  revalidatePath("/finance/workbench", "layout");
  redirect(returnTo);
}

export async function createRequisitionAction(
  _previous: DemoActionState,
  formData: FormData,
): Promise<DemoActionState> {
  const context = await getDemoContext();
  if (!context) return { error: "The local synthetic demo is not enabled." };
  const reference = text(formData, "reference");
  const purpose = text(formData, "purpose");
  const amount = text(formData, "amount");
  if (reference.length < 3 || reference.length > 64) {
    return { error: "Enter a reference between 3 and 64 characters." };
  }
  if (purpose.length < 3 || purpose.length > 512) {
    return { error: "Enter a purpose between 3 and 512 characters." };
  }
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
    return { error: "Enter a positive amount with at most two decimal places." };
  }
  let requisitionId: string;
  try {
    const created = await createDemoRequisition(context, {
      reference,
      purpose,
      amount,
      idempotencyKey: key(formData),
    });
    requisitionId = created.requisitionId;
  } catch (error) {
    return { error: errorMessage(error) };
  }
  revalidatePath("/finance/workbench", "layout");
  redirect("/finance/workbench/requisitions/" + requisitionId);
}

export async function runRequisitionAction(
  _previous: DemoActionState,
  formData: FormData,
): Promise<DemoActionState> {
  const context = await getDemoContext();
  if (!context) return { error: "The local synthetic demo is not enabled." };
  const id = text(formData, "requisitionId");
  const action = text(formData, "action") as RequisitionAction;
  if (!id || !actions.includes(action)) {
    return { error: "The requested workflow action is not recognized." };
  }
  try {
    await actOnDemoRequisition(context, id, action, key(formData));
    revalidatePath("/finance/workbench", "layout");
    return { ok: true, message: "The workflow action completed." };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

export async function submitExpenseAction(
  _previous: DemoActionState,
  formData: FormData,
): Promise<DemoActionState> {
  const context = await getDemoContext();
  if (!context) return { error: "The local synthetic demo is not enabled." };
  const id = text(formData, "requisitionId");
  const amount = text(formData, "amount");
  const evidence = text(formData, "evidence");
  if (!id) return { error: "The requisition was not identified." };
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
    return { error: "Enter a positive expense amount with at most two decimal places." };
  }
  if (evidence.length < 3 || evidence.length > 512) {
    return { error: "Enter a synthetic evidence reference between 3 and 512 characters." };
  }
  try {
    await submitDemoExpense(context, {
      requisitionId: id,
      amount,
      evidence,
      idempotencyKey: key(formData),
    });
    revalidatePath("/finance/workbench", "layout");
    return { ok: true, message: "The synthetic expense was submitted." };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

export async function reverseRequisitionAction(
  _previous: DemoActionState,
  formData: FormData,
): Promise<DemoActionState> {
  const context = await getDemoContext();
  if (!context) return { error: "The local synthetic demo is not enabled." };
  const id = text(formData, "requisitionId");
  const reason = text(formData, "reason");
  if (!id) return { error: "The requisition was not identified." };
  if (reason.length < 3 || reason.length > 512) {
    return { error: "Enter a synthetic reversal reason between 3 and 512 characters." };
  }
  try {
    await reverseDemoRequisition(context, {
      requisitionId: id,
      reason,
      idempotencyKey: key(formData),
    });
    revalidatePath("/finance/workbench", "layout");
    return { ok: true, message: "The voucher was reversed." };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}
