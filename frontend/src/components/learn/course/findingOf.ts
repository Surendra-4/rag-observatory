import { POSTS } from "@/content/findings";
import { firstSentence, plainText } from "@/lib/findings/text";
import { toFinding, type FindingSlug } from "@/lib/learn/findings";

/** A finding as a chapter shows it: its question, which leads to it, and the first sentence of what it answers. */
export function findingOf(slug: FindingSlug): { href: string; label: string; said: string } {
  const { answer, results } = POSTS.find((post) => post.slug === slug)!;
  return { ...toFinding(slug), said: plainText(firstSentence(answer), results.facts) };
}
