import { COURSE } from "@/content/course";
import { chapterPath } from "@/lib/learn/addresses";
import { asMarkdown, chapterCopy } from "@/lib/seo/markdown";

/** A chapter as Markdown. Its address is /learn/<slug>.md, which `next.config.ts` leads here: a folder cannot be named so. */
export const dynamic = "force-static";
export const dynamicParams = false;

export const generateStaticParams = () => COURSE.map(({ slug }) => ({ slug }));

export async function GET(_: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const chapter = COURSE.find((one) => one.slug === slug)!;
  return asMarkdown(chapterCopy(chapter), chapterPath(chapter.slug));
}
