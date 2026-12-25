import { notFound } from "next/navigation";
import { POSTS } from "@/content/findings";
import { draw } from "@/lib/og/draw";
import { SIZE, TYPE } from "@/lib/og/paper";
import { PostPicture } from "@/lib/og/pictures";

/** True of every post. The page gives the words of its own post (lib/og/post.ts). */
export const alt = "The question of this finding, its result and the chart behind it. Findings, The RAG Observatory.";
export const size = SIZE;
export const contentType = TYPE;
// Drawn when the site is built, also in a static export.
export const dynamic = "force-static";

/** All of them are drawn when the site is built, and there are no others. */
export const generateStaticParams = () => POSTS.map(({ slug }) => ({ slug }));
export const dynamicParams = false;

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return draw(<PostPicture post={POSTS.find((post) => post.slug === slug) ?? notFound()} />);
}
