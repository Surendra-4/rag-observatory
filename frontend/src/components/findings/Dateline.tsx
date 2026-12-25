import Link from "next/link";
import { dayInWords } from "@/lib/findings/posts";
import type { Post } from "@/lib/findings/types";
import { MAKER } from "@/lib/site";

/** "By Surendra", with the way to the page about them. */
export function Byline() {
  return <>By <Link href={MAKER.page} rel="author" className="link">{MAKER.name}</Link></>;
}

/** "By Surendra, 24 December 2026. About passages and search." Where there is no room for both, the second begins a line of its own. */
export function Dateline({ post: { date, topics } }: { post: Post }) {
  return <><Byline />, <time dateTime={date}>{dayInWords(date)}</time>. <span className="inline-block">About {new Intl.ListFormat("en-GB").format(topics)}.</span></>;
}
