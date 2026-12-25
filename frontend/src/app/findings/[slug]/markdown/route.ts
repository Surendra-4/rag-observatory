import { POSTS } from "@/content/findings";
import { asMarkdown, pathOf, postCopy } from "@/lib/seo/markdown";

/** A post as Markdown. Its address is /findings/<slug>.md, which `next.config.mjs` leads here: a folder cannot be named so. */
export const dynamic = "force-static";
export const dynamicParams = false;

export const generateStaticParams = () => POSTS.map(({ slug }) => ({ slug }));

export async function GET(_: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const post = POSTS.find((one) => one.slug === slug)!;
  return asMarkdown(postCopy(post), pathOf(post));
}
