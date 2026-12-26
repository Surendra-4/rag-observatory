"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { statusApi } from "@/lib/api";
import { cn } from "@/lib/utils/cn";
import { fillsWindow, type PageKind } from "./rooms";
import { useKindOf } from "./useRooms";

/** Pages with a sign-in card, where someone may try their account from the live site. */
const CARD_PATHS = ["/login", "/signup", "/reset"];

/**
 * Says so on a preview build, so nobody wonders why their live account does not
 * work here. Shows nothing on the live site. The server is asked until it has
 * answered once: when it cannot be reached, again on the next page.
 */
export function PreviewNotice() {
  const pathname = usePathname();
  const [preview, setPreview] = React.useState<boolean | null>(null);
  const kind = useKindOf(pathname);
  const unknown = preview === null;

  React.useEffect(() => {
    if (!unknown) return;
    const request = new AbortController();
    statusApi.getHealth(request.signal).then((health) => setPreview(health.preview === true), () => {});
    return () => request.abort();
  }, [unknown, pathname]);

  const onCard = CARD_PATHS.includes(pathname);
  const asLine = fillsWindow(pathname);
  return (
    <div role="status" data-preview-line={(preview && asLine) || undefined} className={preview ? cn("pointer-events-none z-20", placement(pathname, kind)) : undefined}>
      {preview && (onCard ? (
        <p className="flex items-baseline gap-3 border-t border-border bg-surface px-4 py-3 text-sm sm:mx-auto sm:max-w-[28rem] sm:rounded-card sm:border sm:shadow-float">
          <Dot />
          <span><strong className="font-semibold">This is a preview build.</strong> It has its own accounts and files, separate from the live site.</span>
        </p>
      ) : (
        <p className={cn("flex items-center gap-2 border-border bg-surface text-sm font-medium text-fg-muted", asLine ? "h-full justify-center border-t" : "w-fit rounded border px-3 py-1.5 shadow-card")}>
          <Dot />
          Preview build: separate data
        </p>
      ))}
    </div>
  );
}

/**
 * Where the notice goes. None of these moves the page when it appears, but for one that fills the window: every place on
 * it is taken, so it gives way to a line at the bottom (--preview-line in globals.css).
 *
 * Sticking to the bottom from the very end of the page keeps room of its own
 * there, so it never covers the last thing on the page: the end of a sign-in
 * form on a phone (wider screens have room under the card), or the footer that
 * visitors have. The rooms keep room at their end already, so there it floats.
 *
 * On a page of the app it stays above the uploads dock, which sets
 * --uploads-dock to its height while it shows.
 */
function placement(pathname: string, kind: PageKind): string {
  if (CARD_PATHS.includes(pathname)) return "sticky bottom-0 sm:fixed sm:inset-x-0 sm:p-5";
  if (fillsWindow(pathname)) return "fixed inset-x-0 bottom-0 h-[var(--preview-line,2rem)]";
  const withFooter = pathname === "/" || kind === "reading";
  return cn("bottom-[var(--uploads-dock,0px)] p-3 sm:p-5", withFooter ? "sticky" : "fixed left-0");
}

function Dot() {
  return <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-warning" />;
}
