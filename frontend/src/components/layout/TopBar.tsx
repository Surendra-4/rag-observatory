"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { DoubleRule } from "@/components/brand/DoubleRule";
import { Logo } from "@/components/brand/Logo";
import { SUPPORT, waysToGive } from "@/lib/support";
import { cn } from "@/lib/utils/cn";
import { RoomLinks, inTopRow } from "./RoomLinks";
import { RoomsMenu } from "./RoomsMenu";
import { fillsWindow } from "./rooms";
import { useMoreRooms } from "./useRooms";
import { WRAP } from "./wrap";

/**
 * The top of every page: the name, the rooms, and at the end what is about the reader (`children`), over the double rule.
 * On a page that fills the window it is lower and goes from edge to edge. On a phone the rooms are in a menu.
 * Where a way to give is set, the Support page is one press away too. It is no room, so it stands apart from them. For a
 * member there is just enough width for it from 920px, or with seven rooms from 1060px. Below that all in the row moves a
 * little closer together.
 */
export function TopBar({ home, children }: {
  /** Where the name leads, and what it is called. */
  home: { href: string; label: string };
  children?: React.ReactNode;
}) {
  const pathname = usePathname();
  const fills = fillsWindow(pathname);
  // Seven rooms side by side need a wider window than five.
  const wide = useMoreRooms();
  const giving = waysToGive() !== null;
  return (
    // Above the uploads dock (z-40), which on a phone would lie over the end of the account menu, and below the
    // toasts (z-50). In a very short window it scrolls away with the page instead of taking a third of it.
    <header className="sticky top-0 z-[45] shrink-0 bg-bg [@media(max-height:30rem)]:static">
      <div className={fills ? undefined : WRAP}>
        <div className={cn("flex h-14 items-center", fills ? "px-4 sm:px-6 min-[53.75rem]:h-[3.625rem]" : "min-[53.75rem]:h-[4.9375rem]")}>
          <RoomsMenu className={cn("-ms-3 me-1", wide ? "min-[62.5rem]:hidden" : "min-[53.75rem]:hidden")} />
          <Link href={home.href} prefetch={pathname === home.href ? false : undefined} aria-label={home.label} className="flex min-h-11 min-w-0 items-center rounded">
            <Logo size={cn("text-base min-[23.4375rem]:text-lg", fills ? "min-[53.75rem]:text-xl" : "min-[53.75rem]:text-[1.375rem]")} name="max-[21.8125rem]:sr-only" />
          </Link>
          <RoomLinks className={cn("ml-auto hidden", wide ? "min-[62.5rem]:block" : "min-[53.75rem]:block")} />
          {(giving || children) && (
            <div className={cn(
              "ml-auto flex min-h-11 shrink-0 items-center gap-1 xl:ml-10 xl:pl-[2.125rem]",
              wide ? "min-[62.5rem]:ml-6 min-[62.5rem]:border-l min-[62.5rem]:border-border min-[62.5rem]:pl-6" : "min-[53.75rem]:ml-6 min-[53.75rem]:border-l min-[53.75rem]:border-border min-[53.75rem]:pl-6",
              giving && (wide ? "min-[62.5rem]:max-[66.24875rem]:!ml-4 min-[62.5rem]:max-[66.24875rem]:!pl-4" : "min-[53.75rem]:max-[57.49875rem]:!ml-4 min-[53.75rem]:max-[57.49875rem]:!pl-4"),
            )}>
              {giving && (
                <Link
                  href={SUPPORT} prefetch={pathname === SUPPORT ? false : undefined} aria-current={pathname === SUPPORT ? "page" : undefined}
                  className={cn(
                    inTopRow(pathname === SUPPORT), "me-1.5 text-[0.96875rem] last:!me-0",
                    wide ? "max-[62.49875rem]:hidden min-[66.25rem]:me-[1.125rem]" : "max-[53.74875rem]:hidden min-[57.5rem]:me-[1.125rem]",
                  )}
                >
                  Support
                </Link>
              )}
              {children}
            </div>
          )}
        </div>
        <DoubleRule />
      </div>
    </header>
  );
}
