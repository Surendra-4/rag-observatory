"use client";

import Link from "next/link";
import { useAuth } from "@/lib/auth/AuthContext";
import { kindOf } from "./rooms";
import { useRooms } from "./useRooms";

/** The links to the rooms in the foot of a page, which itself is drawn on the server. */
export function FooterRooms({ className }: { className?: string }) {
  const member = useAuth().status === "authenticated";
  return useRooms().map(({ href, label }) => <Link key={href} href={href} title={!member && kindOf(href) === "account" ? "Needs an account" : undefined} className={className}>{label}</Link>);
}
