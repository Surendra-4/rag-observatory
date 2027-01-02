"use client";

import { usePathname } from "next/navigation";
import { useSignedIn } from "@/components/home/WayIn";
import { icon } from "@/components/ui/icon";
import { Menu, MenuItem } from "@/components/ui/Menu";
import { SUPPORT, waysToGive } from "@/lib/support";
import { cn } from "@/lib/utils/cn";
import { isIn, kindOf } from "./rooms";
import { useRooms } from "./useRooms";

const LinesIcon = icon(<path d="M4 6.5h16M4 12h16M4 17.5h16" />);

/**
 * The rooms where there is no space for them side by side: behind one button, each with what it is for, and, for a visitor,
 * that it needs an account. The Support page comes last, where there is one.
 */
export function RoomsMenu({ className }: { className?: string }) {
  const pathname = usePathname();
  const signedIn = useSignedIn();
  return (
    <Menu
      label="Menu" className="w-80"
      trigger={
        <button type="button" aria-label="Menu" className={cn("grid h-11 w-11 shrink-0 place-items-center rounded text-xl active:bg-surface-raised", className)}>
          <LinesIcon strokeWidth={1.75} />
        </button>
      }
    >
      {useRooms().map(({ href, label, about }) => (
        <MenuItem key={href} href={href} about={!signedIn && kindOf(href) === "account" ? `${about}. Needs an account` : about} current={isIn(href, pathname)}>{label}</MenuItem>
      ))}
      {waysToGive() && <MenuItem href={SUPPORT} about="Help pay to run the site" current={pathname === SUPPORT}>Support</MenuItem>}
    </Menu>
  );
}
