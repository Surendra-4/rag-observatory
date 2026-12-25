"use client";

import * as React from "react";
import Link from "next/link";
import { kindOf } from "@/components/layout/rooms";
import { signUpFor } from "@/components/learn/Part";
import { useVisitor } from "@/components/learn/useVisitor";
import { buttonClass } from "@/components/ui/Button";
import { ArrowRightIcon } from "@/components/ui/icons";

/** The way into a room, to do the same with one's own files. Whoever has no account makes one on the way there. */
export function TryIt({ href, label, children }: { href: string; label: string; children: React.ReactNode }) {
  const visitor = useVisitor();
  const [pathname] = href.split(/[?#]/);
  const first = visitor && kindOf(pathname) === "account";
  return (
    <>
      <p>{children}</p>
      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
        <Link href={first ? signUpFor(href, label).href : href} className={buttonClass()}>{label}<ArrowRightIcon /></Link>
        {first && <p className="text-[0.9375rem] text-fg-muted">You make an account first. It costs nothing.</p>}
      </div>
    </>
  );
}
