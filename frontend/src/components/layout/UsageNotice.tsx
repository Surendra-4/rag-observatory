"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { InfoIcon } from "@/components/ui/icons";
import type { AuthUser } from "@/lib/api";
import { counting } from "@/lib/usage";
import { setTold, useTold } from "@/lib/usageTold";
import { cn } from "@/lib/utils/cn";
import { fillsWindow } from "./rooms";

/** Whoever signs up is in a few minutes later at the most, code and all. */
const JUST_MADE_MS = 60 * 60_000;

/** Whether the account was made a moment ago. The server's times are in UTC, and some databases leave out saying so. */
function justMade({ created_at: at }: AuthUser): boolean {
  if (!at) return false;
  const made = Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(at) ? at : `${at}Z`);
  return Math.abs(Date.now() - made) < JUST_MADE_MS;
}

/**
 * Tells the owner of an account that was there before the site counted how it is used that it does now: at the top of a
 * room, until they press either of the two. Someone whose account is new has read the same on the page where they made it.
 * That is noted on the home page too (`inRoom` false), where signing up leads: without showing anything there.
 */
export function UsageNotice({ user, inRoom }: { user: AuthUser; inRoom: boolean }) {
  const pathname = usePathname();
  const told = useTold(user.id);
  const [counted, setCounted] = React.useState(false);
  const fresh = justMade(user);

  // On the next page again, if the server could not be asked on this one.
  React.useEffect(() => {
    if (told) return;
    let wanted = true;
    counting().then(({ here }) => {
      if (!wanted) return;
      if (here && fresh) setTold(user.id);
      else setCounted(here);
    }, () => {});
    return () => { wanted = false; };
  }, [told, fresh, user.id, pathname]);

  if (!inRoom || told || !counted) return null;
  const gotIt = () => {
    setTold(user.id);
    document.getElementById("main")?.focus({ preventScroll: true }); // the button goes, and the focus with it
  };
  return (
    <aside aria-label="Counting how the site is used" className={cn("flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b border-border py-1.5 text-[0.9375rem]", fillsWindow(pathname) && "px-4 sm:px-6")}>
      <p className="flex min-w-0 items-start gap-2.5 py-1">
        <span aria-hidden="true" className="grid h-6 shrink-0 place-items-center text-lg text-accent"><InfoIcon /></span>
        <span className="leading-6">The site now counts how it is used, to improve it. You can turn that off in Account.</span>
      </p>
      <span className="flex items-center gap-x-3 max-sm:ps-[1.9rem]">
        <Link href="/privacy#usage" onClick={() => setTold(user.id)} className="link">What is counted</Link>
        <Button variant="ghost" size="sm" onClick={gotIt}>Got it</Button>
      </span>
    </aside>
  );
}
