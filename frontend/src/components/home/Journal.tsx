import Link from "next/link";
import { Rich } from "@/components/findings/Rich";
import { WRAP } from "@/components/layout/wrap";
import { Onward } from "@/components/ui/Arrow";
import { POSTS } from "@/content/findings";
import { toFinding, type FindingSlug } from "@/lib/learn/findings";
import { cn } from "@/lib/utils/cn";
import { Arrow } from "./Course";
import { JOURNAL } from "./entries";
import { SAY, SPREAD, TITLE } from "./look";
import { SmallChart } from "./SmallChart";

/** The posts that have no entry here, by their questions with the usual term in them. */
const OTHERS = POSTS.filter((post) => !JOURNAL.some((entry) => entry.post.slug === post.slug)).map(({ slug }) => toFinding(slug as FindingSlug));

/** Three of the experiments, set like the contents of a journal: the question, its result with the numbers that carry it, and one small chart. Under them the questions of the others. */
export function Journal() {
  return (
    <section aria-labelledby="experiments" className={cn(WRAP, SPREAD, "py-14 sm:pb-[5.625rem] sm:pt-[4.75rem]")}>
      <div>
        <h2 id="experiments" className={TITLE}>From the experiments</h2>
        <p className={cn(SAY, "mt-[1.125rem] max-w-[21em]")}>Each has a short answer, the numbers behind it and the script that made them.</p>
        <Link href="/findings" className="group mt-3 inline-flex min-h-11 items-center rounded font-semibold text-accent-text decoration-accent/50 decoration-1 underline-offset-[6px] hover:underline">All findings<Arrow /></Link>
      </div>
      <div>
      <ol className="border-t border-accent">
        {JOURNAL.map(({ post: { slug, title, results: { facts } }, result, chart }) => (
          <li key={slug} className="group relative grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-5 border-b border-border py-7 lg:grid-cols-[minmax(0,1fr)_16.5rem]">
            <div className="min-w-0">
              <h3 className="font-display text-[1.625rem] leading-[1.2] tracking-[-0.008em]">
                {/* All of the entry leads to the post. */}
                <Link href={`/findings/${slug}`} className="decoration-accent/50 decoration-1 underline-offset-[6px] before:absolute before:inset-0 before:rounded focus-visible:outline-none focus-visible:before:outline focus-visible:before:outline-2 focus-visible:before:outline-accent group-hover:underline"><Rich text={title} facts={facts} /><Onward /></Link>
              </h3>
              <p className="mt-2.5 max-w-[60ch] leading-[1.6] text-fg-muted"><Rich text={result} facts={facts} /></p>
            </div>
            <SmallChart {...chart} />
          </li>
        ))}
      </ol>
      <h3 className="mt-6">Also measured</h3>
      <ul className="mt-1">
        {OTHERS.map(({ href, label }) => <li key={href}><Link href={href} className="link inline-block py-1.5">{label}</Link></li>)}
      </ul>
      </div>
    </section>
  );
}
