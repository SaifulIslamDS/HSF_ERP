import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { comOrigin, localComOrigin, parseGoogleEmailAllowlist } from "@hsf/auth/google-admission";
import { createEs256Verifier } from "@hsf/auth/es256";
import {
  comEnvironment,
  flowLifetimeMs,
  synchronizedGoogleRoster,
  type ComFlow,
  type ComFlowKey,
  type ComFlowStore,
  type ReadEnrollmentRoster,
} from "@hsf/auth/com-integration";
import {
  comSessionApiPaths,
  createSessionTrust,
  sessionExpiryHeader,
  sessionProofHeader,
  uuid,
  type SessionAction,
  type ErpSessionBinding,
  type FlowIssuance,
  type CompletionEvidence,
} from "@hsf/auth/session-trust";
import { NextResponse, type NextRequest } from "next/server";
import { renderComProfileHtml } from "./com-profile-html";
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
import {
  classifyFlowStoreFailure,
  classifyRosterStageFailure,
  classifyUnexpectedStartFailure,
  logAuthStartFailure,
  logAuthStartSuccess,
  validateStartCallbackLocation,
} from "./auth-start-diagnostics.server";
import {
  erpEntryLoading,
  renderErpEntry,
  type ErpEntryState,
  type ErpMfaEnrollment,
  type ErpMfaPending,
} from "./erp-entry";
import { logAuthMfaRejection } from "./auth-mfa-diagnostics.server";
import type {
  AuthMfaFailureClassification,
  AuthMfaOriginState,
  AuthMfaPendingFlowState,
  AuthMfaRejectionDetails,
  AuthMfaSecFetchSite,
  AuthMfaSessionAal,
  AuthMfaStage,
} from "./auth-mfa-diagnostics.server";

const startPath = "/auth/com/start";
const logoutPath = "/auth/com/logout";
const mfaPath = "/auth/com/mfa";
const activityPath = "/auth/com/activity";
const pendingCookie = "__Host-hsf-com-mfa";
const pendingLifetimeMs = 300_000;
const dashboardPath = "/dashboard";
const authHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
};
const formAuthHeaders = {
  ...authHeaders,
  "Referrer-Policy": "same-origin",
};
const formEntryStates = new Set<ErpEntryState>([
  "sign-in",
  "mfa",
  "mfa-setup",
  "mfa-pending",
  "mfa-enroll",
]);
const secureCookie = { path: "/", httpOnly: true, secure: true, sameSite: "lax" } as const;
const loadingHash = createHash("sha256").update(erpEntryLoading).digest("base64");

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

