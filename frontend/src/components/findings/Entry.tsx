import Link from "next/link";
import { Onward } from "@/components/ui/Arrow";
import type { Post } from "@/lib/findings/types";
import { EntryChart } from "./EntryChart";
import { Rich } from "./Rich";
import { LISTED } from "./sizes";

/** A post in a list, as in the contents of a journal: its question, what came out, and its chart in small. All of it leads to the post. */
export function Entry({ post, children }: { post: Post; children: React.ReactNode }) {
  return (
    <li className="relative grid border-b border-border gap-x-12 gap-y-6 py-8 md:grid-cols-[minmax(0,1fr)_16.5rem] md:items-center lg:gap-x-20 lg:py-9">
      <div className="max-w-[40rem]">
        <h2 className="break-words font-display text-[1.625rem] leading-[1.2] tracking-[-0.01em] sm:text-[1.875rem]">
          <Link href={`/findings/${post.slug}`} className={LISTED}><Rich text={post.title} facts={post.results.facts} /><Onward /></Link>
        </h2>
        <p className="reading mt-3 max-w-none text-fg-muted">{children}</p>
      </div>
      <EntryChart post={post} className="pointer-events-none" />
    </li>
  );
}
