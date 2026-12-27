/**
 * Where each part of the course is. "How it works" was one long page, and links into it end in "#" and a place: "#step-cut",
 * "#bm25". Its parts move into chapters with addresses of their own, and its terms are in the glossary. This is the one list of
 * what has moved, and `learnHref` (`terms.ts`) the one way to make a link: it leads to the page that has the place now, or to
 * /learn for one that is there still. An old link to a place that has moved is passed on in the browser, since a server never
 * sees what follows the "#".
 *
 * It goes to the browser with every page that has a term on it. The chapters by themselves are in `chapters.ts`, and what one of
 * them says is in `src/content/course`.
 */

import { CHAPTER_SLUGS, GLOSSARY_PATH, chapterPath, chapterWith, placesIn } from "./chapters";
import { GLOSSARY } from "./glossary";

export { CHAPTER_SLUGS, GLOSSARY_PATH, chapterName, chapterPath, chapterWith, placesIn, type ChapterSlug } from "./chapters";

const inGlossary = (place: string): boolean => place === "glossary" || Object.hasOwn(GLOSSARY, place);

/** The page that has a place of the old page now, or none if it is on /learn still. */
export function pageWith(place: string): string | undefined {
  const slug = chapterWith(place);
  return slug ? chapterPath(slug) : inGlossary(place) ? GLOSSARY_PATH : undefined;
}

/** The address of a place of the course, from any page. */
export const placeHref = (place: string): string => `${pageWith(place) ?? "/learn"}#${place}`;

/**
 * Passes an old link on before /learn is drawn. It stands in the page as it is, so it does not wait for the other scripts.
 * Whoever runs no scripts finds the way on at the same place of the page.
 */
export const passOn = (): string => {
  const chapters = Object.fromEntries(CHAPTER_SLUGS.flatMap((slug) => placesIn(slug).map((place) => [place, chapterPath(slug)])));
  const terms = ["glossary", ...Object.keys(GLOSSARY)].join(" ");
  return `(function(){var to=${JSON.stringify(chapters)},at=location.hash.slice(1),on=Object.prototype.hasOwnProperty.call(to,at)?to[at]:at&&${JSON.stringify(` ${terms} `)}.indexOf(" "+at+" ")>=0?"${GLOSSARY_PATH}":"";if(on)location.replace(on+"#"+at)})()`;
};
