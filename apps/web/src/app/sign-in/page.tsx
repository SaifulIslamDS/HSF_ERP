import type { Metadata } from "next";
import Image from "next/image";
import { isInstitutionalSignInConfigured } from "@/lib/institutional-sign-in";
import styles from "./sign-in.module.css";

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default function SignInPage() {
  const configured = isInstitutionalSignInConfigured();

  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="sign-in-heading">
        <header className={styles.header}>
          <Image src="/branding/hsf-mark.png" alt="" width={56} height={56} priority />
          <div>
            <h1>HSF ERP</h1>
            <p>Human Safety Foundation</p>
          </div>
        </header>

        <div className={styles.body}>
          <h2 id="sign-in-heading">Authorized personnel only</h2>
          <p>Use your approved Google account to access the ERP.</p>

          <form className={styles.form} method="post" action="/auth/com/start">
            <button type="submit" disabled={!configured}>
              Sign in with Google
            </button>
          </form>

          {configured ? null : (
            <div className={styles.unavailable} role="status">
              <strong>Institutional sign-in is not configured in this environment.</strong>
              <p>
                Google enrollment and hosted identity configuration require separate approval. No
                password, public signup or alternate provider is available.
              </p>
            </div>
          )}
        </div>

        <footer className={styles.footer}>
          <p>
            Access requires prior approval, an exact verified Gmail allowlist entry and mandatory
            multi-factor authentication. Contact your HSF access administrator through your usual
            internal channel.
          </p>
        </footer>
      </section>
    </main>
  );
}
