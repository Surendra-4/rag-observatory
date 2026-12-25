import { SITE_NAME } from "@/lib/site";
import { SIZE, TYPE } from "./paper";

/** The picture of the home page (`app/opengraph-image.tsx`) for `openGraph.images` of a page that has none of its own. */
export const HOME_PICTURE = {
  url: "/opengraph-image", type: TYPE, ...SIZE,
  alt: `${SITE_NAME}. Learn how AI finds its answers. With an engraving of an observatory, its telescope turned to a star.`,
};
