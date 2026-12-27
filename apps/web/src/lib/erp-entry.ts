export type ErpEntryState =
  "sign-in" | "mfa" | "mfa-setup" | "mfa-pending" | "mfa-enroll" | "denied" | "unavailable";
export interface ErpMfaEnrollment {
  readonly factorId: string;
  readonly qrCode: string;
  readonly secret: string;
}
export interface ErpMfaPending {
  readonly factorId: string;
}
export const erpEntryLoading =
  'for(const f of document.forms){f.addEventListener("submit",()=>{const b=f.querySelector("button");if(b){b.disabled=true;f.setAttribute("aria-busy","true");b.textContent="Please wait…";}});}';

const descriptions = {
  "sign-in": ["Authorized personnel only", "Use your approved Google account to access the ERP."],
  mfa: ["Verify your sign-in", "Enter the six-digit code from your authenticator app."],
  "mfa-setup": [
    "Set up your authenticator",
    "Start the authenticator setup to generate your enrollment QR code.",
  ],
  "mfa-pending": [
    "Finish authenticator setup",
    "An authenticator setup is already in progress. Enter the code from your authenticator app, or explicitly start over.",
  ],
  "mfa-enroll": [
    "Set up your authenticator",
    "Scan the QR code or enter the setup secret in your authenticator app, then enter the six-digit code.",
  ],
  denied: [
    "Access could not be verified",
    "Start a new sign-in or contact your HSF access administrator.",
  ],
  unavailable: [
    "Sign-in is temporarily unavailable",
    "Try again later or contact your HSF access administrator.",
  ],
} as const;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function renderErpEntry(
  state: ErpEntryState,
  enrollment?: ErpMfaEnrollment,
  pending?: ErpMfaPending,
) {
  const [heading, description] = descriptions[state];
  const control =
    state === "sign-in"
      ? '<form method="post" action="/auth/com/start"><button type="submit">Sign in with Google</button></form>'
      : state === "mfa"
        ? '<form method="post" action="/auth/com/mfa"><input type="hidden" name="action" value="verify"><label for="code">Authenticator code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required><button type="submit">Verify code</button></form>'
        : state === "mfa-setup"
          ? '<form method="post" action="/auth/com/mfa"><input type="hidden" name="action" value="start"><button type="submit">Start authenticator setup</button></form>'
          : state === "mfa-pending" && pending
            ? '<div class="enroll"><form method="post" action="/auth/com/mfa"><input type="hidden" name="action" value="verify"><input type="hidden" name="factorId" value="' +
              escapeHtml(pending.factorId) +
              '"><label for="code">Authenticator code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required><button type="submit">Enable MFA</button></form><form class="restart" method="post" action="/auth/com/mfa"><input type="hidden" name="action" value="restart"><input type="hidden" name="factorId" value="' +
              escapeHtml(pending.factorId) +
              '"><button class="secondary" type="submit">Start over</button></form></div>'
            : state === "mfa-enroll" && enrollment
              ? '<div class="enroll"><img class="qr" src="' +
                escapeHtml(enrollment.qrCode) +
                '" alt="Authenticator QR code" width="220" height="220"><label for="setup-secret">Manual setup secret</label><input id="setup-secret" class="secret" type="text" readonly autocomplete="off" spellcheck="false" value="' +
                escapeHtml(enrollment.secret) +
                '"><form method="post" action="/auth/com/mfa"><input type="hidden" name="action" value="verify"><input type="hidden" name="factorId" value="' +
                escapeHtml(enrollment.factorId) +
                '"><label for="code">Authenticator code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required><button type="submit">Enable MFA</button></form></div>'
              : '<a class="back" href="/">Return to sign-in</a>';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>HSF ERP</title>
<style>
:root{color-scheme:light;font-family:system-ui,sans-serif;color:#143229;background:#edf4ef}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:clamp(1rem,5vw,3rem)}
main{width:min(100%,28rem);background:#fff;border:1px solid #cbdcd1;border-radius:1.25rem;padding:clamp(1.4rem,6vw,2.75rem);box-shadow:0 18px 55px #163d2715}
header{display:flex;align-items:center;gap:1rem;padding-bottom:1.35rem;border-bottom:1px solid #e0eae3}
img{width:3.5rem;height:3.5rem;object-fit:contain;flex:none}h1,h2,p{margin:0}h1{font-size:1.6rem}h2{font-size:1.15rem;margin:1.65rem 0 .45rem}
p{color:#40594f;line-height:1.55}form{display:grid;gap:.65rem;margin-top:1.35rem}button,input,.back{font:inherit;border-radius:.55rem}
button{padding:.8rem 1rem;background:#19563c;color:white;border:1px solid #19563c;font-weight:650;cursor:pointer}
button:hover{background:#153f2e}input{width:100%;padding:.7rem;border:1px solid #71897c;color:#143229;background:#fff}
:focus-visible{outline:3px solid #1d6244;outline-offset:4px}.back{display:inline-block;margin-top:1.2rem;color:#19563c;font-weight:650}
.enroll{display:grid;gap:.65rem}.qr{width:12rem;height:12rem;margin:1.1rem auto .45rem;padding:.5rem;background:#fff;border:1px solid #cbdcd1;border-radius:.75rem;object-fit:contain}
.secret{font-family:ui-monospace,monospace;letter-spacing:.06em;font-size:.9rem}label{font-weight:600;font-size:.9rem}
.restart{margin-top:.25rem}.secondary{background:#fff;color:#19563c}.secondary:hover{background:#edf4ef}
footer{border-top:1px solid #e0eae3;margin-top:1.6rem;padding-top:1.15rem;font-size:.9rem}
</style></head>
<body><main><header><img src="/branding/hsf-mark.png" alt="" width="56" height="56"><div><h1>HSF ERP</h1><p>Human Safety Foundation</p></div></header>
<section aria-labelledby="entry-heading"><h2 id="entry-heading">${heading}</h2><p>${description}</p>${control}</section>
<footer><p>For access assistance, contact your HSF access administrator through your usual internal channel.</p></footer></main><script>${erpEntryLoading}</script></body></html>`;
}
