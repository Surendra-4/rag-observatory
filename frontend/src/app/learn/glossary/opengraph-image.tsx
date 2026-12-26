import { GLOSSARY_LINE } from "@/components/learn/anchors";
import { draw } from "@/lib/og/draw";
import { learnPlate } from "@/lib/og/engraving";
import { SIZE, TYPE } from "@/lib/og/paper";
import { RoomPicture } from "@/lib/og/pictures";
import { SITE_NAME } from "@/lib/site";

const TITLE = "Glossary";

export const alt = `${TITLE}. ${GLOSSARY_LINE} How it works, ${SITE_NAME}. With an engraving of a telescope turned to a star.`;
export const size = SIZE;
export const contentType = TYPE;
// Drawn when the site is built, also in a static export.
export const dynamic = "force-static";

export default function Image() {
  return draw(<RoomPicture title={TITLE} sentence={GLOSSARY_LINE} plate={learnPlate()} />);
}
