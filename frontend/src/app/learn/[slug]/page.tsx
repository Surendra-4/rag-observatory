import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ChapterPage } from "@/components/learn/course/ChapterPage";
import { withWords } from "@/components/learn/course/withWords";
import { JsonLd } from "@/components/seo/JsonLd";
import { COURSE } from "@/content/course";
import { chapterPath } from "@/lib/learn/addresses";
import type { Chapter } from "@/lib/learn/course";
import { pictureOfChapter } from "@/lib/og/chapter";
import { pageMeta } from "@/lib/seo/meta";
import { chapterGraph } from "@/lib/seo/schema";

// Every chapter is made when the site is built. Any other address is answered when it is asked for, as under /findings.
export const generateStaticParams = () => COURSE.map(({ slug }) => ({ slug }));

type Props = { params: Promise<{ slug: string }> };

async function chapterAt({ params }: Props): Promise<Chapter> {
  const { slug } = await params;
  return COURSE.find((chapter) => chapter.slug === slug) ?? notFound();
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const chapter = await chapterAt(props);
  return pageMeta({ kind: "page", path: chapterPath(chapter.slug), ...chapter.head, markdown: true, picture: pictureOfChapter(chapter) });
}

export default async function Page(props: Props) {
  const chapter = await chapterAt(props);
  // As it is shown, with the first place of each new word explaining itself. Search engines are told of the chapter as it is written.
  return <><ChapterPage chapter={withWords(chapter)} /><JsonLd graph={chapterGraph(chapter, chapter.head)} /></>;
}
