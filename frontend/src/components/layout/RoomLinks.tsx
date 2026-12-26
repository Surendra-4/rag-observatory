"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/lib/auth/AuthContext";
import { cn } from "@/lib/utils/cn";
import { isIn, kindOf } from "./rooms";
import { useRooms } from "./useRooms";

/**
 * The way to every room, side by side. A line is drawn under the one that is open, and under the one that is pointed at. The
 * browser fetches a page ahead when it sees the link to it, but not the one that is open, nor a room that asks the reader to sign in first.
 */
export function RoomLinks({ className }: { className?: string }) {
  const pathname = usePathname();
  const member = useAuth().status === "authenticated";
  return (
    <nav aria-label="Main" className={className}>
      <ul className="flex gap-x-[1.375rem] text-[0.96875rem] xl:gap-x-[2.125rem]">
        {useRooms().map(({ href, label }) => {
          const here = isIn(href, pathname);
          return (
            <li key={href}>
              <Link
                href={href} prefetch={pathname === href || (!member && kindOf(href) === "account") ? false : undefined} aria-current={pathname === href ? "page" : here ? "true" : undefined}
                className={cn(
                  "relative flex min-h-11 items-center whitespace-nowrap rounded",
                  "after:absolute after:inset-x-0 after:bottom-1.5 after:origin-left after:bg-accent after:transition-transform after:duration-300 after:ease-[cubic-bezier(.16,1,.3,1)]",
                  here ? "font-semibold text-accent after:h-0.5" : "font-medium after:h-px after:scale-x-0 hover:after:scale-x-100",
                )}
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
