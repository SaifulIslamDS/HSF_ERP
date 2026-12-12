import Image from "next/image";
import Link from "next/link";

export default function NotFound() {
  return (
    <main className="error-page">
      <section className="error-card">
        <Image src="/branding/hsf-mark.png" alt="HSF" width={90} height={90} />
        <span>404</span>
        <h1>Page not found</h1>
        <p>
          This route is not part of the authorized workspace. Unreleased and blueprint-only screens
          are not served as operational pages.
        </p>
        <div className="hero-actions">
          <Link className="button button-green" href="/dashboard">
            Return to workspace
          </Link>
          <Link className="button" href="/sign-in">
            Institutional sign-in
          </Link>
        </div>
      </section>
    </main>
  );
}
