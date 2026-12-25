import { draw } from "@/lib/og/draw";
import { findingsPlate } from "@/lib/og/engraving";
import { SIZE, TYPE } from "@/lib/og/paper";
import { RoomPicture } from "@/lib/og/pictures";
import { SITE_NAME } from "@/lib/site";

const TITLE = "Findings";
/** The line of the page, with the short name of its subject: a third line of text would stand on the rule at the foot. */
const SENTENCE = "Questions about RAG that I answered with an experiment, each with its numbers.";

export const alt = `${TITLE}. ${SENTENCE} ${SITE_NAME}. With an engraving of an open notebook, a chart on its page, and a pencil.`;
export const size = SIZE;
export const contentType = TYPE;
// Drawn when the site is built, also in a static export.
export const dynamic = "force-static";

export default function Image() {
  return draw(<RoomPicture title={TITLE} sentence={SENTENCE} plate={findingsPlate()} />);
}
