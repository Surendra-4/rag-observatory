import { firstSentence } from "@/lib/findings/text";
import { chapterPath } from "@/lib/learn/addresses";
import { plainly, type Chapter } from "@/lib/learn/course";
import { chapterTitle } from "@/lib/seo/chapterText";
import { SITE_NAME } from "@/lib/site";
import { draw } from "./draw";
import { learnPlate } from "./engraving";
import { SIZE, TYPE } from "./paper";
import { RoomPicture } from "./pictures";

const sentenceOf = ({ line }: Chapter): string => plainly(firstSentence(line));

/** A chapter as its page opens: its name and what it teaches, under the telescope of "How it works". */
export const drawChapter = (chapter: Chapter) => draw(<RoomPicture long title={chapterTitle(chapter)} sentence={sentenceOf(chapter)} plate={learnPlate()} />);

/** The picture of a chapter for `openGraph.images` of its page. A picture file can give one alt text for all of them only (see `post.ts`). */
export const pictureOfChapter = (chapter: Chapter) => ({
  url: `${chapterPath(chapter.slug)}/opengraph-image`, type: TYPE, ...SIZE,
  alt: `${chapterTitle(chapter)}. ${sentenceOf(chapter)} How it works, ${SITE_NAME}. With an engraving of a telescope turned to a star.`,
});
