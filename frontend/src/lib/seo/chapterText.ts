/**
 * A chapter of the course as a text: what `components/learn/course/ChapterPage.tsx` shows someone without an account, in its
 * order, from the same module. Its drawings are their captions. `tests/unit/seo/chapters.test.tsx` holds it to the page.
 */

import { exampleOf } from "@/components/learn/course/exampleOf";
import { promptOf } from "@/components/learn/course/promptOf";
import { experimentsOf } from "@/components/learn/course/experimentOf";
import { findingOf } from "@/components/learn/course/findingOf";
import { CUTTING_CAPTION } from "@/components/learn/drawings/CuttingDrawing";
import { MERGE_CAPTION } from "@/components/learn/drawings/MergeDrawing";
import type { Piece } from "@/lib/findings/text";
import { chapterName } from "@/lib/learn/addresses";
import type { Experiment } from "@/lib/learn/guide";
import { ABLE, LEAVES_OUT, MEASURED_IN, TRY_IT, alike, cellsOf, lastWords, readSaid, say, type Block as ChapterBlock, type Chapter, type FigureId, type Said, type Text } from "@/lib/learn/course";
import { FOUR_CUTS } from "@/lib/learn/cutting";
import { toFinding } from "@/lib/learn/findings";
import { ASKED, FOUND, MISSED, verdictOn, wordsOf } from "@/lib/learn/measuring";
import { READ } from "@/lib/learn/reading";
import { STEPS, type StepId } from "@/lib/learn/steps";
import { learnHref, termOf } from "@/lib/learn/terms";
import { absolute } from "@/lib/site";
import { code, em, heading, link, list, p, strong, type Block, type Words } from "./document";
import { withTerm } from "./guideText";
import { textOfKinds } from "./kindsText";

/** The name of a chapter with the usual term of its subject, as at the top of its page. */
export const chapterTitle = ({ slug, term }: Pick<Chapter, "slug" | "term">): string => (term ? `${chapterName(slug)}: ${term}` : chapterName(slug));

function rich(text: Text): Words {
  const one = (piece: Said | Piece): Words[number] => {
    switch (piece.type) {
      case "words": return piece.text;
      case "quote": return say(piece.name, piece.unit);
      case "italics": return em(...piece.pieces.map(one));
      case "code": return code(piece.pieces.map(one).join(""));
      case "term": return link(absolute(learnHref(piece.id)), ...piece.pieces.map(one));
      case "link": return link(piece.href.startsWith("/") ? absolute(piece.href) : piece.href, ...piece.pieces.map(one));
    }
  };
  return readSaid(text).map(one);
}

const CAPTIONS: Partial<Record<StepId, string>> = { cut: CUTTING_CAPTION, merge: MERGE_CAPTION };

function step(id: StepId): Block[] {
  const { name, term, words, what, how, setting, look, leftOut } = STEPS[id];
  return [
    heading(3, `On this site: ${withTerm(name, termOf(term).term)}`),
    p(strong(what)), p(how),
    ...(CAPTIONS[id] ? [p(strong("Figure:"), ` ${CAPTIONS[id]}`)] : []),
    p(strong("Setting:"), ` ${setting}`),
    ...(leftOut ? [p(strong("When it is left out:"), ` ${leftOut}`)] : []),
    p(strong("What to look for:"), ` ${look}`),
    p(strong("Words to know:"), ` ${words.map((word) => withTerm(termOf(word).name, termOf(word).term)).join(", ")}`),
  ];
}

