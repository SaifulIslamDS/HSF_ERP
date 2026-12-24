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
const INSTITUTIONAL_COMPLETION_PREFIX = "__Host-hsf-erp-completion";

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === "production";
}

/**
 * The institutional browser completion credential is an opaque 256-bit value.
 * The proxy only uses its presence to route to the page or handler that
 * performs the full environment, session, grant and release verification.
 */
function hasInstitutionalCompletion(request: NextRequest): boolean {
  return request.cookies
    .getAll()
    .some(
      ({ name, value }) =>
        name.startsWith(INSTITUTIONAL_COMPLETION_PREFIX) && /^[A-Za-z0-9_-]{43}$/.test(value),
    );
}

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

function redirectTo(pathname: string, request: NextRequest): NextResponse {
  return withoutStorage(NextResponse.redirect(createPublicUrl(pathname, request)));
}

function accessRedirect(request: NextRequest): NextResponse {
  const requestedPath = `${request.nextUrl.pathname}${request.nextUrl.search}`;

  const url = createPublicUrl("/access", request);

  url.searchParams.set("returnTo", safeReturnTo(requestedPath));

  return withoutStorage(NextResponse.redirect(url));
}

/**
 * Production entry: Google sign-in is the only login interface.
 *
 * The legacy PIN, its signed cookie and its verification/logout endpoints are
 * never honoured here. Missing institutional configuration fails closed to the
 * service-unavailable sign-in page instead of falling back to the PIN, demo
 * data or unauthenticated application access.
 */
function productionProxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;

  if (pathname === "/access" || pathname.startsWith("/access/")) {
    return redirectTo("/sign-in", request);
  }

  if (pathname === "/api/access" || pathname.startsWith("/api/access/")) {
    return withoutStorage(new NextResponse(null, { status: 404 }));
  }

  if (pathname === "/sign-in" || pathname.startsWith("/auth/com/")) {
    return withoutStorage(NextResponse.next());
  }

  const configured = isInstitutionalSignInConfigured();

  if (pathname === "/") {
    const destination =
      configured && hasInstitutionalCompletion(request) ? "/dashboard" : "/sign-in";
    return redirectTo(destination, request);
  }

  if (!configured) {
    if (pathname.startsWith("/api/")) {
      return withoutStorage(
        NextResponse.json({ error: "HSF ERP sign-in is unavailable." }, { status: 503 }),
      );
    }
    return redirectTo("/sign-in", request);
  }

  if (hasInstitutionalCompletion(request)) {
    return withoutStorage(NextResponse.next());
  }

  if (pathname.startsWith("/api/")) {
    return withoutStorage(
      NextResponse.json({ error: "HSF ERP sign-in is required." }, { status: 401 }),
    );
  }

  return redirectTo("/sign-in", request);
}

/**
 * Isolated non-production development and preview context. The temporary
 * preview PIN gate is preserved only outside production builds.
 */
function previewProxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;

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

  return accessRedirect(request);
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isPublicAsset(pathname) || pathname === "/api/health") {
    return NextResponse.next();
  }

  return isProductionRuntime() ? productionProxy(request) : previewProxy(request);
}

export const config = {
  matcher: ["/((?!_next/static/|_next/image$).*)"],
};
