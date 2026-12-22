"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { apiFetch } from "@/lib/api/client";
import { cn } from "@/lib/utils/cn";

/** Pages with a sign-in card, where someone may try their account from the live site. */
const CARD_PATHS = ["/login", "/signup", "/reset"];

/** Whether the server is a preview build, which keeps its own accounts and files. */
export async function isPreview(signal?: AbortSignal): Promise<boolean> {
  const health = await apiFetch<{ preview?: unknown }>("/health", { signal });
  return health.preview === true;
}

/**
 * Says so on a preview build, so nobody wonders why their live account does not
 * work here. Asks the server once; shows nothing on the live site or when the
 * server cannot be reached.
 */
export function PreviewNotice() {
  const pathname = usePathname();
  const [preview, setPreview] = React.useState(false);

  React.useEffect(() => {
    const request = new AbortController();
    isPreview(request.signal).then(setPreview, () => {});
    return () => request.abort();
  }, []);

  const onCard = CARD_PATHS.includes(pathname);
  return (
    <div role="status" className={preview ? cn("pointer-events-none z-20", placement(pathname)) : undefined}>
      {preview && (onCard ? (
        <p className="flex items-baseline gap-3 border-t border-border bg-surface px-4 py-3 text-sm sm:mx-auto sm:max-w-[28rem] sm:rounded-card sm:border sm:shadow-float">
          <Dot />
          <span><strong className="font-semibold">This is a preview build.</strong> It has its own accounts and files, separate from the live site.</span>
        </p>
      ) : (
        <p className="flex w-fit items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-sm font-semibold text-fg-muted shadow-card">
          <Dot />
          Preview build: separate data
        </p>
      ))}
    </div>
  );
}

/**
 * Where the notice goes. None of these moves the page when it appears.
 *
 * Sticking to the bottom from the very end of the page keeps room of its own
 * there, so it never covers the last thing on the page: the end of a sign-in
 * form on a phone (wider screens have room under the card), or the footer of
 * the home and privacy pages. Pages in the app keep room at their end already,
 * so there it floats.
 */
function placement(pathname: string): string {
  if (CARD_PATHS.includes(pathname)) return "sticky bottom-0 sm:fixed sm:inset-x-0 sm:p-5";
  if (pathname === "/" || pathname === "/privacy") return "sticky bottom-0 p-3 sm:p-5";
  // Above the uploads dock while that shows (it sets --uploads-dock to its height), not under it.
  return "fixed bottom-[var(--uploads-dock,0px)] left-0 p-3 sm:p-5";
}

function Dot() {
  return <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 translate-y-px rounded-full bg-warning" />;
}
