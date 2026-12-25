/**
 * The site's light inks for the pictures that shared links show. Where they are drawn there is no style sheet, so they stand
 * here once more: a test compares them with app/globals.css and components/plates/plates.module.css.
 */
export const INKS = {
  bg: "rgb(255 252 247)",
  surface: "rgb(255 255 255)",
  border: "rgb(236 226 214)",
  "border-strong": "rgb(143 133 144)",
  fg: "rgb(27 20 48)",
  "fg-muted": "rgb(86 76 95)",
  accent: "rgb(214 60 22)",
  "accent-strong": "rgb(168 42 11)",
  "accent-fg": "rgb(255 255 255)",
  "accent-text": "rgb(168 42 11)",
  marker: "rgb(255 233 214)",
  gold: "rgb(208 140 34)",
} as const;

/** What the large platforms ask for: 1.91 to 1, at least 1200 pixels wide. */
export const SIZE = { width: 1200, height: 630 };
export const TYPE = "image/png";

/** Some apps show only the square in the middle, from here on. Titles and results stay inside it. */
export const SQUARE_FROM = (SIZE.width - SIZE.height) / 2;
