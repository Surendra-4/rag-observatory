import Link from "next/link";
import { ArrowRightIcon } from "@/components/ui/icons";
import { plainText } from "@/lib/findings/text";
import type { Post } from "@/lib/findings/types";

/** The questions of some posts, each as the way to its post. The first is the one to read next, and says so. */
export function Questions({ posts }: { posts: readonly Post[] }) {
  return (
    <ul className="mt-4 border-t border-accent">
      {posts.map(({ slug, title, results: { facts } }, i) => (
        <li key={slug} className="group relative grid gap-x-6 border-b border-border py-5 sm:grid-cols-[3rem_minmax(0,1fr)_auto] sm:items-baseline">
          {i === 0 && <span className="font-display text-[1.0625rem] italic text-accent-text">Next</span>}
          <Link href={`/findings/${slug}`} className="min-w-0 text-balance break-words rounded font-display text-[1.375rem] leading-snug decoration-accent decoration-1 underline-offset-[5px] before:absolute before:inset-0 hover:underline sm:col-start-2">{plainText(title, facts)}</Link>
          <ArrowRightIcon className="shrink-0 self-center text-accent transition-transform duration-200 group-hover:translate-x-1 max-sm:hidden rtl:group-hover:-translate-x-1" />
        </li>
      ))}
    </ul>
  );
}
