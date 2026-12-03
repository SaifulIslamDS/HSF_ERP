export type ErpEntryState = "sign-in" | "mfa" | "denied" | "unavailable";
export const erpEntryLoading =
  'for(const f of document.forms){f.addEventListener("submit",()=>{const b=f.querySelector("button");if(b){b.disabled=true;f.setAttribute("aria-busy","true");b.textContent="Please wait…";}});}';

const descriptions = {
  "sign-in": ["Authorized personnel only", "Use your approved Google account to access the ERP."],
  mfa: ["Verify your sign-in", "Enter the six-digit code from your authenticator app."],
  denied: [
    "Access could not be verified",
    "Start a new sign-in or contact your HSF access administrator.",
  ],
  unavailable: [
    "Sign-in is temporarily unavailable",
    "Try again later or contact your HSF access administrator.",
  ],
} as const;

export function renderErpEntry(state: ErpEntryState) {
  const [heading, description] = descriptions[state];
  const control =
    state === "sign-in"
      ? '<form method="post" action="/auth/com/start"><button type="submit">Sign in with Google</button></form>'
      : state === "mfa"
        ? '<form method="post" action="/auth/com/mfa"><label for="code">Authenticator code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required><button type="submit">Verify code</button></form>'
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
footer{border-top:1px solid #e0eae3;margin-top:1.6rem;padding-top:1.15rem;font-size:.9rem}
</style></head>
<body><main><header><img src="/branding/hsf-mark.png" alt="" width="56" height="56"><div><h1>HSF ERP</h1><p>Human Safety Foundation</p></div></header>
<section aria-labelledby="entry-heading"><h2 id="entry-heading">${heading}</h2><p>${description}</p>${control}</section>
<footer><p>For access assistance, contact your HSF access administrator through your usual internal channel.</p></footer></main><script>${erpEntryLoading}</script></body></html>`;
}
