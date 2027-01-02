import Link from "next/link";
import { firstWords } from "@/components/learn/words";
import { buttonClass } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/Page";
import { dayInWords } from "@/lib/findings/posts";
import { firstSentence } from "@/lib/findings/text";
import type { Post } from "@/lib/findings/types";
import { Byline } from "./Dateline";
import { Entry } from "./Entry";
import { Rich } from "./Rich";

/** The questions, each with the verdict on it, in the order they are given: the first sentence of its answer, with the one number that carries it. All are by one author, who is named once above them, with the day of the newest. */
export function PostList({ posts }: { posts: readonly Post[] }) {
  if (!posts.length) {
    return (
      <EmptyState title="Nothing has been written up yet" action={<Link href="/learn" className={buttonClass({ variant: "secondary" })}>How it works</Link>}>
        Each experiment will be written up here, with its numbers. Until then you can read how each step works.
      </EmptyState>
    );
  }
  const newest = posts.map(({ date }) => date).sort()[posts.length - 1];
  // The first verdict on the page that uses a new word lets it explain itself.
  const mark = firstWords((words, id) => `[${words}](${id})`);
  return (
    <>
      <p className="pb-3 text-[0.9375rem] text-fg-muted"><Byline />. The newest is from <time dateTime={newest}>{dayInWords(newest)}</time>.</p>
      <ol className="border-t border-accent">
        {posts.map((post) => <Entry key={post.slug} post={post}><Rich text={mark(firstSentence(post.answer))} facts={post.results.facts} marked /></Entry>)}
      </ol>
    </>
  );
}
