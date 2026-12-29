"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { InfoIcon } from "@/components/ui/icons";
import { setAdminTold, useAdminTold } from "@/lib/adminTold";
import type { AuthUser } from "@/lib/api";
import { cn } from "@/lib/utils/cn";
import { fillsWindow } from "./rooms";

/**
 * The end of the day the admin's page came, 29 December 2026 in UTC. An account made up to then is told, since the page came
 * in the course of that day; one made later read of it on the Privacy page as it is.
 */
const SINCE = Date.parse("2026-12-30T00:00:00Z");

/** Whether the account was there before the page. The server's times are in UTC, and some databases leave out saying so. */
function wasThereBefore({ created_at: at }: AuthUser): boolean {
  if (!at) return true; // not said: then it is told, to be sure
  return !(Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(at) ? at : `${at}Z`) >= SINCE);
}

/**
 * Tells the owner of an account that was there before that the admin of the site can now see it: at the top of a room,
 * until they press either of the two. The Privacy page promises to say before something they gave is used in a new way.
 */
export function AdminNotice({ user }: { user: AuthUser }) {
  const pathname = usePathname();
  const told = useAdminTold(user.id);
  if (told || user.is_admin || !wasThereBefore(user)) return null;
  const gotIt = () => {
    setAdminTold(user.id);
    document.getElementById("main")?.focus({ preventScroll: true }); // the button goes, and the focus with it
  };
  return (
    <aside aria-label="What the admin of this site can see" className={cn("flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b border-border py-1.5 text-[0.9375rem]", fillsWindow(pathname) && "px-4 sm:px-6")}>
      <p className="flex min-w-0 items-start gap-2.5 py-1">
        <span aria-hidden="true" className="grid h-6 shrink-0 place-items-center text-lg text-accent"><InfoIcon /></span>
        <span className="max-w-[68ch] leading-6">The admin of this site can now see each account’s name, email address and how much it is used. You can turn the counting off in Account.</span>
      </p>
      <span className="flex items-center gap-x-3 max-sm:ps-[1.9rem]">
        <Link href="/privacy#admin" onClick={() => setAdminTold(user.id)} className="link">What the admin sees</Link>
        <Button variant="ghost" size="sm" onClick={gotIt}>Got it</Button>
      </span>
    </aside>
  );
}
