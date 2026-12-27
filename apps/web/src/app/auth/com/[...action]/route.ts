import type { NextRequest } from "next/server";
import {
  classifyAuthStartConfigError,
  logAuthStartFailure,
} from "@/lib/auth-start-diagnostics.server";
import { hostedComHandler } from "@/lib/hosted-com.server";
import { logAuthMfaRejection } from "@/lib/auth-mfa-diagnostics.server";

export const dynamic = "force-dynamic";

const unavailable = () =>
  new Response(null, {
    status: 503,
    headers: { "Cache-Control": "private, no-store, max-age=0", "Referrer-Policy": "no-referrer" },
  });

async function handle(request: NextRequest): Promise<Response> {
  const isStartPost = request.method === "POST" && request.nextUrl.pathname === "/auth/com/start";
  const isMfaRequest = request.nextUrl.pathname === "/auth/com/mfa";
  let handler: ReturnType<typeof hostedComHandler>;
  try {
    handler = hostedComHandler();
  } catch (error) {
    logAuthStartFailure("AUTH_START_CONFIG", classifyAuthStartConfigError(error));
    if (isMfaRequest) {
      logAuthMfaRejection("config", "configuration_invalid", {
        methodPost: request.method === "POST",
        pendingFlow: "not_checked",
      });
    }
    return unavailable();
  }
  if (!handler) {
    if (isStartPost) {
      logAuthStartFailure("AUTH_START_CONFIG", "institutional_auth_disabled");
    }
    if (isMfaRequest) {
      logAuthMfaRejection("config", "institutional_auth_disabled", {
        methodPost: request.method === "POST",
        pendingFlow: "not_checked",
      });
    }
    return new Response(null, { status: 404 });
  }
  return handler(request);
}

export const GET = handle;
export const POST = handle;
