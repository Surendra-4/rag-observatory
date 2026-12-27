"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { waysToGive } from "@/lib/support";
import { TopBar } from "./TopBar";
import { useMoreRooms } from "./useRooms";

const HOME = { href: "/", label: "The RAG Observatory home" };

/**
 * The top of a page for someone who is not signed in: the same rooms as for a member, where the ones that need an account
 * lead to the sign-in page and on from there. The way in comes once that is `known`: before, it could be wrong for a member.
 */
export function VisitorHeader({ known }: { known: boolean }) {
  const path = usePathname();
  const wide = useMoreRooms();
  // Back to the page they were reading. From the home page, on into the app.
  const login = path === "/" ? "/login" : `/login?next=${encodeURIComponent(path)}`;
  return (
    <TopBar home={HOME}>
      {known && (
        // As far from Support as one room is from the next.
        <nav aria-label="Account" className={waysToGive() ? (wide ? "min-[62.5rem]:ms-3 min-[66.25rem]:ms-0 xl:ms-3" : "min-[53.75rem]:ms-3 min-[57.5rem]:ms-0 xl:ms-3") : undefined}>
          <Link href={login} className="flex min-h-11 items-center whitespace-nowrap rounded text-[0.96875rem] font-semibold text-accent hover:underline">Sign in</Link>
        </nav>
      )}
    </TopBar>
  );
}
