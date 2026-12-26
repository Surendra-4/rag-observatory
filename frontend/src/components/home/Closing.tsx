import Link from "next/link";
import { REPO } from "@/components/layout/SiteFooter";
import { WRAP } from "@/components/layout/wrap";
import { SITE_COSTS } from "@/lib/site";
import { SUPPORT, waysToGive } from "@/lib/support";
import { cn } from "@/lib/utils/cn";
import { QUIET, SAY, SPREAD, TITLE } from "./look";
import { OwnQuestion } from "./OwnQuestion";
import { UseOwnFiles } from "./WayIn";

/** The end of the page. Where no way to give is set, it is served as if there had never been a word about one. */
export function Closing() {
  return waysToGive() ? <><OwnFiles /><SupportTheSite /></> : <OwnFiles />;
}

/** A question of one's own, and what to know before bringing files. */
function OwnFiles() {
  return (
    <section aria-labelledby="own-files" className="border-t border-border bg-surface-raised dark:bg-surface">
      <div className={cn(WRAP, "py-14 sm:pb-[4.75rem] sm:pt-[4.75rem]")}>
        <div className={SPREAD}>
          <div>
            <h2 id="own-files" className={TITLE}>Now ask your own files</h2>
            <p className={cn(SAY, "mt-[1.125rem]")}>Signing up costs nothing.</p>
            <UseOwnFiles className="mt-3" />
          </div>
          <OwnQuestion />
        </div>
        <ul aria-label="Before you bring your files" className="mt-12 grid gap-x-14 border-t border-border text-[0.9375rem] leading-[1.6] text-fg-muted max-lg:divide-y max-lg:divide-border sm:mt-16 lg:grid-cols-3 [&>li]:py-5">
          <li><strong className="font-semibold text-fg">Your files are private.</strong> Only you can search, list and delete what you load.</li>
          <li><strong className="font-semibold text-fg">Private has limits.</strong> Whoever runs the server can read or delete what is stored on it, and your questions go to the chat model that whoever runs it chose, with the passages found. <Link href="/privacy" className="link text-fg">See what it keeps</Link>.</li>
          <li><strong className="font-semibold text-fg">The code is public.</strong> <a href={REPO} className="link text-fg">Read it on GitHub</a>, or run all of it on your own computer.</li>
        </ul>
      </div>
    </section>
  );
}

/** What the site costs, in the words of the Support page, and the way there. */
function SupportTheSite() {
  return (
    <section aria-labelledby="support-the-site" className={cn(WRAP, SPREAD, "!gap-y-[1.125rem] py-14 sm:py-[4.75rem]")}>
      <h2 id="support-the-site" className={TITLE}>Support the site</h2>
      <div>
        <p className={cn(SAY, "max-w-[33em]")}>{SITE_COSTS} If you want to give something, the Support page says how.</p>
        <Link href={SUPPORT} className={cn(QUIET, "mt-3")}>How to give</Link>
      </div>
    </section>
  );
}
