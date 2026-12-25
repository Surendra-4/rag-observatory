"use client";

import * as React from "react";
import Link from "next/link";
import { HeaderBar } from "@/components/layout/HeaderBar";
import { VisitorHeader } from "@/components/layout/VisitorHeader";
import { buttonClass } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { useAuth } from "@/lib/auth/AuthContext";
import { termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";

/*
 * Someone who is signed in and comes from elsewhere lands in Ask (lib/landing), but the name at the top of every page
 * brings them here. They are shown the way to their rooms, not to an account they already have.
 */
export const useSignedIn = (): boolean => useAuth().status === "authenticated";

export function HomeHeader() {
  // The question has its place on the page, as at the start of Ask.
  return useSignedIn() ? <HeaderBar /> : <VisitorHeader known />;
}

/** The way into a room that needs an account. Whoever has none yet makes one first, and goes on to that very room. */
export const wayTo = (room: string, signedIn: boolean): string => (signedIn ? room : `/signup?next=${encodeURIComponent(room)}`);

/** A link into such a room. */
export function RoomLink({ room, ...rest }: { room: string } & Omit<React.ComponentProps<typeof Link>, "href">) {
  return <Link href={wayTo(room, useSignedIn())} {...rest} />;
}

/** The one thing to do first: the example is on this page, and asks for no account. */
export const StartWithExample = () => <a href="#example" className={buttonClass({ size: "lg" })}>Start with the example</a>;

const QUIET = "link inline-flex min-h-11 items-center rounded font-semibold underline-offset-[6px]";

/** For whoever comes with files. */
export function UseOwnFiles({ className }: { className?: string }) {
  return <RoomLink room="/files" className={cn(QUIET, className)}>{useSignedIn() ? "Go to your files" : "Use your own files"}</RoomLink>;
}

/** For whoever does not know the word in the name of this place. */
export function WhatIsRag() {
  const { text, more } = termOf("rag").explanation;
  return (
    <Popover title="What is RAG?" trigger={<button type="button" className={QUIET}>What is RAG?</button>}>
      <p className="leading-relaxed">{text}</p>
      <Link href={more} className="link mt-3 inline-block">Read more</Link>
    </Popover>
  );
}
