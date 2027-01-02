import Link from "next/link";
import { Onward } from "@/components/ui/Arrow";
import { plainText } from "@/lib/findings/text";
import type { Post } from "@/lib/findings/types";

/** The questions of some posts, each as the way to its post. */
export function Questions({ posts }: { posts: readonly Post[] }) {
  return (
    <ul className="mt-4 border-t border-accent">
      {posts.map(({ slug, title, results: { facts } }) => (
        <li key={slug} className="group relative border-b border-border py-5">
          <Link href={`/findings/${slug}`} className="min-w-0 text-balance break-words rounded font-display text-[1.375rem] leading-snug decoration-accent decoration-1 underline-offset-[5px] before:absolute before:inset-0 hover:underline">{plainText(title, facts)}<Onward /></Link>
        </li>
      ))}
    </ul>
  );
}
