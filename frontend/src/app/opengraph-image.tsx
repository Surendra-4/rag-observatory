import { draw } from "@/lib/og/draw";
import { HOME_PICTURE } from "@/lib/og/home";
import { SIZE, TYPE } from "@/lib/og/paper";
import { HomePicture } from "@/lib/og/pictures";

/** Open Graph and X both show it. */
export const { alt } = HOME_PICTURE;
export const size = SIZE;
export const contentType = TYPE;
// Drawn when the site is built, also in a static export.
export const dynamic = "force-static";

export default function Image() {
  return draw(<HomePicture />);
}
