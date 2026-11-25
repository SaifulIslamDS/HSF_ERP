import "server-only";
import { randomUUID } from "node:crypto";
import { localComOrigin, parseGoogleEmailAllowlist } from "@hsf/auth/google-admission";
import {
  comSessionApiPaths,
  createSessionTrust,
  sessionProofHeader,
  uuid,
  type SessionAction,
  type ErpSessionBinding,
} from "@hsf/auth/session-trust";
import { NextResponse, type NextRequest } from "next/server";
import { ComOrganizationProfile } from "../components/com-organization-profile";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  comCallbackPath,
  comProfilePath,
  comSessionCookie,
  withNextComRequest,
  type ComStagingConfig,
} from "./com-profile.server";
import {
  PREVIEW_ACCESS_COOKIE,
  isPreviewGateEnabled,
  isPreviewSessionValid,
} from "./preview-access";

const startPath = "/auth/com/start";
const logoutPath = "/auth/com/logout";
const mfaPath = "/auth/com/mfa";
const activityPath = "/auth/com/activity";
const pendingCookie = "__Host-hsf-com-mfa";
const pendingLifetimeMs = 300_000;
const authHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
};
const secureCookie = { path: "/", httpOnly: true, secure: true, sameSite: "lax" } as const;

interface PendingFlow {
  readonly binding: ErpSessionBinding;
  readonly expiresAt: number;
  busy: boolean;
}

function reject(status: number) {
  return new NextResponse(null, { status, headers: authHeaders });
}

function redirect(location: string) {
  return new NextResponse(null, { status: 303, headers: { ...authHeaders, Location: location } });
}

function expireCookie(response: NextResponse, name: string) {
  response.cookies.set(name, "", { ...secureCookie, maxAge: 0 });
}

function clearComSession(response: NextResponse, request: NextRequest) {
  for (const { name } of request.cookies.getAll()) {
    if (
      name === pendingCookie ||
      name === comSessionCookie ||
      name.startsWith(comSessionCookie + ".") ||
      name.startsWith(comSessionCookie + "-")
    ) {
      expireCookie(response, name);
    }
  }
  return response;
}

function sameSession(left: ErpSessionBinding, right: ErpSessionBinding) {
  return (
    left.issuer === right.issuer &&
    left.subject === right.subject &&
    left.providerSessionId === right.providerSessionId
  );
}

async function mfaInput(request: NextRequest) {
  if (request.headers.get("content-type") !== "application/json") return null;
  const text = await request.text();
  if (text.length > 256) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !payload ||
    typeof payload !== "object" ||
    !("factorId" in payload) ||
    !("code" in payload) ||
    typeof payload.factorId !== "string" ||
    !uuid.test(payload.factorId) ||
    typeof payload.code !== "string" ||
    !/^[0-9]{6}$/.test(payload.code)
  )
    return null;
  return { factorId: payload.factorId, code: payload.code };
}