function clearComSession(
  response: NextResponse,
  request: NextRequest,
  sessionCookie = comSessionCookie,
  mfaCookie = pendingCookie,
) {
  for (const { name } of request.cookies.getAll()) {
    if (
      name === mfaCookie ||
      name === sessionCookie ||
      name.startsWith(sessionCookie + ".") ||
      name.startsWith(sessionCookie + "-")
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

function callbackFlowId(pkceId: string) {
  return createHash("sha256")
    .update("com-callback:" + pkceId)
    .digest("hex")
    .slice(0, 32)
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

type MfaInput =
  | { readonly action: "verify"; readonly code: string; readonly factorId: string | null }
  | { readonly action: "start"; readonly code: null; readonly factorId: null }
  | { readonly action: "restart"; readonly code: null; readonly factorId: string | null };

async function mfaInput(request: NextRequest, operational: boolean): Promise<MfaInput | null> {
  const type = request.headers.get("content-type")?.split(";")[0];
  if (type !== (operational ? "application/x-www-form-urlencoded" : "application/json"))
    return null;
  const text = await request.text();
  if (text.length > 256) return null;
  if (operational) {
    const form = new URLSearchParams(text);
    const [actionValue, duplicateAction] = form.getAll("action");
    if (duplicateAction) return null;
    const action = actionValue ?? "verify";
    if (action !== "verify" && action !== "start" && action !== "restart") return null;
    const [code, duplicateCode] = form.getAll("code");
    const [factorId, duplicateFactor] = form.getAll("factorId");
    if (duplicateFactor) return null;
    if (factorId !== undefined && (!factorId || !uuid.test(factorId))) return null;
    if (action === "start") {
      if (code !== undefined || duplicateCode || factorId !== undefined) return null;
      return { action: "start", code: null, factorId: null };
    }
    if (action === "restart") {
      if (code !== undefined || duplicateCode || factorId === undefined) return null;
      return { action: "restart", code: null, factorId };
    }
    if (!code || duplicateCode || !/^[0-9]{6}$/.test(code)) return null;
    return { action: "verify", code, factorId: factorId ?? null };
  }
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
  return { action: "verify", factorId: payload.factorId, code: payload.code };
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function entry(
  state: ErpEntryState,
  status: number,
  enrollment?: ErpMfaEnrollment,
  pending?: ErpMfaPending,
) {
  const imageSource = state === "mfa-enroll" ? "img-src 'self' data:" : "img-src 'self'";
  return new NextResponse(renderErpEntry(state, enrollment, pending), {
    status,
    headers: {
      ...(formEntryStates.has(state) ? formAuthHeaders : authHeaders),
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; " +
        imageSource +
        "; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; script-src 'sha256-" +
        loadingHash +
        "'",
    },
  });
}

export function createLocalComWebHandler(
  config: ComStagingConfig & {
    readonly sessionKey: Uint8Array;
    /**
     * `test` is the accepted disposable composition. `hosted` is the
     * separately authorized institutional pilot and only builds under the
     * production runtime.
     */
    readonly runtime?: "test" | "hosted";
    readonly destinationPath?: string;
    readonly integration?: {
      readonly environment: string;
      readonly flowStore: ComFlowStore;
      readonly readEnrollmentRoster: ReadEnrollmentRoster;
    };
  },
  fetcher: typeof fetch,
) {
  if (config.runtime !== "hosted" && process.env.NODE_ENV !== "test")
    throw new Error("Local COM web requires the test environment");
  if (config.runtime === "hosted" && process.env.NODE_ENV !== "production")
    throw new Error("Hosted COM web requires the production runtime");
  // The disposable composition keeps the reserved `.invalid` isolation; the
  // hosted composition accepts the exact approved institutional origins.
  const origin = config.runtime === "hosted" ? comOrigin : localComOrigin;
  const web = origin(config.webOrigin);
  const api = origin(config.apiOrigin);
  if (new Set([web, api, origin(config.supabaseOrigin)]).size !== 3) {
    throw new Error("Local COM requires three distinct origins");
  }
  if (!config.supabasePublishableKey.startsWith("sb_publishable_")) {
    throw new Error("Local COM requires a Supabase publishable key");
  }

  function originState(origin: string | null): AuthMfaOriginState {
    if (origin === null) return "missing";
    if (origin === "null") return "null";
    if (origin === web) return "same_origin";
    try {
      const parsed = new URL(origin);
      return parsed.origin === origin ? "cross_origin" : "invalid";
    } catch {
      return "invalid";
    }
  }

  function secFetchSiteState(value: string | null): AuthMfaSecFetchSite {
    if (value === null) return "missing";
    return ["same-origin", "same-site", "cross-site", "none"].includes(value)
      ? (value as AuthMfaSecFetchSite)
      : "other";
  }

  function requestRejectionDetails(
    request: NextRequest,
    extra: AuthMfaRejectionDetails = {},
  ): AuthMfaRejectionDetails {
    const origin = request.headers.get("origin");
    const state = originState(origin);
    return {
      originState: state,
      originPresent: origin !== null,
      originNull: origin === "null",
      expectedOriginMatches: origin === web,
      secFetchSite: secFetchSiteState(request.headers.get("sec-fetch-site")),
      methodPost: request.method === "POST",
      csrfResult: request.method === "POST" && origin === web ? "origin_passed" : "origin_rejected",
      responseReferrerPolicy: "no-referrer",
      ...extra,
    };
  }

  function logMfaReject(
    stage: AuthMfaStage,
    classification: AuthMfaFailureClassification,
    request: NextRequest,
    extra: AuthMfaRejectionDetails = {},
  ) {
    logAuthMfaRejection(stage, classification, requestRejectionDetails(request, extra));
  }

  function originRejectClassification(request: NextRequest): AuthMfaFailureClassification {
    if (request.method !== "POST") return "method_not_post";
    const state = originState(request.headers.get("origin"));
    if (state === "missing") return "origin_missing";
    if (state === "null") return "origin_null";
    if (state === "cross_origin") return "origin_cross_origin";
    return "origin_invalid";
  }

  function flowCookieProblem(
    flowId: string | undefined,
    browser: string | undefined,
  ): { classification: AuthMfaFailureClassification; pendingFlow: AuthMfaPendingFlowState } | null {
    if (!flowId) {
      return {
        classification: "pending_flow_cookie_missing" as const,
        pendingFlow: "missing_cookie" as const,
      };
    }
    if (!uuid.test(flowId)) {
      return {
        classification: "pending_flow_cookie_invalid" as const,
        pendingFlow: "invalid_cookie" as const,
      };
    }
    if (!browser) {
      return {
        classification: "browser_cookie_missing" as const,
        pendingFlow: "missing_browser" as const,
      };
    }
    if (!uuid.test(browser)) {
      return {
        classification: "browser_cookie_invalid" as const,
        pendingFlow: "invalid_browser" as const,
      };
    }
    return null;
  }

  function sessionAalState(
    session: { readonly assurance: "aal1" | "aal2" } | null,
  ): AuthMfaSessionAal {
    return session ? session.assurance : "unknown";
  }

  // Preserve the original disposable-test composition for its accepted regression suite.
  const integration = config.integration;
  const legacyPending = integration ? null : new Map<string, PendingFlow>();
  const context =
    integration && comEnvironment({ ...config, environment: integration.environment });
  const contextHash = context ? digest(context) : "";
  const cookieSuffix = integration ? "-" + contextHash.slice(0, 16) : "";
  const scopedPending = pendingCookie + cookieSuffix;
  const browserCookie = "__Host-hsf-com-browser" + cookieSuffix;
  const completionCookie = "__Host-hsf-erp-completion" + cookieSuffix;
  const sessionCookie = integration
    ? "__Host-" + comSessionCookie + cookieSuffix
    : comSessionCookie;
  const callback = web + comCallbackPath;
  const destination = integration ? (config.destinationPath ?? dashboardPath) : comProfilePath;
  const trust = createSessionTrust(config.sessionKey, Date.now, context);
  const scopedConfig: ComStagingConfig = integration
    ? {
        ...config,
        environmentTrust: {
          verify: createEs256Verifier(
            origin(config.supabaseOrigin) + "/auth/v1",
            config.supabasePublishableKey,
            fetcher,
          ),
          readEnrollmentRoster: integration.readEnrollmentRoster,
          signRead: (bearer, completion) =>
            trust.sign("read", bearer, undefined, undefined, completion),
          authorizeRefresh: async (token, completion) =>
            (await callApi("refresh", token, undefined, undefined, completion)) === 204,
          cookieName: sessionCookie,
        },
      }
    : config;

  async function sendApi(
    action: Exclude<SessionAction, "read">,
    token: string,
    flowId?: string,
    flow?: FlowIssuance,
    completion?: CompletionEvidence,
  ) {
    const bearer = "Bearer " + token;
    const response = await fetcher(api + comSessionApiPaths[action], {
      method: "POST",
      headers: {
        Authorization: bearer,
        [sessionProofHeader]: await trust.sign(action, bearer, flowId, flow, completion),
      },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return response;
  }

  async function callApi(
    action: Exclude<SessionAction, "read">,
    token: string,
    flowId?: string,
    flow?: FlowIssuance,
    completion?: CompletionEvidence,
  ) {
    return apiStatus(await sendApi(action, token, flowId, flow, completion));
  }

  function apiStatus(response: Response) {
    return response.status === 204
      ? 204
      : [401, 403].includes(response.status)
        ? response.status
        : 503;
  }

  async function issueForFlow(session: ErpSessionBinding & { token: string }, flow: ComFlow) {
    if (!flow.identity || !sameSession(flow.identity, session) || flow.expiresAt <= Date.now()) {
      return { status: 401 };
    }
    const credential = randomBytes(32).toString("base64url");
    const response = await sendApi("issue", session.token, flow.id, {
      expiresAt: flow.expiresAt,
      providerSessionId: session.providerSessionId,
      browserDigest: flow.browserDigest,
      completionDigest: digest(credential),
    });
    const status = apiStatus(response);
    if (status !== 204) return { status };
    const now = Date.now();
    if (flow.expiresAt <= now) return { status: 401 };
    const expiry = response.headers.get(sessionExpiryHeader) ?? "";
    const expiresAt = Number(expiry);
    if (!/^[1-9][0-9]{12}$/.test(expiry) || expiresAt <= now || expiresAt > now + 28_801_000)
      return { status: 503 };
    return { status, delivered: { credential, expiresAt, deadline: flow.expiresAt } };
  }

  return async (request: NextRequest): Promise<NextResponse> => {
    if (config.runtime !== "hosted" && process.env.NODE_ENV !== "test") return reject(404);
    const url = new URL(request.url);
    const path = url.pathname;
    if (url.origin !== web) {
      if (path === mfaPath) {
        logMfaReject("origin", "request_origin_mismatch", request, {
          expectedOriginMatches: false,
          csrfResult: "origin_rejected",
          pendingFlow: "not_checked",
        });
      }
      return reject(404);
    }
    if (
      ![startPath, comCallbackPath, logoutPath, comProfilePath, activityPath, mfaPath].includes(
        path,
      ) &&
      !(integration && (path === "/" || path === dashboardPath || path === destination))
    ) {
      return reject(404);
    }
    if (
      [startPath, logoutPath, activityPath, mfaPath].includes(path) &&
      !(integration && path === mfaPath && request.method === "GET") &&
      (request.method !== "POST" || request.headers.get("origin") !== web)
    ) {
      if (path === mfaPath) {
        logMfaReject("origin", originRejectClassification(request), request, {
          pendingFlow: "not_checked",
        });
      }
      return reject(403);
    }
    if (
      !integration &&
      path !== logoutPath &&
      (!isPreviewGateEnabled() ||
        !isPreviewSessionValid(request.cookies.get(PREVIEW_ACCESS_COOKIE)?.value))
    )
      return reject(401);
    if (
      !integration &&
      path !== logoutPath &&
      !parseGoogleEmailAllowlist(process.env.HSF_ALLOWED_GOOGLE_EMAILS)
    ) {
      return path === comProfilePath ? clearComSession(reject(503), request) : reject(503);
    }
    for (const [id, flow] of legacyPending ?? []) {
      if (flow.expiresAt <= Date.now()) legacyPending?.delete(id);
    }
    const flowId = request.cookies.get(scopedPending)?.value;
    const browser = request.cookies.get(browserCookie)?.value;
    const candidate = request.cookies.get(completionCookie)?.value;
    const completion =
      integration &&
      browser &&
      uuid.test(browser) &&
      candidate &&
      /^[A-Za-z0-9_-]{43}$/.test(candidate) &&
      Buffer.from(candidate, "base64url").toString("base64url") === candidate
        ? { browserDigest: digest(browser), completionDigest: digest(candidate) }
        : undefined;
    let nextBrowser: string | undefined;
    let nextFlowId: string | undefined;
    let delivered: { credential: string; expiresAt: number; deadline: number } | undefined;
    async function finish(session: ErpSessionBinding & { token: string }, flow: ComFlow) {
      const issued = await issueForFlow(session, flow);
      if (!issued.delivered) {
        if (path === mfaPath) {
          logMfaReject(
            "issue",
            issued.status === 401 || issued.status === 403
              ? "session_issue_rejected"
              : "session_issue_unavailable",
            request,
            { pendingFlow: "valid", sessionPresent: true, sessionAal: "aal2" },
          );
        }
        return reject(issued.status);
      }
      delivered = issued.delivered;
      return redirect(web + destination);
    }
    function flowKey(id: string, phase: ComFlowKey["phase"], browserId: string): ComFlowKey {
      if (!integration) throw new Error("COM environment missing");
      return {
        id,
        phase,
        environment: integration.environment,
        context: contextHash,
        callback,
        browserDigest: digest(browserId),
      };
    }

    let startFailureLogged = false;
    try {
      if (integration && ["/", startPath].includes(path)) {
        try {
          await synchronizedGoogleRoster(
            process.env.HSF_ALLOWED_GOOGLE_EMAILS,
            integration.readEnrollmentRoster,
          );
        } catch (error) {
          if (path === startPath) {
            const failure = classifyRosterStageFailure(error);
            logAuthStartFailure(failure.diagnostic, failure.classification);
            startFailureLogged = true;
          }
          throw error;
        }
        if (path === "/") return request.method === "GET" ? entry("sign-in", 200) : reject(405);
      }
      const response = await withNextComRequest(
        scopedConfig,
        request,
        async (access) => {
          if (path === startPath) {
            const response = await access.startGoogle(request);
            if (!integration || response.status !== 303) return response;
            const validation = validateStartCallbackLocation(
              response.headers.get("location"),
              callback,
            );
            if (!validation.ok) {
              logAuthStartFailure("AUTH_START_CALLBACK_VALIDATION", validation.classification);
              startFailureLogged = true;
              return reject(503);
            }
            const id = validation.flowId;
            const browserId = browser && uuid.test(browser) ? browser : randomUUID();
            let created: boolean;
            try {
              created = await integration.flowStore.create({
                ...flowKey(callbackFlowId(id), "callback", browserId),
                expiresAt: Date.now() + flowLifetimeMs,
                identity: null,
              });
            } catch (error) {
              const failure = classifyFlowStoreFailure(error);
              logAuthStartFailure(failure.diagnostic, failure.classification);
              startFailureLogged = true;
              throw error;
            }
            if (!created) {
              logAuthStartFailure("AUTH_START_FLOW_CREATE", "flow_rejected");
              startFailureLogged = true;
              return reject(503);
            }
            if (browserId !== browser) nextBrowser = browserId;
            logAuthStartSuccess();
            return response;
          }
          if (path === logoutPath) {
            const session = await access.currentSession(false);
            if (!session || session.assurance !== "aal2") return reject(401);
            const result = await callApi("logout", session.token);
            if (result !== 204) return reject(result);
            if (flowId) legacyPending?.delete(flowId);
            await access.logout(request);
            return redirect(web + (integration ? "/sign-in" : comProfilePath));
          }

          if (path === comCallbackPath) {
            let original: ComFlow | null = null;
            if (integration) {
              const ids = url.searchParams.getAll("sb_flow_id");
              const codes = url.searchParams.getAll("code");
              if (
                request.method !== "GET" ||
                url.searchParams.has("error") ||
                !browser ||
                !uuid.test(browser) ||
                ids.length !== 1 ||
                !ids[0] ||
                !/^[A-Za-z0-9_-]{8,64}$/.test(ids[0]) ||
                codes.length !== 1 ||
                !codes[0] ||
                codes[0].length > 1024
              )
                return reject(400);
              original = await integration.flowStore.consume(
                flowKey(callbackFlowId(ids[0]), "callback", browser),
              );
              if (!original || original.expiresAt <= Date.now()) return reject(401);
            }
            const response = await access.completeGoogle(request);
            if (response.status !== 303) return response;
            const session = access.exchangedSession();
            if (!session || (original && original.expiresAt <= Date.now())) return reject(401);
            if (flowId) legacyPending?.delete(flowId);
            const binding = {
              issuer: session.issuer,
              subject: session.subject,
              providerSessionId: session.providerSessionId,
            };
            if (integration) {
              if (!original) return reject(401);
              const finalKey = { ...original, phase: "mfa" as const };
              if (
                !(await integration.flowStore.create({
                  ...finalKey,
                  identity: binding,
                }))
              )
                return reject(503);
              if (session.assurance === "aal2") {
                const claimed = await integration.flowStore.consume(finalKey);
                return claimed ? finish(session, claimed) : reject(401);
              }
              if (original.expiresAt <= Date.now()) return reject(401);
              nextFlowId = original.id;
              return redirect(web + mfaPath);
            }
            const id = randomUUID();
            if (session.assurance === "aal2") {
              const result = await callApi("issue", session.token, id);
              return result === 204 ? response : reject(result);
            }
            if (!legacyPending || legacyPending.size >= 100) return reject(503);
            legacyPending.set(id, {
              binding,
              busy: false,
              expiresAt: Date.now() + pendingLifetimeMs,
            });
            nextFlowId = id;
            return reject(202);
          }

          if (path === mfaPath) {
            if (integration && request.method === "GET") {
              const initial = await access.currentSession();
              if (initial?.assurance !== "aal1") {
                logMfaReject("session", initial ? "insufficient_aal" : "session_missing", request, {
                  sessionPresent: initial !== null,
                  sessionAal: sessionAalState(initial),
                });
                return entry("denied", 401);
              }
              const flowProblem = flowCookieProblem(flowId, browser);
              if (flowProblem) {
                logMfaReject("flow", flowProblem.classification, request, {
                  pendingFlow: flowProblem.pendingFlow,
                  sessionPresent: true,
                  sessionAal: initial.assurance,
                });
                return entry("denied", 401);
              }
              const factors = await access.listTotpFactors();
              if (factors.state !== "ok") {
                logMfaReject("factors", factors.failure.classification, request, {
                  pendingFlow: "valid",
                  sessionPresent: true,
                  sessionAal: initial.assurance,
                });
                return factors.failure.unavailable
                  ? entry("unavailable", 503)
                  : entry("denied", 401);
              }
              if (factors.verifiedIds.length > 0) return entry("mfa", 200);
              const pendingFactorId = factors.unverifiedIds[0];
              if (pendingFactorId) {
                return entry("mfa-pending", 200, undefined, { factorId: pendingFactorId });
              }
              return entry("mfa-setup", 200);
            }
            const input = await mfaInput(request, !!integration);
            if (!input) {
              logMfaReject("request", "request_invalid", request, { pendingFlow: "not_checked" });
              return reject(400);
            }
            if (integration) {
              const flowProblem = flowCookieProblem(flowId, browser);
              if (flowProblem) {
                logMfaReject("flow", flowProblem.classification, request, {
                  pendingFlow: flowProblem.pendingFlow,
                });
                return reject(401);
              }
              if (input.action === "start" || input.action === "restart") {
                const initial = await access.currentSession();
                if (!initial) {
                  logMfaReject("session", "session_missing", request, {
                    pendingFlow: "valid",
                    sessionPresent: false,
                    sessionAal: "unknown",
                  });
                  return reject(401);
                }
                if (initial.assurance !== "aal1") {
                  logMfaReject("session", "insufficient_aal", request, {
                    pendingFlow: "valid",
                    sessionPresent: true,
                    sessionAal: initial.assurance,
                  });
                  return reject(401);
                }
                if (input.action === "start") {
                  const enrollment = await access.beginTotpEnrollment();
                  if (enrollment.state === "failed") {
                    logMfaReject("enroll", enrollment.failure.classification, request, {
                      pendingFlow: "valid",
                      sessionPresent: true,
                      sessionAal: initial.assurance,
                      ...(enrollment.failure.details ?? {}),
                    });
                    return enrollment.failure.unavailable
                      ? entry("unavailable", 503)
                      : entry("denied", 401);
                  }
                  if (enrollment.state === "existing") return entry("mfa", 200);
                  if (enrollment.state === "pending") {
                    return entry("mfa-pending", 200, undefined, {
                      factorId: enrollment.factorId,
                    });
                  }
                  return entry("mfa-enroll", 200, {
                    factorId: enrollment.factorId,
                    qrCode: enrollment.qrCode,
                    secret: enrollment.secret,
                  });
                }
                const restarted = await access.restartTotpEnrollment(input.factorId);
                if (restarted.state === "failed") {
                  logMfaReject("enroll", restarted.failure.classification, request, {
                    pendingFlow: "valid",
                    sessionPresent: true,
                    sessionAal: initial.assurance,
                    ...(restarted.failure.details ?? {}),
                  });
                  return restarted.failure.unavailable
                    ? entry("unavailable", 503)
                    : entry("denied", 401);
                }
                if (restarted.state === "existing") return entry("mfa", 200);
                return entry("mfa-setup", 200);
              }
              const claimed = await integration.flowStore.consume(
                flowKey(flowId!, "mfa", browser!),
              );
              if (!claimed) {
                logMfaReject("flow", "pending_flow_invalid", request, {
                  pendingFlow: "not_found",
                });
                return reject(401);
              }
              if (claimed.expiresAt <= Date.now()) {
                logMfaReject("flow", "pending_flow_expired", request, {
                  pendingFlow: "expired",
                });
                return reject(401);
              }
              if (!claimed.identity) {
                logMfaReject("flow", "pending_flow_invalid", request, {
                  pendingFlow: "identity_mismatch",
                });
                return reject(401);
              }
              const initial = await access.currentSession();
              if (!initial) {
                logMfaReject("session", "session_missing", request, {
                  pendingFlow: "valid",
                  sessionPresent: false,
                  sessionAal: "unknown",
                });
                return reject(401);
              }
              if (initial.assurance !== "aal1") {
                logMfaReject("session", "insufficient_aal", request, {
                  pendingFlow: "valid",
                  sessionPresent: true,
                  sessionAal: initial.assurance,
                });
                return reject(401);
              }
              if (!sameSession(claimed.identity, initial)) {
                logMfaReject("session", "session_mismatch", request, {
                  pendingFlow: "identity_mismatch",
                  sessionPresent: true,
                  sessionAal: initial.assurance,
                });
                return reject(401);
              }
              const factors = await access.listTotpFactors();
              if (factors.state !== "ok") {
                logMfaReject("factors", factors.failure.classification, request, {
                  pendingFlow: "valid",
                  sessionPresent: true,
                  sessionAal: initial.assurance,
                });
                return reject(factors.failure.unavailable ? 503 : 401);
              }
              const allowedFactorIds =
                factors.verifiedIds.length > 0 ? factors.verifiedIds : factors.unverifiedIds;
              const factorId =
                input.factorId ?? factors.verifiedIds[0] ?? factors.unverifiedIds[0] ?? null;
              if (!factorId || !allowedFactorIds.includes(factorId)) {
                logMfaReject("factor", "factor_not_allowed", request, {
                  pendingFlow: "valid",
                  sessionPresent: true,
                  sessionAal: initial.assurance,
                });
                return reject(401);
              }
              const completion = await access.completeMfa(factorId, input.code);
              if (!completion.session) {
                logMfaReject(
                  "verify",
                  completion.failure?.classification ?? "verification_failed",
                  request,
                  {
                    pendingFlow: "valid",
                    sessionPresent: true,
                    sessionAal: initial.assurance,
                  },
                );
                return reject(completion.failure?.unavailable ? 503 : 401);
              }
              if (completion.session.assurance !== "aal2") {
                logMfaReject("session", "insufficient_aal", request, {
                  pendingFlow: "valid",
                  sessionPresent: true,
                  sessionAal: completion.session.assurance,
                });
                return reject(401);
              }
              if (!sameSession(claimed.identity, completion.session)) {
                logMfaReject("session", "session_mismatch", request, {
                  pendingFlow: "identity_mismatch",
                  sessionPresent: true,
                  sessionAal: completion.session.assurance,
                });
                return reject(401);
              }
              if (claimed.expiresAt <= Date.now()) {
                logMfaReject("flow", "pending_flow_expired", request, {
                  pendingFlow: "expired",
                  sessionPresent: true,
                  sessionAal: completion.session.assurance,
                });
                return reject(401);
              }
              return finish(completion.session, claimed);
            }
            if (input.action !== "verify") {
              logMfaReject("request", "request_invalid", request, { pendingFlow: "not_checked" });
              return reject(400);
            }
            const flow = flowId ? legacyPending?.get(flowId) : undefined;
            if (
              !flowId ||
              !flow ||
              flow.busy ||
              legacyPending?.get(flowId) !== flow ||
              !input.factorId
            ) {
              logMfaReject(
                "flow",
                !flowId
                  ? "pending_flow_cookie_missing"
                  : !flow
                    ? "pending_flow_invalid"
                    : flow.busy || legacyPending?.get(flowId) !== flow
                      ? "pending_flow_invalid"
                      : "factor_not_allowed",
                request,
                { pendingFlow: !flowId ? "missing_cookie" : "not_found" },
              );
              return reject(401);
            }
            flow.busy = true;
            try {
              const initial = await access.currentSession();
              if (!initial) {
                logMfaReject("session", "session_missing", request, {
                  pendingFlow: "valid",
                  sessionPresent: false,
                  sessionAal: "unknown",
                });
                return reject(401);
              }
              if (!sameSession(flow.binding, initial)) {
                logMfaReject("session", "session_mismatch", request, {
                  pendingFlow: "identity_mismatch",
                  sessionPresent: true,
                  sessionAal: initial.assurance,
                });
                return reject(401);
              }
              const completion = await access.completeMfa(input.factorId, input.code);
              if (!completion.session) {
                logMfaReject(
                  "verify",
                  completion.failure?.classification ?? "verification_failed",
                  request,
                  {
                    pendingFlow: "valid",
                    sessionPresent: true,
                    sessionAal: initial.assurance,
                  },
                );
                return reject(completion.failure?.unavailable ? 503 : 401);
              }
              if (completion.session.assurance !== "aal2") {
                logMfaReject("session", "insufficient_aal", request, {
                  pendingFlow: "valid",
                  sessionPresent: true,
                  sessionAal: completion.session.assurance,
                });
                return reject(401);
              }
              if (
                !sameSession(flow.binding, completion.session) ||
                legacyPending?.get(flowId) !== flow ||
                flow.expiresAt <= Date.now()
              ) {
                logMfaReject(
                  "session",
                  !sameSession(flow.binding, completion.session)
                    ? "session_mismatch"
                    : "pending_flow_expired",
                  request,
                  {
                    pendingFlow:
                      legacyPending?.get(flowId) !== flow || flow.expiresAt <= Date.now()
                        ? "expired"
                        : "identity_mismatch",
                    sessionPresent: true,
                    sessionAal: completion.session.assurance,
                  },
                );
                return reject(401);
              }
              legacyPending?.delete(flowId);
              const result = await callApi("issue", completion.session.token, flowId);
              if (result !== 204) {
                logMfaReject(
                  "issue",
                  result === 401 || result === 403
                    ? "session_issue_rejected"
                    : "session_issue_unavailable",
                  request,
                  { pendingFlow: "valid", sessionPresent: true, sessionAal: "aal2" },
                );
              }
              return result === 204 ? redirect(web + comProfilePath) : reject(result);
            } finally {
              flow.busy = false;
            }
          }

          if (path === activityPath) {
            if (integration && !completion) return reject(401);
            const session = await access.currentSession();
            if (!session || session.assurance !== "aal2") return reject(401);
            const result = await callApi(
              "activity",
              session.token,
              undefined,
              undefined,
              completion,
            );
            return result === 204 ? redirect(web + destination) : reject(result);
          }

          if (request.method !== "GET") return reject(405);
          const result = await access.loadProfile(completion);
          if (result.state !== "allowed") {
            return reject({ "signed-out": 401, denied: 403, unavailable: 503 }[result.state]);
          }
          const profile = renderComProfileHtml(result);
          const activity =
            '<form method="post" action="' +
            activityPath +
            '"><button type="submit">Continue profile</button></form>';
          const signOut =
            '<form method="post" action="' +
            logoutPath +
            '"><button type="submit">Sign out</button></form>';
          const released =
            '<nav aria-label="Released modules"><h2>Released for this session</h2><ul><li>Organization profile</li></ul>' +
            "<p>No other module is released to this pilot. Every request is authorized by the API independently of this list.</p></nav>";
          return new Response(profile + released + activity + signOut, {
            headers: { ...authHeaders, "Content-Type": "text/html; charset=utf-8" },
          });
        },
        fetcher,
      );

      if (delivered && response.status === 303) {
        if (!browser || delivered.deadline <= Date.now()) {
          if (path === mfaPath) {
            logMfaReject(
              "flow",
              !browser ? "browser_cookie_missing" : "pending_flow_expired",
              request,
              { pendingFlow: !browser ? "missing_browser" : "expired" },
            );
          }
          return entry("denied", 401);
        }
        const options = { ...secureCookie, expires: new Date(delivered.expiresAt) };
        response.cookies.set(completionCookie, delivered.credential, options);
        response.cookies.set(browserCookie, browser, options);
      }
      if (nextBrowser && response.status === 303) {
        response.cookies.set(browserCookie, nextBrowser, {
          ...secureCookie,
          maxAge: flowLifetimeMs / 1000,
        });
      }
      if (path === comCallbackPath && nextFlowId && response.status === (integration ? 303 : 202)) {
        response.cookies.set(scopedPending, nextFlowId, {
          ...secureCookie,
          maxAge: pendingLifetimeMs / 1000,
        });
        return response;
      }
      if (path === comCallbackPath || path === mfaPath) {
        if (integration && path === mfaPath && request.method === "GET") return response;
        if (
          integration &&
          path === mfaPath &&
          request.method === "POST" &&
          (response.status === 200 || response.status === 503) &&
          response.headers.get("content-type")?.startsWith("text/html")
        ) {
          return response;
        }
        if (integration && response.status !== 303) {
          const denied = entry(response.status === 503 ? "unavailable" : "denied", response.status);
          if (path === mfaPath)
            return clearComSession(denied, request, sessionCookie, scopedPending);
          return denied;
        }
        if (response.status !== 303) return reject(response.status);
        expireCookie(response, scopedPending);
      }
      if (integration && path === logoutPath) expireCookie(response, completionCookie);
      if (path === logoutPath && response.status === 303) {
        const signedOut = clearComSession(
          redirect(web + (integration ? "/sign-in" : comProfilePath)),
          request,
          sessionCookie,
          scopedPending,
        );
        if (integration) expireCookie(signedOut, completionCookie);
        return signedOut;
      }
      if ([comProfilePath, destination].includes(path) && response.status === 403) {
        const denied = clearComSession(
          integration ? entry("denied", 403) : reject(403),
          request,
          sessionCookie,
          scopedPending,
        );
        if (integration) expireCookie(denied, completionCookie);
        return denied;
      }
      if (integration && path === destination && response.status === 401)
        return entry("denied", 401);
      if (integration && response.status === 503) return entry("unavailable", 503);
      return response;
    } catch (error) {
      if (path === startPath && !startFailureLogged) {
        const failure = classifyUnexpectedStartFailure(error);
        logAuthStartFailure(failure.diagnostic, failure.classification);
      }
      if (path === mfaPath) {
        logMfaReject("unexpected", "provider_error", request, { pendingFlow: "not_checked" });
      }
      const failure = integration ? entry("unavailable", 503) : reject(503);
      if (integration && path === logoutPath) expireCookie(failure, completionCookie);
      return failure;
    }
  };
}
