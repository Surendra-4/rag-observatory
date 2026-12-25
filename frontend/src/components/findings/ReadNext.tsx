import Link from "next/link";
import type { Post } from "@/lib/findings/types";
import { SMALL_TITLE } from "./sizes";

/** The ways on from a post: to the part of the guide that explains its subject, and to the posts nearest to it. */
export function ReadNext({ links }: { links: NonNullable<Post["next"]> }) {
  return (
    <section aria-labelledby="read-next" className="mt-16">
      <h2 id="read-next" className={SMALL_TITLE}>Read next</h2>
      <ul className="reading mt-3 space-y-1">
        {links.map(({ href, label }) => <li key={href}><Link href={href} className="link inline-block py-1.5">{label}</Link></li>)}
      </ul>
    </section>
  );
}
