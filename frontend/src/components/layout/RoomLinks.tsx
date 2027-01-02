"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/lib/auth/AuthContext";
import { waysToGive } from "@/lib/support";
import { cn } from "@/lib/utils/cn";
import { isIn, kindOf } from "./rooms";
import { useMoreRooms, useRooms } from "./useRooms";

/**
 * How a way to a page looks in the row at the top: `here`, it is the one that is open. That changes its colour and its line, and not
 * the weight of its letters: heavier ones are wider, and the whole row would stand a little elsewhere on every page.
 */
export const inTopRow = (here: boolean): string => cn(
  "relative flex min-h-11 items-center whitespace-nowrap rounded font-medium",
  "after:absolute after:inset-x-0 after:bottom-1.5 after:origin-left after:bg-accent after:transition-transform after:duration-300 after:ease-[cubic-bezier(.16,1,.3,1)]",
  here ? "text-accent after:h-0.5" : "after:h-px after:scale-x-0 hover:after:scale-x-100",
);

/**
 * The way to every room, side by side. A line is drawn under the one that is open, and under the one that is pointed at. The
 * browser fetches a page ahead when it sees the link to it, but not the one that is open, nor a room that asks the reader to sign in first.
 */
export function RoomLinks({ className }: { className?: string }) {
  const pathname = usePathname();
  const member = useAuth().status === "authenticated";
  const wide = useMoreRooms();
  return (
    <nav aria-label="Main" className={className}>
      <ul className={cn("flex gap-x-[1.375rem] text-[0.96875rem] xl:gap-x-[2.125rem]", waysToGive() && (wide ? "max-[66.24875rem]:!gap-x-4" : "max-[57.49875rem]:!gap-x-4"))}>
        {useRooms().map(({ href, label }) => {
          const here = isIn(href, pathname);
          return (
            <li key={href}>
              <Link
                href={href} prefetch={pathname === href || (!member && kindOf(href) === "account") ? false : undefined} aria-current={pathname === href ? "page" : here ? "true" : undefined}
                title={!member && kindOf(href) === "account" ? "Needs an account" : undefined} className={inTopRow(here)}
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
