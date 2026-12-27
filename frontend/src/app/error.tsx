"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { fillsWindow, kindOf } from "@/components/layout/rooms";
import { WRAP } from "@/components/layout/wrap";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/Page";
import { loadAfresh } from "@/lib/loadAfresh";
import { tellOfPageError } from "@/lib/pageErrors";
import { cn } from "@/lib/utils/cn";

/** Drawing the page again is enough for most things. If that was tried before, what broke it is still in memory, and only loading the page afresh helps. */
let tried = false;

/** Under the header, as an address with no page. The home page brings its own `main`, which went with it. */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[page error]", error);
    tellOfPageError(error);
  }, [error]);
  // Whoever uses the keys alone was on something that is gone now: they go on from the way out.
  const wayOut = useRef<HTMLButtonElement>(null);
  useEffect(() => wayOut.current?.focus(), []);
  const again = () => {
    if (tried) loadAfresh();
    else reset();
    tried = true;
  };
  const pathname = usePathname();
  const kind = kindOf(pathname);
  const said = (
    <>
      {/* Said at once to whoever cannot see that the page changed. Out of sight: the header below says it to the others. */}
      <p role="alert" className="sr-only">This page stopped working. Your files are safe.</p>
      <PageHeader title="This page stopped working" description="Your files are safe. Try again, and reload the page if it keeps happening." />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <Button ref={wayOut} onClick={again}>Try again</Button>
        <Link href="/" className="link">Home page</Link>
      </div>
    </>
  );
  if (kind === "home") return <main id="main" tabIndex={-1} className={cn(WRAP, "focus:outline-none")}>{said}</main>;
  // The place of the others, on a page that had the whole width to itself.
  return kind === "sign-in" || fillsWindow(pathname) ? <div className={WRAP}>{said}</div> : said;
}
