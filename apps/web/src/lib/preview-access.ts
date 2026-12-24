import { createHmac, timingSafeEqual } from "node:crypto";

export const PREVIEW_ACCESS_COOKIE = "hsf_erp_preview_access";
export const PREVIEW_NO_STORE = "private, no-store, max-age=0";
export const DEFAULT_PREVIEW_SESSION_HOURS = 12;
export const DEFAULT_PREVIEW_IDLE_MINUTES = 30;

const TOKEN_VERSION = "v1";

function accessPin(): string {
  return process.env.HSF_ERP_ACCESS_PIN?.trim() ?? "";
}

function explicitGateSetting(): string {
  return process.env.HSF_ERP_ACCESS_GATE_ENABLED?.trim().toLowerCase() ?? "";
}

export function isPreviewGateEnabled(): boolean {
  // Production is Google-only. The legacy preview PIN is retained only for
  // isolated non-production development and preview contexts.
  if (process.env.NODE_ENV === "production") return false;

  const explicit = explicitGateSetting();
  if (["0", "false", "off", "no"].includes(explicit)) return false;
  if (["1", "true", "on", "yes"].includes(explicit)) return true;

  // Do not force local contributors to configure the preview gate unless they
  // explicitly enable it or provide a PIN.
  return accessPin().length > 0;
}

function configuredSigningSecret(): string {
  return (
    process.env.HSF_ERP_ACCESS_SECRET?.trim() ||
    process.env.AUTH_SECRET?.trim() ||
    ""
  ).trim();
}

function isPlaceholderSecret(secret: string): boolean {
  const normalized = secret.toLowerCase();
  return (
    normalized.includes("replace-with") ||
    normalized.includes("change-me") ||
    normalized.includes("example")
  );
}

export function isPreviewSigningSecretConfigured(): boolean {
  const secret = configuredSigningSecret();
  const pin = accessPin();
  return secret.length >= 32 && secret !== pin && !isPlaceholderSecret(secret);
}

export function isPreviewGateConfigured(): boolean {
  return /^\d{6}$/.test(accessPin()) && isPreviewSigningSecretConfigured();
}

function previewDuration(value: string | undefined, fallback: number, maximum: number): number {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(1, Math.floor(parsed)));
}

export function getPreviewSessionHours(): number {
  return previewDuration(
    process.env.HSF_ERP_ACCESS_SESSION_HOURS,
    DEFAULT_PREVIEW_SESSION_HOURS,
    24,
  );
}

export function getPreviewIdleMinutes(): number {
  return previewDuration(
    process.env.HSF_ERP_ACCESS_IDLE_MINUTES,
    DEFAULT_PREVIEW_IDLE_MINUTES,
    1440,
  );
}

function signingSecret(): string {
  const pin = accessPin();
  const serverSecret = configuredSigningSecret();

  if (!isPreviewSigningSecretConfigured()) {
    throw new Error("HSF ERP preview signing secret is not securely configured.");
  }

  // Include the PIN so rotating the PIN also invalidates existing preview
  // sessions while keeping the signing key independent from the six-digit PIN.
  return `${serverSecret}:hsf-erp-preview:${pin}`;
}

function signature(payload: string): string {
  return createHmac("sha256", signingSecret()).update(payload).digest("base64url");
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  if (leftBuffer.length !== rightBuffer.length) return false;
  return timingSafeEqual(leftBuffer, rightBuffer);
}

export function isSubmittedPinValid(submittedPin: string): boolean {
  const expectedPin = accessPin();
  if (!isPreviewGateConfigured() || !/^\d{6}$/.test(submittedPin)) return false;
  return constantTimeEqual(submittedPin, expectedPin);
}

export function createPreviewSessionToken(now = Date.now()): {
  token: string;
  maxAgeSeconds: number;
} {
  if (!isPreviewGateConfigured()) {
    throw new Error("HSF ERP preview access PIN is not configured.");
  }

  const maxAgeSeconds = getPreviewSessionHours() * 60 * 60;
  const expiresAt = now + maxAgeSeconds * 1000;
  const payload = `${TOKEN_VERSION}.${expiresAt}`;
  return {
    token: `${payload}.${signature(payload)}`,
    maxAgeSeconds,
  };
}

export function isPreviewSessionValid(token: string | undefined, now = Date.now()): boolean {
  if (!token || !isPreviewGateConfigured()) return false;

  const [version, expiresAtRaw, suppliedSignature, ...extra] = token.split(".");
  if (extra.length > 0 || version !== TOKEN_VERSION || !expiresAtRaw || !suppliedSignature) {
    return false;
  }

  const expiresAt = Number(expiresAtRaw);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return false;

  const payload = `${version}.${expiresAtRaw}`;
  return constantTimeEqual(suppliedSignature, signature(payload));
}

export function safeReturnTo(candidate: string | null | undefined): string {
  // WHATWG URL parsing treats backslashes in special-scheme URLs as slashes.
  // A path such as `/\\outside.example` can therefore become an external URL.
  // Reject ambiguous characters rather than trusting the browser's normalization.
  if (
    !candidate ||
    !candidate.startsWith("/") ||
    candidate.startsWith("//") ||
    candidate.includes("\\") ||
    /\p{Cc}/u.test(candidate)
  ) {
    return "/dashboard";
  }

  if (
    candidate === "/access" ||
    candidate.startsWith("/access?") ||
    candidate.startsWith("/access/")
  ) {
    return "/dashboard";
  }

  return candidate;
}

export function createPublicUrl(pathname: string, request: Request): URL {
  const configuredPublicUrl = process.env.HSF_ERP_PUBLIC_URL?.trim();

  if (configuredPublicUrl) {
    return new URL(pathname, configuredPublicUrl);
  }

  return new URL(pathname, request.url);
}
