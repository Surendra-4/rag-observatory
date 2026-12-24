"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "@/components/brand/Logo";
import { AppSearch } from "@/components/search/AppSearch";
import { Button } from "@/components/ui/Button";
import { ChevronIcon } from "@/components/ui/icons";
import { useAsk } from "@/lib/ask/AskContext";
import { useAuth } from "@/lib/auth/AuthContext";
import { forgetUploads, holdsWork } from "@/lib/uploads/manager";
import { useBatches, useOptionalUploads } from "@/lib/uploads/UploadsContext";
import { cn } from "@/lib/utils/cn";
import { APP_HOME } from "@/lib/utils/paths";
import { StatusBadge } from "./StatusBadge";
import { ThemeToggle } from "./ThemeToggle";

const NAV_ITEMS = [
  { href: "/library", label: "Files" },
  { href: "/indexes", label: "Indexes" },
  { href: "/dashboard", label: "Dashboard" },
  { href: "/settings", label: "Settings" },
] as const;

/** Pages whose API routes are admin-only. */
export const ADMIN_PATHS: readonly string[] = ["/indexes", "/settings"];

export function Header() {
  const pathname = usePathname();
  const { user } = useAuth();
  const { asked } = useAsk();
  const items = NAV_ITEMS.filter((item) => user?.is_admin || !ADMIN_PATHS.includes(item.href));
  // The start of Ask has its own big search bar.
  const showSearch = !(pathname === APP_HOME && !asked);
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-bg/95 backdrop-blur">
      <div className="mx-auto flex max-w-[90rem] flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 sm:px-8 md:flex-nowrap">
        <Link href={APP_HOME} aria-label="The RAG Observatory, ask a question" className="rounded-xl"><Logo compact className="lg:max-xl:text-lg" /></Link>
        <div className={cn("order-last w-full md:order-none md:mx-auto md:max-w-[42rem] md:flex-1", !showSearch && "hidden")}>
          {showSearch && <AppSearch id="header-question" />}
        </div>
        <nav aria-label="Main" className={cn("ml-auto flex items-center gap-1", showSearch && "md:ml-0")}>
          {items.map(({ href, label }) => (
            <Link
              key={href} href={href} aria-current={pathname === href ? "page" : undefined}
              className={cn("hidden min-h-10 items-center rounded-full px-3.5 font-semibold hover:bg-sunken lg:flex", pathname === href && "bg-sunken")}
            >
              {label}
            </Link>
          ))}
          <AccountMenu items={items} />
        </nav>
      </div>
    </header>
  );
}

function AccountMenu({ items }: { items: ReadonlyArray<{ href: string; label: string }> }) {
  const { user, logout } = useAuth();
  const [open, setOpen] = React.useState(false);
  // Files only this tab still holds would be lost: signing out then takes a second press.
  const holding = useBatches(useOptionalUploads()).some(holdsWork);
  const [confirming, setConfirming] = React.useState(false);
  const [leaving, setLeaving] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const signOutButton = React.useRef<HTMLButtonElement>(null);
  const stay = React.useRef<HTMLButtonElement>(null);
  const asked = React.useRef(false);

  // Focus follows the question: to the safe answer when it appears, back to "Sign out" when it goes.
  React.useEffect(() => {
    if (confirming) stay.current?.focus();
    else if (asked.current) signOutButton.current?.focus();
    asked.current = confirming;
  }, [confirming]);
  React.useEffect(() => { if (!open) setConfirming(false); }, [open]);

  const signOut = () => {
    setOpen(false);
    if (user) void forgetUploads(user.id);
    logout();
  };
  // A file part-way up is cancelled first, while the session can still do it.
  const stopAndSignOut = async () => {
    setLeaving(true);
    if (user) await forgetUploads(user.id);
    signOut();
  };

  React.useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", escape); };
  }, [open]);

  if (!user) return null;
  const name = user.name || user.email;
  return (
    <div ref={ref} className="relative">
      <button
        ref={button} type="button" aria-expanded={open} aria-label={`Account: ${name}`} onClick={() => setOpen(!open)}
        className="flex h-11 items-center gap-2 rounded-full border border-border pl-3 pr-1.5 hover:shadow-card"
      >
        <ChevronIcon className={cn("text-fg-muted transition-transform duration-150", open && "rotate-180")} />
        {user.avatar_url ? (
          <img src={user.avatar_url} alt="" className="h-8 w-8 rounded-full object-cover" />
        ) : (
          <span aria-hidden="true" className="grid h-8 w-8 place-items-center rounded-full bg-accent-soft font-bold text-accent-text">{name.slice(0, 1).toUpperCase()}</span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-40 mt-2 w-72 rounded-card border border-border bg-surface p-2 shadow-float">
          <div className="px-3 py-2">
            <p className="truncate font-bold">{name}</p>
            <p className="truncate text-sm text-fg-muted">{user.email}</p>
          </div>
          <div className="my-1 border-t border-border" />
          {items.map(({ href, label }) => (
            <MenuLink key={href} href={href} onPick={() => setOpen(false)} className="lg:hidden">{label}</MenuLink>
          ))}
          <div className="px-3 py-2"><ThemeToggle /></div>
          <div className="px-3 pb-2"><StatusBadge /></div>
          <div className="my-1 border-t border-border" />
          <MenuLink href="/account" onPick={() => setOpen(false)}>Account</MenuLink>
          {confirming ? (
            <div role="group" aria-labelledby="sign-out-question" className="space-y-3 px-3 py-2.5">
              <p id="sign-out-question" className="font-bold">Files are still being added. Sign out and stop them?</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="danger" onClick={stopAndSignOut} loading={leaving}>Sign out</Button>
                <Button ref={stay} size="sm" variant="secondary" onClick={() => setConfirming(false)} disabled={leaving}>Keep adding</Button>
              </div>
            </div>
          ) : (
            <button
              ref={signOutButton} type="button" onClick={() => (holding ? setConfirming(true) : signOut())}
              className="block w-full rounded-xl px-3 py-2.5 text-left font-semibold hover:bg-sunken"
            >
              Sign out
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function MenuLink({ href, onPick, className, children }: { href: string; onPick: () => void; className?: string; children: React.ReactNode }) {
  return <Link href={href} onClick={onPick} className={cn("block rounded-xl px-3 py-2.5 font-semibold hover:bg-sunken", className)}>{children}</Link>;
}
