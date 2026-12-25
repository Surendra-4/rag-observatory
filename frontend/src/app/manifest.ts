import type { MetadataRoute } from "next";
import { SITE_DESCRIPTION, SITE_NAME, SITE_SHORT_NAME } from "@/lib/site";

// Written when the site is built, also in a static export.
export const dynamic = "force-static";

/** The paper of the light look: `bg` in DESIGN.md. */
const PAPER = "#FFFCF7";

/**
 * What a device needs to put the site among its apps. The icons are files of this folder, drawn from icon.svg. The one on
 * paper leaves room around the crest, so a device may cut it round.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: SITE_NAME,
    short_name: SITE_SHORT_NAME,
    description: SITE_DESCRIPTION,
    lang: "en",
    start_url: "/",
    // A window of its own that keeps the way back: pages here lead to others.
    display: "minimal-ui",
    background_color: PAPER,
    theme_color: PAPER,
    icons: [
      { src: "/icon1.png", sizes: "192x192", type: "image/png" },
      { src: "/icon2.png", sizes: "512x512", type: "image/png" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png", purpose: "maskable" },
    ],
  };
}
