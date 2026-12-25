import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReactElement } from "react";
import { ImageResponse } from "next/og";
import { SIZE } from "./paper";

/** The site's two typefaces once more: the library that draws reads no WOFF2 (see fonts/OFL.txt). */
const FACES = [
  { name: "Castoro", file: "castoro-latin.woff", weight: 400, style: "normal" },
  { name: "Castoro", file: "castoro-latin-italic.woff", weight: 400, style: "italic" },
  { name: "Hanken Grotesk", file: "hanken-grotesk-latin-400.woff", weight: 400, style: "normal" },
  { name: "Hanken Grotesk", file: "hanken-grotesk-latin-600.woff", weight: 600, style: "normal" },
] as const;

/** Read when a picture is drawn, not when its file is loaded: a page loads that too, for the size and the alt text. */
const faces = () => Promise.all(FACES.map(async ({ file, ...face }) => ({ ...face, data: await readFile(join(process.cwd(), "src/lib/og/fonts", file)) })));

/** A picture as a PNG file. Next.js draws it once, when the site is built. */
export const draw = async (picture: ReactElement): Promise<ImageResponse> => new ImageResponse(picture, { ...SIZE, fonts: await faces() });
