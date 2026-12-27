"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ChevronIcon } from "@/components/ui/icons";
import { signInPage } from "@/lib/auth/signInPage";
import { waysToGive } from "@/lib/support";
import { cn } from "@/lib/utils/cn";
import { kindOf } from "./rooms";
import { TopBar } from "./TopBar";
import { useMoreRooms } from "./useRooms";

/**
 * Who reads the page, before a member's own header can stand there: nobody who is signed in, someone whose account is still
 * being opened, or, as the page is served, whoever it may be.
 */
export type Reader = "nobody" | "someone" | "unknown";

/**
 * The top of a page for someone who is not signed in: the same rooms as for a member, where the ones that need an account
 * lead to the sign-in page and on from there. What stands at the end of it has its place from the first paint, so that the
 * rooms beside it do not move: the way in, or room for what a member has there. While it is `unknown` who reads, the page
 * holds both, and shows the one that goes with the browser (`data-signed-in`, set in app/layout.tsx before the first paint).
 */
export function VisitorHeader({ reader }: { reader: Reader }) {
  const path = usePathname();
  const wide = useMoreRooms();
  const unknown = reader === "unknown";
  return (
    <TopBar>
      {reader !== "nobody" && <MembersPlace className={unknown ? "hidden [[data-signed-in]_&]:flex" : "flex"} />}
      {reader !== "someone" && (
        // As far from Support as one room is from the next.
        <nav aria-label="Account" className={cn(waysToGive() && (wide ? "min-[62.5rem]:ms-3 min-[66.25rem]:ms-0 xl:ms-3" : "min-[53.75rem]:ms-3 min-[57.5rem]:ms-0 xl:ms-3"), unknown && "[[data-signed-in]_&]:hidden")}>
          {/* Back to the page they were reading. Between the pages to sign in on, where they were going goes along. */}
          {kindOf(path) === "sign-in"
            ? <React.Suspense fallback={<SignIn next={null} />}><SignInFromThere /></React.Suspense>
            : <SignIn next={path} />}
        </nav>
      )}
    </TopBar>
  );
}

const SignInFromThere = () => <SignIn next={useSearchParams().get("next")} />;

function SignIn({ next }: { next: string | null }) {
  const here = usePathname() === "/login";
  const href = signInPage("/login", next);
  // Pages are served with this link, so that nothing moves later. The sign-in page is one page, whatever it leads on to: no crawler
  // need fetch it once for every page of the site.
  return <Link href={href} rel={href.includes("?") ? "nofollow" : undefined} aria-current={here ? "page" : undefined} className="flex min-h-11 items-center whitespace-nowrap rounded text-[0.96875rem] font-semibold text-accent hover:underline">Sign in</Link>;
}

/** Unseen, and as wide as the two are together that take its place: the question (AskFromHere) and the account (AccountMenu). */
const MembersPlace = ({ className }: { className: string }) => (
  <span aria-hidden="true" className={cn("invisible shrink-0 gap-1", className)}>
    <span className="w-11" />
    <span className="flex items-center gap-1.5 px-1"><span className="w-8" /><ChevronIcon className="text-sm max-sm:hidden" /></span>
  </span>
);
