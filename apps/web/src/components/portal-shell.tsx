"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ChangeEvent, KeyboardEvent, ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { DemoContextBar } from "@/components/finance-workbench/context-bar";
import type { ShellNavigation } from "@/lib/navigation.server";
import { matchNavigation, searchAuthorizedNavigation } from "@/lib/operational-nav";

const collapsedStorageKey = "hsf-erp-sidebar-collapsed";

const stateMessage: Record<ShellNavigation["state"], string> = {
  ready: "",
  "signed-out": "Sign in to see the modules assigned to your role.",
  unavailable:
    "Module permissions could not be confirmed. Nothing is shown until the server answers.",
  "no-access": "No released module is assigned to this identity and scope.",
};

function NavIcon({ href }: { href: string }) {
  if (href === "/finance/workbench") return <span aria-hidden="true">▦</span>;
  if (href === "/finance/workbench/cashbook") return <span aria-hidden="true">▤</span>;
  return <span aria-hidden="true">↳</span>;
}

export function PortalShell({
  children,
  pageTitle,
  navigation,
}: {
  children: ReactNode;
  pageTitle: string;
  navigation: ShellNavigation;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(collapsedStorageKey) === "1");
    } catch {
      // Storage can be unavailable; the expanded layout remains usable.
    }
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(collapsedStorageKey, next ? "1" : "0");
      } catch {
        // Ignore storage failures.
      }
      return next;
    });
  };

  const active = useMemo(
    () => matchNavigation(navigation.groups, pathname),
    [navigation.groups, pathname],
  );
  const heading = active?.item.title ?? pageTitle;
  const results = useMemo(
    () => searchAuthorizedNavigation(navigation.groups, query),
    [navigation.groups, query],
  );
  const mobileItems = useMemo(
    () => navigation.groups.flatMap((group) => group.items).slice(0, 3),
    [navigation.groups],
  );

  const closeMenu = () => setMenuOpen(false);

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      setQuery("");
      return;
    }
    if (event.key === "Enter" && results[0]) {
      event.preventDefault();
      router.push(results[0].item.href);
      setQuery("");
    }
  };

  useEffect(() => {
    const onShortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        document.getElementById("erp-route-search")?.focus();
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  return (
    <main className={`erp-shell ${collapsed ? "is-collapsed" : ""}`}>
      <button
        className={`erp-overlay ${menuOpen ? "is-visible" : ""}`}
        aria-label="Close navigation"
        type="button"
        onClick={closeMenu}
      />

      <aside className={`erp-sidebar ${menuOpen ? "is-open" : ""}`}>
        <div className="erp-sidebar-head">
          <Link className="erp-brand" href="/dashboard" onClick={closeMenu}>
            <span className="erp-brand-mark">
              <Image
                src="/branding/hsf-mark.png"
                alt="HSF emblem"
                width={50}
                height={50}
                priority
              />
            </span>
            <span>
              <strong>HSF ERP</strong>
              <small>Human Safety Foundation</small>
            </span>
          </Link>
          <button type="button" className="erp-close" onClick={closeMenu} aria-label="Close menu">
            ×
          </button>
        </div>

        <nav className="erp-nav" aria-label="Authorized modules">
          {navigation.groups.length === 0 ? (
            <p className="erp-nav-empty">{stateMessage[navigation.state]}</p>
          ) : (
            navigation.groups.map((group) => {
              const groupActive = group.items.some(
                (item) => pathname === item.href || pathname.startsWith(item.href + "/"),
              );
              return (
                <details
                  className="erp-nav-group"
                  key={group.id}
                  open={groupActive ? true : undefined}
                >
                  <summary title={group.title}>
                    <span className="erp-nav-code">{group.code}</span>
                    <span>
                      <strong>{group.title}</strong>
                      <small>{group.description}</small>
                    </span>
                    <i aria-hidden="true">⌄</i>
                  </summary>
                  <div className="erp-nav-pages">
                    {group.items.map((item) => {
                      const isActive =
                        pathname === item.href ||
                        (item.href !== "/finance/workbench" &&
                          pathname.startsWith(item.href + "/"));
                      return (
                        <Link
                          className={isActive ? "active" : ""}
                          href={item.href}
                          key={item.href}
                          onClick={closeMenu}
                          aria-current={isActive ? "page" : undefined}
                          title={item.description}
                        >
                          <NavIcon href={item.href} />
                          <span>{item.title}</span>
                        </Link>
                      );
                    })}
                  </div>
                </details>
              );
            })
          )}
        </nav>

        <div className="erp-sidebar-foot">
          {navigation.demo ? (
            <div>
              <strong>Local synthetic demonstration</strong>
              <p>
                Every identity, amount and approval is synthetic. Navigation does not grant access;
                the API and database still authorize each request.
              </p>
            </div>
          ) : null}
          {navigation.blueprintReferenceHref ? (
            <Link href={navigation.blueprintReferenceHref} onClick={closeMenu}>
              Route blueprint reference <span aria-hidden="true">↗</span>
            </Link>
          ) : null}
        </div>
      </aside>

      <section className="erp-workspace">
        <header className="erp-topbar">
          <div className="erp-topbar-left">
            <button
              type="button"
              className="erp-menu-button"
              onClick={() => setMenuOpen(true)}
              aria-label="Open navigation"
            >
              <span />
              <span />
              <span />
            </button>
            <button
              type="button"
              className="erp-collapse-button"
              onClick={toggleCollapsed}
              aria-pressed={collapsed}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            >
              <span aria-hidden="true">{collapsed ? "»" : "«"}</span>
            </button>
            <div>
              <p>Human Safety Foundation</p>
              <h1>{heading}</h1>
            </div>
          </div>

          <div className="erp-topbar-actions">
            <div className="erp-search">
              <span aria-hidden="true">⌕</span>
              <input
                id="erp-route-search"
                value={query}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
                onKeyDown={onSearchKeyDown}
                placeholder="Search authorized pages"
                aria-label="Search authorized pages"
                autoComplete="off"
              />
              <kbd>⌘K</kbd>
              {query.trim() && results.length > 0 ? (
                <div className="erp-search-results" role="listbox" aria-label="Authorized pages">
                  {results.map((result) => (
                    <Link
                      href={result.item.href}
                      key={`${result.group.id}-${result.item.href}`}
                      onClick={() => setQuery("")}
                    >
                      <span>{result.item.title}</span>
                      <small>{result.groupTitle}</small>
                    </Link>
                  ))}
                </div>
              ) : null}
              {query.trim() && results.length === 0 ? (
                <div className="erp-search-results is-empty">
                  <span>No authorized page matches that search.</span>
                </div>
              ) : null}
            </div>

            <details className="erp-identity">
              <summary className="erp-user-button" aria-label="Identity and operational scope">
                <b>{navigation.identity?.initials ?? "HS"}</b>
                <span>
                  <strong>{navigation.identity?.displayName ?? "Not signed in"}</strong>
                  <small>
                    {navigation.identity
                      ? `${navigation.identity.roleLabel}${
                          navigation.scope ? ` · ${navigation.scope.label}` : ""
                        }`
                      : "Institutional sign-in required"}
                  </small>
                </span>
                <i aria-hidden="true">⌄</i>
              </summary>
              <div className="erp-identity-menu">
                {navigation.identity ? (
                  <div className="erp-identity-meta">
                    <strong>{navigation.identity.displayName}</strong>
                    <span>{navigation.identity.roleLabel}</span>
                    <span>{navigation.identity.email}</span>
                    {navigation.scope ? <span>Scope: {navigation.scope.label}</span> : null}
                  </div>
                ) : (
                  <div className="erp-identity-meta">
                    <strong>Not signed in</strong>
                    <span>Authorized personnel only.</span>
                    <Link href="/sign-in">Open institutional sign-in</Link>
                  </div>
                )}

                {navigation.demo && navigation.identity ? (
                  <div className="erp-demo-controls">
                    <span className="erp-demo-label">Synthetic demo controls</span>
                    <p>
                      Demonstration only. This switch never authenticates the ordinary application.
                    </p>
                    <DemoContextBar
                      actorKey={navigation.identity.key}
                      areaKey={navigation.scope?.key ?? ""}
                      actors={navigation.actors}
                      areas={navigation.scopes.length > 0 ? navigation.scopes : []}
                      compact
                    />
                  </div>
                ) : null}

                {navigation.blueprintReferenceHref ? (
                  <Link className="erp-identity-link" href={navigation.blueprintReferenceHref}>
                    Route blueprint reference
                  </Link>
                ) : null}
              </div>
            </details>
          </div>
        </header>

        <div className="erp-page">
          <div className="erp-context-row">
            <nav className="erp-breadcrumb" aria-label="Breadcrumb">
              <Link href="/dashboard">HSF ERP</Link>
              {active ? (
                <>
                  <span aria-hidden="true">/</span>
                  <span>{active.group.title}</span>
                </>
              ) : null}
              <span aria-hidden="true">/</span>
              <strong>{heading}</strong>
            </nav>
            {navigation.quickActions.length > 0 ? (
              <div className="erp-quick-actions" aria-label="Quick actions">
                {navigation.quickActions.slice(0, 3).map((action) => (
                  <Link className="erp-quick-action" href={action.href} key={action.title}>
                    {action.title}
                  </Link>
                ))}
              </div>
            ) : null}
          </div>

          {children}
        </div>

        <footer className="erp-footer">
          <span>Human Safety Foundation · ERP</span>
          <span>
            {navigation.demo
              ? "Local synthetic demonstration · No real personal or financial records"
              : "Institutional system · Authorized personnel only"}
          </span>
        </footer>
      </section>

      <nav className="erp-mobile-nav" aria-label="Mobile quick navigation">
        {mobileItems.map((item) => {
          const isActive = pathname === item.href || pathname.startsWith(item.href + "/");
          return (
            <Link className={isActive ? "active" : ""} href={item.href} key={item.href}>
              <NavIcon href={item.href} />
              {item.title === "Requisitions & approvals" ? "Requisitions" : item.title}
            </Link>
          );
        })}
        <button type="button" onClick={() => setMenuOpen(true)}>
          <span aria-hidden="true">☰</span>More
        </button>
      </nav>
    </main>
  );
}
