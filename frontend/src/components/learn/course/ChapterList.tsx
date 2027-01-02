import Link from "next/link";
import { DoubleRule } from "@/components/brand/DoubleRule";
import { LISTED } from "@/components/findings/sizes";
import { Onward } from "@/components/ui/Arrow";
import { Numeral } from "@/components/ui/Numeral";
import { COURSE } from "@/content/course";
import { GLOSSARY_PATH, chapterPath } from "@/lib/learn/addresses";
import { plainly } from "@/lib/learn/course";
import { chapterTitle } from "@/lib/seo/chapterText";
import { GLOSSARY_IN_SHORT, TERMS } from "@/lib/seo/guideText";
import { SECTION } from "../SectionTitle";
import { firstWords } from "../words";
import { Say } from "./Say";
import { CHAPTERS_PART } from "../anchors";

/** The chapters in the order to read them, each with what it teaches and the names of its sections. */
export function ChapterList() {
  // The first of these short texts to use a new word lets it explain itself.
  const mark = firstWords((words, id) => `[${words}](help:${id})`);
  return (
    <section id={CHAPTERS_PART.id} tabIndex={-1} aria-labelledby="chapters-title" className={SECTION}>
      <h2 id="chapters-title" className="mb-5 font-display text-[1.75rem] font-normal leading-tight tracking-[-0.012em] sm:text-[2.125rem]">{CHAPTERS_PART.title}</h2>
      <DoubleRule />
      <ol>
        {COURSE.map((chapter, i) => (
          <li key={chapter.slug} className="relative grid grid-cols-[3.75rem_minmax(0,1fr)] items-baseline border-b border-border pb-6 pt-5">
            <Numeral n={i + 1} className="text-2xl leading-none" />
            <div className="min-w-0 max-w-[46rem]">
              <h3 className="font-display text-[1.625rem] font-normal leading-[1.2] tracking-[-0.008em]"><Link href={chapterPath(chapter.slug)} className={LISTED}>{chapterTitle(chapter)}<Onward /></Link></h3>
              <p className="mt-1.5 leading-relaxed [text-wrap:pretty]"><Say text={mark(plainly(chapter.line))} /></p>
              {/* Thirteen chapters with none marked leave a newcomer to guess: the mark of the home page's course. */}
              {i === 0 && <p className="mt-2"><span className="rounded bg-accent-soft px-2 py-0.5 text-sm font-semibold text-accent-text ring-1 ring-inset ring-accent/25">Begin here</span></p>}
              <p className="mt-2 text-[0.9375rem] leading-relaxed text-fg-muted [text-wrap:pretty]"><Say text={mark(chapter.sections.map(({ title }) => title).join("\u00a0· "))} /></p>
            </div>
          </li>
        ))}
      </ol>
      <p className="border-b border-border py-5 ps-[3.75rem]"><Link href={GLOSSARY_PATH} className="link font-semibold">{TERMS.title}</Link>: {GLOSSARY_IN_SHORT}</p>
    </section>
  );
}
