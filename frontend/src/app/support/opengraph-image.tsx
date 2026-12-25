import { notFound } from "next/navigation";
import { WHY } from "@/components/support/SupportPage";
import { draw } from "@/lib/og/draw";
import { SIZE, TYPE } from "@/lib/og/paper";
import { RoomPicture } from "@/lib/og/pictures";
import { SITE_NAME } from "@/lib/site";
import { waysToGive } from "@/lib/support";

const TITLE = "Support";

export const alt = `${TITLE}. ${WHY} ${SITE_NAME}. With the site’s crest.`;
export const size = SIZE;
export const contentType = TYPE;
// Drawn when the site is built, also in a static export.
export const dynamic = "force-static";

export default function Image() {
  if (!waysToGive()) notFound();
  return draw(<RoomPicture title={TITLE} sentence={WHY} />);
}
