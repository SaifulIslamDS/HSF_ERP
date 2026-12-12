import type { NextRequest } from "next/server";
import { hostedComHandler } from "@/lib/hosted-com.server";

export const dynamic = "force-dynamic";

const unavailable = () =>
  new Response(null, {
    status: 503,
    headers: { "Cache-Control": "private, no-store, max-age=0", "Referrer-Policy": "no-referrer" },
  });

async function handle(request: NextRequest): Promise<Response> {
  let handler: ReturnType<typeof hostedComHandler>;
  try {
    handler = hostedComHandler();
  } catch {
    return unavailable();
  }
  if (!handler) return new Response(null, { status: 404 });
  return handler(request);
}

export const GET = handle;
export const POST = handle;
