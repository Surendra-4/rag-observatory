"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { ChevronIcon, ProblemIcon } from "@/components/ui/icons";
import { Popover } from "@/components/ui/Popover";
import { useAuth } from "@/lib/auth/AuthContext";
import { useFocusFollows } from "@/lib/hooks/useFocusFollows";
import { forgetUploads, holdsWork } from "@/lib/uploads/manager";
import { useBatches, useOptionalUploads } from "@/lib/uploads/UploadsContext";
import { cn } from "@/lib/utils/cn";
import { ACCOUNT_PAGES, ADMIN_PAGE } from "./rooms";
import { StatusBadge } from "./StatusBadge";
import { ThemeToggle } from "./ThemeToggle";

/** Who is signed in, the pages that are theirs rather than a room, the theme, and the way out. */
export function AccountMenu() {
  const pathname = usePathname();
  const { user } = useAuth();
  if (!user) return null;
  const name = user.name || user.email;
  return (
    <Popover
      title={name} align="end" className="w-72 [overflow-wrap:anywhere]"
      trigger={
        <button
          type="button" aria-label={`Account: ${name}`}
          className="group flex h-11 shrink-0 items-center gap-1.5 rounded px-1 transition-colors hover:bg-surface-raised aria-expanded:bg-surface-raised"
        >
          {user.avatar_url ? (
            <img src={user.avatar_url} alt="" className="h-8 w-8 rounded-full object-cover" />
          ) : (
            <span aria-hidden="true" className="grid h-8 w-8 place-items-center rounded-full bg-accent-soft text-[0.9375rem] font-semibold text-accent-text">{name.slice(0, 1).toUpperCase()}</span>
          )}
          <ChevronIcon className="text-sm text-fg-muted transition-transform duration-150 group-aria-expanded:rotate-180 max-sm:hidden" />
        </button>
      }
    >
      {(close) => (
        <>
          {user.name && <p className="-mt-1 truncate text-sm text-fg-muted">{user.email}</p>}
          <div className="-mx-3 mt-3 border-t border-border pt-2">
            {[...(user.is_admin ? [ADMIN_PAGE] : []), ...ACCOUNT_PAGES].map(({ href, label }) => (
              <Link
                key={href} href={href} aria-current={pathname === href ? "page" : undefined} onClick={close}
                className={cn("block rounded px-3 py-2.5 transition-colors hover:bg-surface-raised", pathname === href ? "bg-accent-soft font-semibold text-accent-text" : "font-medium")}
              >
                {label}
              </Link>
            ))}
          </div>
          <div className="-mx-3 mt-2 flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-border px-3 py-4">
            <ThemeToggle />
            <StatusBadge unsaid />
          </div>
          <div className="-mx-3 -mb-2 border-t border-border pt-2"><SignOut close={close} /></div>
        </>
      )}
    </Popover>
  );
}

/** Files only this tab still holds would be lost: signing out then takes a second press. */
function SignOut({ close }: { close: () => void }) {
  const { user, logout } = useAuth();
  const holding = useBatches(useOptionalUploads()).some(holdsWork);
  const [confirming, setConfirming] = React.useState(false);
  const [leaving, setLeaving] = React.useState(false);
  const button = React.useRef<HTMLButtonElement>(null);
  const stay = React.useRef<HTMLButtonElement>(null);

  // Focus follows the question: to the safe answer when it appears, back to "Sign out" when it goes.
  useFocusFollows(confirming, stay, button);

  const signOut = () => {
    close();
    if (user) void forgetUploads(user.id);
    logout();
  };
  // A file part-way up is cancelled first, while the session can still do it.
  const stopAndSignOut = async () => {
    setLeaving(true);
    if (user) await forgetUploads(user.id);
    signOut();
  };

  if (!confirming) {
    return (
      <button
        ref={button} type="button" onClick={() => (holding ? setConfirming(true) : signOut())}
        className="block w-full rounded px-3 py-2.5 text-start font-medium transition-colors hover:bg-surface-raised"
      >
        Sign out
      </button>
    );
  }
  return (
    <div role="group" aria-labelledby="sign-out-question" className="space-y-3 px-3 py-2.5">
      <p id="sign-out-question" className="font-semibold">Files are still being added. Sign out and stop them?</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="danger" onClick={stopAndSignOut} loading={leaving}><ProblemIcon />Stop and sign out</Button>
        <Button ref={stay} size="sm" variant="secondary" onClick={() => setConfirming(false)} disabled={leaving}>Keep adding</Button>
      </div>
    </div>
  );
}
