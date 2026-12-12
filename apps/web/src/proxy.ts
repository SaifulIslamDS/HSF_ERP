import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { isInstitutionalSignInConfigured } from "./lib/institutional-sign-in";
import {
  PREVIEW_ACCESS_COOKIE,
  PREVIEW_NO_STORE,
  isPreviewGateEnabled,
  isPreviewSessionValid,
  safeReturnTo,
  createPublicUrl,
} from "./lib/preview-access";

const ACCESS_API_PATHS = new Set(["/api/access/verify", "/api/access/logout"]);

/**
 * The institutional pilot authenticates with Google and mandatory MFA, so its
 * own routes do not sit behind the temporary preview PIN. The PIN keeps
 * covering every other route. When the pilot is not configured these paths fall
 * through to the gate and remain unavailable.
 */
function isPilotPath(pathname: string): boolean {
  return pathname === "/sign-in" || pathname === "/dashboard" || pathname.startsWith("/auth/com/");
}

function isPublicAsset(pathname: string): boolean {
  return (
    pathname.startsWith("/_next/static/") ||
    pathname === "/_next/image" ||
    pathname.startsWith("/branding/") ||
    pathname === "/favicon.ico" ||
    pathname === "/icon.png"
  );
}

function withoutStorage(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", PREVIEW_NO_STORE);
  return response;
}

function accessRedirect(request: NextRequest): NextResponse {
  const requestedPath = `${request.nextUrl.pathname}${request.nextUrl.search}`;

  const url = createPublicUrl("/access", request);

  url.searchParams.set("returnTo", safeReturnTo(requestedPath));

  return NextResponse.redirect(url);
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isPublicAsset(pathname) || pathname === "/api/health") {
    return NextResponse.next();
  }

  if (ACCESS_API_PATHS.has(pathname)) return withoutStorage(NextResponse.next());

  if (!isPreviewGateEnabled()) {
    return NextResponse.next();
  }

  if (isPilotPath(pathname) && isInstitutionalSignInConfigured()) {
    return withoutStorage(NextResponse.next());
  }

  const token = request.cookies.get(PREVIEW_ACCESS_COOKIE)?.value;
  const hasPreviewAccess = isPreviewSessionValid(token);

  if (pathname === "/access") {
    if (!hasPreviewAccess) return withoutStorage(NextResponse.next());

    const returnTo = safeReturnTo(request.nextUrl.searchParams.get("returnTo"));
    return withoutStorage(NextResponse.redirect(createPublicUrl(returnTo, request)));
  }

  if (hasPreviewAccess) {
    return withoutStorage(NextResponse.next());
  }

  if (pathname.startsWith("/api/")) {
    return withoutStorage(
      NextResponse.json({ error: "HSF ERP preview access is required." }, { status: 401 }),
    );
  }

  return withoutStorage(accessRedirect(request));
}

export const config = {
  matcher: ["/((?!_next/static/|_next/image$).*)"],
};
