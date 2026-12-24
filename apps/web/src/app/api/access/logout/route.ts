import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { PREVIEW_ACCESS_COOKIE, PREVIEW_NO_STORE, createPublicUrl } from "@/lib/preview-access";

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === "production";
}

export function POST(request: NextRequest) {
  if (isProductionRuntime()) {
    return new NextResponse(null, {
      status: 404,
      headers: { "Cache-Control": PREVIEW_NO_STORE },
    });
  }

  const response = NextResponse.redirect(createPublicUrl("/access", request), 303);
  response.cookies.set({
    name: PREVIEW_ACCESS_COOKIE,
    value: "",
    httpOnly: true,
    secure: isProductionRuntime(),
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  response.headers.set("Cache-Control", PREVIEW_NO_STORE);
  return response;
}
