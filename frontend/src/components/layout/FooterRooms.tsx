"use client";

import Link from "next/link";
import { useRooms } from "./useRooms";

/** The links to the rooms in the foot of a page, which itself is drawn on the server. */
export function FooterRooms({ className }: { className?: string }) {
  return useRooms().map(({ href, label }) => <Link key={href} href={href} className={className}>{label}</Link>);
}
