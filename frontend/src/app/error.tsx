"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Crest } from "@/components/brand/Logo";
import { fillsWindow, kindOf } from "@/components/layout/rooms";
import { WRAP } from "@/components/layout/wrap";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/Page";
import { loadAfresh } from "@/lib/loadAfresh";
import { tellOfPageError } from "@/lib/pageErrors";

/** Drawing the page again is enough for most things. If that was tried before, what broke it is still in memory, and only loading the page afresh helps. */
let tried = false;

/** In the frame of the page that broke, as an address with no page. The home page and those to sign in bring their own frame, which went with them. */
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
  const alone = kindOf(pathname) === "public";
  const said = (
    <>
      {/* The other pages have it in their header, which still stands. */}
      {alone && <Crest className="-mb-5 mt-12 block text-[1.75rem]" />}
      {/* Said at once to whoever cannot see that the page changed. Out of sight: the header below says it to the others. */}
      <p role="alert" className="sr-only">This page stopped working. Your files are safe.</p>
      <PageHeader title="This page stopped working" description="Your files are safe. Try again, and reload the page if it keeps happening." />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <Button ref={wayOut} onClick={again}>Try again</Button>
        {/* With a place on it, or whoever is signed in is sent on to Ask, which may be what broke. */}
        <Link href="/#top" className="link">Home page</Link>
      </div>
    </>
  );
  if (alone) return <main className={WRAP}>{said}</main>;
  return fillsWindow(pathname) ? <div className={WRAP}>{said}</div> : said;
}
