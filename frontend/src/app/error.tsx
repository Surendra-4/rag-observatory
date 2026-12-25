"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Crest } from "@/components/brand/Logo";
import { fillsWindow, kindOf } from "@/components/layout/rooms";
import { WRAP } from "@/components/layout/wrap";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/Page";

/** In the frame of the page that broke, as an address with no page. The home page and those to sign in bring their own frame, which went with them. */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error("[page error]", error); }, [error]);
  const pathname = usePathname();
  const alone = kindOf(pathname) === "public";
  const said = (
    <>
      {/* The other pages have it in their header, which still stands. */}
      {alone && <Crest className="-mb-5 mt-12 block text-[1.75rem]" />}
      <PageHeader title="This page stopped working" description="Your files are safe. Try again, and reload the page if it keeps happening." />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <Button onClick={reset}>Try again</Button>
        {/* With a place on it, or whoever is signed in is sent on to Ask, which may be what broke. */}
        <Link href="/#top" className="link">Home page</Link>
      </div>
    </>
  );
  if (alone) return <main className={WRAP}>{said}</main>;
  return fillsWindow(pathname) ? <div className={WRAP}>{said}</div> : said;
}
