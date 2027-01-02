"use client";

import * as React from "react";
import Link from "next/link";
import { buttonClass } from "@/components/ui/Button";
import { useAuth } from "@/lib/auth/AuthContext";
import { getToken, onTokenChange } from "@/lib/auth/token";
import { cn } from "@/lib/utils/cn";
import { QUIET } from "./look";

/**
 * Someone who is signed in sees this page too: signing in leads here, and so do the site's address and the name at the top of
 * every page. They are shown the way to their rooms, not to an account they already have, also while a page that was just
 * loaded still waits for the server to say who they are.
 */
export function useSignedIn(): boolean {
  const { status } = useAuth();
  const holdsSignIn = React.useSyncExternalStore(onTokenChange, () => getToken() !== null, () => false);
  return status === "authenticated" || (status === "loading" && holdsSignIn);
}

/** The way into a room that needs an account. Whoever has none yet makes one first, and goes on to that very room. */
export const wayTo = (room: string, signedIn: boolean): string => (signedIn ? room : `/signup?next=${encodeURIComponent(room)}`);

/** A link into such a room. */
export function RoomLink({ room, ...rest }: { room: string } & Omit<React.ComponentProps<typeof Link>, "href">) {
  return <Link href={wayTo(room, useSignedIn())} {...rest} />;
}

/** The one thing to do first: the example is on this page, and asks for no account. */
export const StartWithExample = () => <a href="#example" className={buttonClass({ size: "lg" })}>Start with the example</a>;

/** Before a link into a room that needs one is pressed: which way in needs an account. Of no use to someone who has one. */
export const NeedsAccount = ({ className, children }: { className?: string; children: React.ReactNode }) => (useSignedIn() ? null : <span className={cn("[[data-signed-in]_&]:hidden", className)}>{children}</span>);

/** Of no use to someone who has an account. */
export const SigningUp = ({ className }: { className?: string }) => (useSignedIn() ? null : <p className={className}>Signing up costs nothing.</p>);

/** For whoever comes with files. */
export function UseOwnFiles({ className }: { className?: string }) {
  return <RoomLink room="/files" className={cn(QUIET, className)}>{useSignedIn() ? "Go to your files" : "Use your own files"}</RoomLink>;
}