/** What there is to read in a drawing, for the drawings that hold words. */
function readIn(figure: FigureId): Block[] {
  switch (figure) {
    case "idea": return [];
    case "ways-to-cut": return [list(FOUR_CUTS.map(({ name, passages }) => [strong(`${name}:`), ` ${passages.map((passage) => `“${passage.replace(/\s+/g, " ").trim()}”`).join(" / ")}`]))];
    case "reading-order": return [list(READ.map(({ name, text }) => [strong(`${name}:`), ` ${text}`]))];
    case "the-prompt": return [list(promptOf().map(({ name, says, lines }) => [strong(`${name}:`), ` ${says} ${lines.join(" ")}`]))];
    case "alike": {
      const { question, passages } = alike();
      return [p(em(question)), list(passages.map(({ place, similarity, quote }) => [`“${quote}”: ${similarity.toFixed(2)} in place ${place}`]))];
    }
    case "found": return [
      p(em(ASKED)), list(FOUND.map((passage) => [`${wordsOf(passage)} `, strong(verdictOn(passage))]), true),
      p(`${wordsOf(MISSED)} `, strong(verdictOn({ ...MISSED, missed: true }))),
    ];
  }
}

function blocksOf(block: ChapterBlock): Block[] {
  switch (block.type) {
    case "p": return [p(...rich(block.text))];
    case "list": return [list(block.items.map(rich), block.numbered)];
    case "ways": return [list(block.ways.map(({ name, term, text, costs }) => [strong(term ? `${name} (${term})` : name), ". ", ...rich(text), ...(costs ? [" Costs: ", ...rich(costs)] : [])]), block.numbered)];
    case "note": return [p(strong(`${block.title}:`), " ", ...rich(block.text))];
    case "table": return [
      p(strong(block.title)),
      block.of === "words"
        ? { type: "table", numbers: block.head.map(() => false), head: block.head.map((name) => [name]), rows: block.rows.map((cells) => cells.map(rich)) }
        : { type: "table", numbers: block.head.map((_, i) => i > 0), head: block.head.map((name) => [name]), rows: cellsOf(block.rows).map((cells) => cells.map((cell) => [cell])) },
      ...(block.caption ? [p(...rich(block.caption))] : []),
    ];
    case "figure": return [p(strong("Figure:"), " ", ...rich(block.caption)), ...readIn(block.of)];
    case "example": {
      const { question, quote, file, answer, n } = exampleOf(block);
      return [p(em(question)), p(`${n}: `, em(file), `: “${quote}”`), p(strong("Answer:"), ` ${answer}`), p(...rich(block.text))];
    }
    case "step": return step(block.id);
    case "kinds": return textOfKinds();
    case "sum": return lastWords(block).map((said) => p(...said.flatMap((text, i) => [...(i ? [" "] : []), ...rich(text)])));
  }
}

/** An experiment of the lab guide, as the end of a chapter gives it. */
const experiment = ({ title, learn, room, steps, notice }: Experiment): Block[] => [
  heading(3, title), p(strong(learn)),
  p(strong("What to do"), ", in ", link(absolute(room.href), room.name), ":"), list(steps.map((text) => [text]), true),
  p(strong("What to notice."), ` ${notice}`),
];

/** All of a chapter under its title. */
export function textOfChapter(chapter: Chapter): Block[] {
  const { line, able, sections, leavesOut, tryIt, measured } = chapter;
  const [first, ...others] = experimentsOf(chapter);
  const found = measured.by.length ? findingOf(measured.by[0]) : null;
  return [
    p(...rich(line)),
    p(strong(ABLE), " ", ...rich(able)),
    ...(found ? [p(strong(`${MEASURED_IN.title}:`), " ", link(absolute(found.href), found.label), ` ${found.said}`)] : []),
    ...sections.flatMap(({ title, blocks }) => [heading(2, title), ...blocks.flatMap(blocksOf)]),
    heading(2, MEASURED_IN.title),
    ...(measured.by.length ? [list(measured.by.map((slug) => {
      const { href, label } = findingOf(slug);
      return [link(absolute(href), label)];
    }))] : []),
    p(...rich(measured.not)),
    heading(2, LEAVES_OUT), p(...leavesOut.flatMap((text, i) => [...(i ? [" "] : []), ...rich(text)])),
    heading(2, TRY_IT.title),
    ...(first ? experiment(first) : []),
    ...("text" in tryIt ? [p(...rich(tryIt.text)), p(link(absolute(tryIt.href), tryIt.label))] : []),
    ...others.flatMap(experiment),
  ];
}
