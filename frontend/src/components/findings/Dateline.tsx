import { dayInWords } from "@/lib/findings/posts";
import type { Post } from "@/lib/findings/types";

/** "24 December 2026. About passages and search." Where there is no room for both, the second begins a line of its own. */
export function Dateline({ post: { date, topics } }: { post: Post }) {
  return <><time dateTime={date}>{dayInWords(date)}</time>. <span className="inline-block">About {new Intl.ListFormat("en-GB").format(topics)}.</span></>;
}
