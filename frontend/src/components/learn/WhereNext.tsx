"use client";

import Link from "next/link";
import { buttonClass } from "@/components/ui/Button";
import { signUpFor } from "./Part";
import { useVisitor } from "./useVisitor";

/** At the end of the page: the two rooms where all of this is done. */
export function WhereNext() {
  const [ask, build] = useVisitor()
    ? [{ href: "/#example", text: "See it in an example" }, signUpFor("/indexes", "Sign up to build an index")]
    : [{ href: "/ask", text: "Ask a question" }, { href: "/indexes", text: "Build an index" }];
  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-5 border-t border-accent pt-7">
      <p className="me-auto font-display text-[1.75rem] leading-tight tracking-[-0.01em]">Now see it at work.</p>
      <Link href={ask.href} className={buttonClass()}>{ask.text}</Link>
      <Link href={build.href} className="link inline-flex min-h-11 items-center">{build.text}</Link>
    </div>
  );
}
