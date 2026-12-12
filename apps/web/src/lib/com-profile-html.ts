import type { ComProfileResult } from "./com-profile.server";

/**
 * Server-rendered COM profile markup.
 *
 * The protected read is served by a route handler, where Next.js does not allow
 * `react-dom/server`. The same fields and structure are rendered here as plain
 * escaped HTML so the accepted read surface is unchanged.
 */
const messages = {
  "signed-out": "Sign in with an authorized HSF account to view the organization profile.",
  denied: "You do not have access to this organization profile.",
  unavailable: "The organization profile is currently unavailable.",
} as const;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

export function renderComProfileHtml(result: ComProfileResult): string {
  if (result.state !== "allowed") {
    return `<p role="status">${messages[result.state]}</p>`;
  }
  const description = result.synthetic
    ? "Synthetic COM Head Office profile for integration testing."
    : "Approved COM Head Office read-only profile.";
  return (
    '<section class="erp-panel" aria-labelledby="com-profile-title">' +
    `<h2 id="com-profile-title">${escapeHtml(result.name)}</h2>` +
    `<p>${description}</p>` +
    `<dl><dt>Unit</dt><dd>${escapeHtml(result.unit)}</dd>` +
    `<dt>Location</dt><dd>${escapeHtml(result.location)}</dd></dl>` +
    "</section>"
  );
}