export function createLocalComWebHandler(
  config: ComStagingConfig & { readonly sessionKey: Uint8Array },
  fetcher: typeof fetch,
) {
  if (process.env.NODE_ENV !== "test")
    throw new Error("Local COM web requires the test environment");
  const web = localComOrigin(config.webOrigin);
  const api = localComOrigin(config.apiOrigin);
  if (new Set([web, api, localComOrigin(config.supabaseOrigin)]).size !== 3) {
    throw new Error("Local COM requires three distinct origins");
  }
  if (!config.supabasePublishableKey.startsWith("sb_publishable_")) {
    throw new Error("Local COM requires a Supabase publishable key");
  }

  // Local-only server-side authentication transactions. The browser holds an opaque
  // handle. Restart discards unfinished flows without affecting durable ERP sessions.
  const pending = new Map<string, PendingFlow>();
  const trust = createSessionTrust(config.sessionKey);
  async function callApi(action: SessionAction, token: string, flowId?: string) {
    const bearer = "Bearer " + token;
    const response = await fetcher(api + comSessionApiPaths[action], {
      method: "POST",
      headers: {
        Authorization: bearer,
        [sessionProofHeader]: await trust.sign(action, bearer, flowId),
      },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return response.status === 204
      ? 204
      : [401, 403].includes(response.status)
        ? response.status
        : 503;
  }

  return async (request: NextRequest): Promise<NextResponse> => {
    if (process.env.NODE_ENV !== "test") return reject(404);
    const url = new URL(request.url);
    if (url.origin !== web) return reject(404);
    const path = url.pathname;
    if (
      ![startPath, comCallbackPath, logoutPath, comProfilePath, activityPath, mfaPath].includes(
        path,
      )
    ) {
      return reject(404);
    }
    if (
      [startPath, logoutPath, activityPath, mfaPath].includes(path) &&
      (request.method !== "POST" || request.headers.get("origin") !== web)
    )
      return reject(403);
    if (
      path !== logoutPath &&
      (!isPreviewGateEnabled() ||
        !isPreviewSessionValid(request.cookies.get(PREVIEW_ACCESS_COOKIE)?.value))
    )
      return reject(401);
    if (path !== logoutPath && !parseGoogleEmailAllowlist(process.env.HSF_ALLOWED_GOOGLE_EMAILS)) {
      return path === comProfilePath ? clearComSession(reject(503), request) : reject(503);
    }
    for (const [id, flow] of pending) {
      if (flow.expiresAt <= Date.now()) pending.delete(id);
    }
    const flowId = request.cookies.get(pendingCookie)?.value;
    let nextFlowId: string | undefined;

    try {
      const response = await withNextComRequest(
        config,
        request,
        async (access) => {
          if (path === startPath) return access.startGoogle(request);
          if (path === logoutPath) {
            const session = await access.currentSession(false);
            if (!session || session.assurance !== "aal2") return reject(401);
            const result = await callApi("logout", session.token);
            if (result !== 204) return reject(result);
            if (flowId) pending.delete(flowId);
            await access.logout(request);
            return redirect(web + comProfilePath);
          }

          if (path === comCallbackPath) {
            const response = await access.completeGoogle(request);
            if (response.status !== 303) return response;
            const session = access.exchangedSession();
            if (!session) return reject(401);
            const id = randomUUID();
            if (flowId) pending.delete(flowId);
            if (session.assurance === "aal2") {
              const result = await callApi("issue", session.token, id);
              return result === 204 ? response : reject(result);
            }
            if (pending.size >= 100) return reject(503);
            pending.set(id, {
              binding: {
                issuer: session.issuer,
                subject: session.subject,
                providerSessionId: session.providerSessionId,
              },
              busy: false,
              expiresAt: Date.now() + pendingLifetimeMs,
            });
            nextFlowId = id;
            return reject(202);
          }

          if (path === mfaPath) {
            const flow = flowId ? pending.get(flowId) : undefined;
            const input = await mfaInput(request);
            if (!input) return reject(400);
            if (!flowId || !flow || flow.busy || pending.get(flowId) !== flow) return reject(401);
            flow.busy = true;
            try {
              const initial = await access.currentSession();
              if (!initial || !sameSession(flow.binding, initial)) return reject(401);
              const verified = await access.completeMfa(input.factorId, input.code);
              if (
                !verified ||
                verified.assurance !== "aal2" ||
                !sameSession(flow.binding, verified) ||
                pending.get(flowId) !== flow ||
                flow.expiresAt <= Date.now()
              )
                return reject(401);
              pending.delete(flowId);
              const result = await callApi("issue", verified.token, flowId);
              return result === 204 ? redirect(web + comProfilePath) : reject(result);
            } finally {
              flow.busy = false;
            }
          }

          if (path === activityPath) {
            const session = await access.currentSession();
            if (!session || session.assurance !== "aal2") return reject(401);
            const result = await callApi("activity", session.token);
            return result === 204 ? redirect(web + comProfilePath) : reject(result);
          }

          if (request.method !== "GET") return reject(405);
          const result = await access.loadProfile();
          if (result.state !== "allowed") {
            return reject({ "signed-out": 401, denied: 403, unavailable: 503 }[result.state]);
          }
          const profile = renderToStaticMarkup(createElement(ComOrganizationProfile, { result }));
          const activity =
            '<form method="post" action="' +
            activityPath +
            '"><button type="submit">Continue profile</button></form>';
          return new Response(profile + activity, {
            headers: { ...authHeaders, "Content-Type": "text/html; charset=utf-8" },
          });
        },
        fetcher,
      );

      if (path === comCallbackPath && response.status === 202 && nextFlowId) {
        response.cookies.set(pendingCookie, nextFlowId, {
          ...secureCookie,
          maxAge: pendingLifetimeMs / 1000,
        });
        return response;
      }
      if (path === comCallbackPath || path === mfaPath) {
        if (response.status !== 303) return reject(response.status);
        expireCookie(response, pendingCookie);
      }
      if (path === logoutPath && response.status === 303) {
        return clearComSession(redirect(web + comProfilePath), request);
      }
      if (path === comProfilePath && response.status === 403) {
        return clearComSession(reject(403), request);
      }
      return response;
    } catch {
      return reject(503);
    }
  };
}
