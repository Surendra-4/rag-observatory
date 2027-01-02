"use client";

import * as React from "react";
import Link from "next/link";
import { kindOf } from "@/components/layout/rooms";
import { signUpFor } from "@/components/learn/Part";
import { useVisitor } from "@/components/learn/useVisitor";
import { buttonClass } from "@/components/ui/Button";
import { ArrowRightIcon } from "@/components/ui/icons";

/**
 * The way into a room, to do the same with one's own files. Whoever has no account makes one on the way there. Where the page has
 * a way on of its own, as a chapter does, it is an outlined button (`quiet`), or a link at the end of the text of a second way (`inText`).
 */
export function TryIt({ href, label, children, quiet, inText }: { href: string; label: string; children: React.ReactNode; quiet?: boolean; inText?: boolean }) {
  const visitor = useVisitor();
  const [pathname] = href.split(/[?#]/);
  const first = visitor && kindOf(pathname) === "account";
  const to = first ? signUpFor(href, label).href : href;
  const account = first && <p className="text-[0.9375rem] text-fg-muted">You make an account first. It costs nothing.</p>;
  // A second way stands under the first, which has said that an account comes first.
  if (inText) return <p>{children} <Link href={to} className="link">{label}</Link></p>;
  return (
    <>
      <p>{children}</p>
      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
        <Link href={to} className={buttonClass({ variant: quiet ? "secondary" : "primary" })}>{label}<ArrowRightIcon /></Link>
        {account}
      </div>
    </>
  );
}
