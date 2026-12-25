import { WHO } from "@/components/about/AboutPage";
import { draw } from "@/lib/og/draw";
import { SIZE, TYPE } from "@/lib/og/paper";
import { RoomPicture } from "@/lib/og/pictures";
import { SITE_NAME } from "@/lib/site";

const TITLE = "About";

export const alt = `${TITLE}. ${WHO} ${SITE_NAME}. With the site’s crest.`;
export const size = SIZE;
export const contentType = TYPE;
// Drawn when the site is built, also in a static export.
export const dynamic = "force-static";

export default function Image() {
  return draw(<RoomPicture title={TITLE} sentence={WHO} />);
}
