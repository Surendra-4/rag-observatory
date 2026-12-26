"use client";

import Link from "next/link";
import { ArrowRightIcon } from "@/components/ui/icons";
import { useAuth } from "@/lib/auth/AuthContext";
import { cn } from "@/lib/utils/cn";
import { TO_READ } from "./rooms";
import { useRooms } from "./useRooms";

/** The places there are, set like a list of contents, for whoever came to an address that is none: a member's rooms, or else what is open to everyone. */
export function WhereTo() {
  const { ready, status } = useAuth();
  const rooms = useRooms();
  const places = status === "authenticated" ? rooms : [{ href: "/", label: "Home" }, ...TO_READ];
  return (
    // They have their room before it is known whose places they are.
    <nav aria-label="Places to go" className={cn("max-w-[34rem] border-t border-accent", !ready && "invisible")}>
      {places.map(({ href, label }) => (
        <Link key={href} href={href} className="group flex min-h-14 items-center justify-between gap-6 border-b border-border py-2 font-display text-[1.375rem] leading-snug">
          <span className="group-hover:underline">{label}</span>
          <ArrowRightIcon className="text-base text-accent transition-transform duration-300 group-hover:translate-x-1 rtl:group-hover:-translate-x-1" />
        </Link>
      ))}
    </nav>
  );
}
