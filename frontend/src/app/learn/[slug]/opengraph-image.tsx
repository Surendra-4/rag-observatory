import { notFound } from "next/navigation";
import { COURSE } from "@/content/course";
import { drawChapter } from "@/lib/og/chapter";
import { SIZE, TYPE } from "@/lib/og/paper";

/** True of every chapter. The page gives the words of its own (lib/og/chapter.tsx). */
export const alt = "The name of this chapter and what it teaches, with an engraving of a telescope. How it works, The RAG Observatory.";
export const size = SIZE;
export const contentType = TYPE;
// Drawn when the site is built, also in a static export.
export const dynamic = "force-static";

/** All of them are drawn when the site is built, and there are no others. */
export const generateStaticParams = () => COURSE.map(({ slug }) => ({ slug }));
export const dynamicParams = false;

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return drawChapter(COURSE.find((chapter) => chapter.slug === slug) ?? notFound());
}
