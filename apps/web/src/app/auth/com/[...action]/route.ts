import type { NextRequest } from "next/server";
import {
  classifyAuthStartConfigError,
  logAuthStartFailure,
} from "@/lib/auth-start-diagnostics.server";
import { hostedComHandler } from "@/lib/hosted-com.server";

export const dynamic = "force-dynamic";

const unavailable = () =>
  new Response(null, {
    status: 503,
    headers: { "Cache-Control": "private, no-store, max-age=0", "Referrer-Policy": "no-referrer" },
  });

async function handle(request: NextRequest): Promise<Response> {
  const isStartPost = request.method === "POST" && request.nextUrl.pathname === "/auth/com/start";
  let handler: ReturnType<typeof hostedComHandler>;
  try {
    handler = hostedComHandler();
  } catch (error) {
    logAuthStartFailure("AUTH_START_CONFIG", classifyAuthStartConfigError(error));
    return unavailable();
  }
  if (!handler) {
    if (isStartPost) {
      logAuthStartFailure("AUTH_START_CONFIG", "institutional_auth_disabled");
    }
    return new Response(null, { status: 404 });
  }
  return handler(request);
}

export const GET = handle;
export const POST = handle;
