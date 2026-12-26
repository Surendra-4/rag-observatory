/**
 * What each public page says of itself to search and answer engines, in the words of schema.org: what it is, who made it,
 * when, and where its numbers come from. `<JsonLd>` puts it on the page.
 *
 * It says only what the page shows, or what the repository says of itself, and takes it from the modules the page is made of:
 * nothing is typed here a second time. There are no ratings, no reviews and no organization, for there are none.
 */

import type { Metadata } from "next";
import { SECTIONS } from "@/components/learn/anchors";
import { termsIn } from "@/components/learn/terms";
import { ACCOUNT_PAGES, ROOMS } from "@/components/layout/rooms";
import { REPO } from "@/components/layout/SiteFooter";
import { dayInWords } from "@/lib/findings/posts";
import { plainText } from "@/lib/findings/text";
import type { Post } from "@/lib/findings/types";
import { withCommas } from "@/lib/findings/units";
import { COURSE } from "@/content/course";
import { GLOSSARY_PATH, chapterPath } from "@/lib/learn/addresses";
import type { Chapter } from "@/lib/learn/course";
import { GLOSSARY, GLOSSARY_GROUPS, type GlossaryId } from "@/lib/learn/glossary";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { learnHref } from "@/lib/learn/terms";
import { MAKER, SITE_NAME, absolute, handleOf } from "@/lib/site";
import { SUPPORT } from "@/lib/support";
import { chapterTitle } from "./chapterText";
import { TERMS } from "./guideText";

export type Thing = { readonly "@type": string | readonly string[]; readonly "@id"?: string; readonly [property: string]: unknown };
export type Graph = readonly Thing[];

/** What a page says of itself in its head. */
type Head = Pick<Metadata, "title" | "description">;

const LANGUAGE = "en";
const LICENSE = `${REPO}/blob/main/LICENSE`;

const refTo = ({ "@id": id }: Thing) => ({ "@id": id });

// ---- On more than one page ---- //

/** The same person with the same id on every page. Their address is the page about them, as Google asks of an author who has one. */
const AUTHOR: Thing = {
  "@type": "Person",
  "@id": absolute("/#author"),
  name: MAKER.name,
  url: absolute(MAKER.page),
  sameAs: [MAKER.github, MAKER.x],
};

/** A page goes by the name that the header or the account menu has for it, which is its heading too. */
const NAMES: ReadonlyMap<string, string> = new Map([...ROOMS, ...ACCOUNT_PAGES].map(({ href, label }) => [href, label]));
const nameOf = (path: string): string => NAMES.get(path) ?? SITE_NAME;

const pageAt = (path: string, { description }: Head, more?: Omit<Thing, "@type"> & { "@type"?: Thing["@type"] }): Thing => ({
  "@type": "WebPage",
  "@id": absolute(`${path}#page`),
  url: absolute(path),
  name: nameOf(path),
  description: description ?? undefined,
  inLanguage: LANGUAGE,
  ...more,
});

/** The way down to a page: the home page, what lies between, the page itself. */
const trailTo = (path: string, ...steps: readonly { name: string; path: string }[]): Thing => ({
  "@type": "BreadcrumbList",
  "@id": absolute(`${path}#breadcrumb`),
  itemListElement: [{ name: SITE_NAME, path: "/" }, ...steps].map((step, i) => ({ "@type": "ListItem", position: i + 1, name: step.name, item: absolute(step.path) })),
});

// ---- The home page ---- //

/**
 * The site's name is read from the `WebSite` of the home page and from nowhere else. The product has no node of its own: Google
 * asks a `WebApplication` for ratings, and there are none. What it is stands in the description.
 */
export function homeGraph({ description }: Head): Graph {
  const site: Thing = {
    "@type": "WebSite",
    "@id": absolute("/#website"),
    url: absolute(),
    name: SITE_NAME,
    alternateName: SITE_NAME.replace(/^The /, ""),
    description: description ?? undefined,
    inLanguage: LANGUAGE,
    isAccessibleForFree: true,
    author: refTo(AUTHOR),
    publisher: refTo(AUTHOR),
  };
  const code: Thing = {
    "@type": "SoftwareSourceCode",
    "@id": absolute("/#code"),
    url: REPO,
    name: SITE_NAME,
    codeRepository: REPO,
    license: LICENSE,
    author: refTo(AUTHOR),
  };
  return [site, AUTHOR, pageAt("/", { description }, { isPartOf: refTo(site) }), code];
}

// ---- How it works ---- //

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A term is defined under its usual name, which is the one people look for. Its plain name on the page goes with it. */
function termAt(id: GlossaryId): Thing {
  const { name, term, short, definition } = GLOSSARY[id];
  const others = [...(same(name, term) ? [] : [name]), ...(short && !same(short, term) && term.includes(short) ? [short] : [])];
  return {
    "@type": "DefinedTerm",
    "@id": absolute(learnHref(id)),
    url: absolute(learnHref(id)),
    name: same(name, term) ? name : term,
    alternateName: others.length ? others : undefined,
    description: definition,
  };
}

/** The glossary as a set of terms, which stands whole on its own page. */
const TERM_SET: Thing = { "@type": "DefinedTermSet", "@id": absolute(`${GLOSSARY_PATH}#glossary`), url: absolute(GLOSSARY_PATH), name: TERMS.title };

export function learnGraph(head: Head): Graph {
  const path = "/learn";
  const chapters = COURSE.map((chapter): Thing => ({ "@type": "LearningResource", "@id": absolute(`${chapterPath(chapter.slug)}#page`), url: absolute(chapterPath(chapter.slug)), name: chapterTitle(chapter) }));
  const parts = SECTIONS.map(({ id, title }): Thing => ({ "@type": "WebPageElement", "@id": absolute(`${path}#${id}`), url: absolute(`${path}#${id}`), name: title }));
  const trail = trailTo(path, { name: nameOf(path), path });
  const about = termAt("rag");
  const page = pageAt(path, head, {
    "@type": ["WebPage", "LearningResource"],
    learningResourceType: "Guide",
    about: refTo(about),
    teaches: LAB_GUIDE.map(({ learn }) => learn),
    isAccessibleForFree: true,
    author: refTo(AUTHOR),
    publisher: refTo(AUTHOR),
    breadcrumb: refTo(trail),
    hasPart: [...chapters, TERM_SET, ...parts].map(refTo),
  });
  return [AUTHOR, page, trail, about, ...chapters, TERM_SET, ...parts];
}

/** The glossary: a page about its set of terms, each defined there. */
export function glossaryGraph(head: Head): Graph {
  const trail = trailTo(GLOSSARY_PATH, { name: nameOf("/learn"), path: "/learn" }, { name: TERMS.title, path: GLOSSARY_PATH });
  const set: Thing = { ...TERM_SET, inLanguage: LANGUAGE, hasDefinedTerm: GLOSSARY_GROUPS.flatMap(({ id }) => termsIn(id)).map(termAt) };
  const page = pageAt(GLOSSARY_PATH, head, {
    "@type": ["WebPage", "LearningResource"],
    name: TERMS.title,
    learningResourceType: "Glossary",
    isPartOf: { "@type": "LearningResource", name: nameOf("/learn"), url: absolute("/learn") },
    mainEntity: refTo(set),
    isAccessibleForFree: true,
    author: refTo(AUTHOR),
    publisher: refTo(AUTHOR),
    breadcrumb: refTo(trail),
  });
  return [AUTHOR, page, trail, set];
}

/** A chapter of the course: a text to learn from, a part of the guide, with its own sections. */
export function chapterGraph(chapter: Chapter, head: Head): Graph {
  const [path, name] = [chapterPath(chapter.slug), chapterTitle(chapter)];
  const trail = trailTo(path, { name: nameOf("/learn"), path: "/learn" }, { name, path });
  const about = termAt(chapter.about);
  const page = pageAt(path, head, {
    "@type": ["WebPage", "LearningResource"],
    name,
    learningResourceType: "Chapter",
    isPartOf: { "@type": "LearningResource", name: nameOf("/learn"), url: absolute("/learn") },
    about: refTo(about),
    teaches: chapter.sections.map(({ title }) => title),
    isAccessibleForFree: true,
    author: refTo(AUTHOR),
    publisher: refTo(AUTHOR),
    breadcrumb: refTo(trail),
  });
  return [AUTHOR, page, trail, about];
}

// ---- Findings ---- //

const FINDINGS = "/findings";
const pathOf = ({ slug }: Post): string => `${FINDINGS}/${slug}`;
const headlineOf = ({ title, results: { facts } }: Post): string => plainText(title, facts);

export function findingsGraph(posts: readonly Post[], head: Head): Graph {
  const trail = trailTo(FINDINGS, { name: nameOf(FINDINGS), path: FINDINGS });
  const list: Thing = {
    "@type": "ItemList",
    "@id": absolute(`${FINDINGS}#list`),
    numberOfItems: posts.length,
    itemListElement: posts.map((post, i) => ({ "@type": "ListItem", position: i + 1, url: absolute(pathOf(post)), name: headlineOf(post) })),
  };
  const page = pageAt(FINDINGS, head, { "@type": "CollectionPage", author: refTo(AUTHOR), breadcrumb: refTo(trail), mainEntity: refTo(list) });
  return [AUTHOR, page, trail, list];
}

/** The titles of the charts and tables of a post: what was measured. */
function measuredIn({ sections, results: { sweeps, bars, tables } }: Post): string[] {
  const titles = sections.flatMap(({ blocks }) => blocks.flatMap((block) => {
    switch (block.type) {
      case "sweep": return [sweeps[block.of].title];
      case "bars": return [bars[block.of].title];
      case "sets": return block.of.map((set) => bars[set.bars].title);
      case "table": return [tables[block.of].title];
      default: return [];
    }
  }));
  return [...new Set(titles)];
}

/** Whether a results file holds passages of the texts that were searched. Those have licenses of their own, so the repository's is not the file's. */
const quotesItsTexts = ({ results: { tables } }: Post): boolean => Object.values(tables).some(({ columns }) => columns.some(({ key }) => key === "passage"));

/** The script that wrote the numbers of a post. */
const scriptOf = ({ results: { made } }: Post): Thing => ({
  "@type": "SoftwareSourceCode",
  "@id": `${REPO}/blob/main/${made.script}`,
  url: `${REPO}/blob/main/${made.script}`,
  name: made.script,
  programmingLanguage: made.script.endsWith(".py") ? "Python" : "TypeScript",
  codeRepository: REPO,
  license: LICENSE,
  author: refTo(AUTHOR),
});

/** The file that the numbers of a post were read from. It is a data set where it holds numbers alone. */
function resultsOf(post: Post): Thing {
  const { slug, results: { made } } = post;
  const measured = measuredIn(post);
  const file = { name: `${slug}.json`, contentUrl: `${REPO}/raw/main/frontend/src/content/findings/${slug}.json`, encodingFormat: "application/json" };
  const either = {
    "@id": absolute(`${pathOf(post)}#results`),
    url: absolute(pathOf(post)),
    name: `Results: ${headlineOf(post)}`,
    description: `The numbers behind “${headlineOf(post)}”, as a script wrote them on ${dayInWords(made.on)}. Measured: ${measured.join("; ")}. Made with ${made.data.map(({ name }) => name).join("; ")}.`,
    creator: refTo(AUTHOR),
    dateCreated: made.on,
    isAccessibleForFree: true,
    isBasedOn: [refTo(scriptOf(post)), ...made.data.map(({ name, what }) => ({ "@type": "CreativeWork", name, description: withCommas(what) }))],
  };
  return quotesItsTexts(post)
    ? { "@type": "CreativeWork", ...either, encoding: { "@type": "MediaObject", ...file } }
    : { "@type": "Dataset", ...either, license: LICENSE, variableMeasured: measured, distribution: { "@type": "DataDownload", ...file } };
}

/**
 * A finding is a `BlogPosting`: a dated write-up in the first person, and one of the three kinds of article that Google reads. A
 * `TechArticle` is a how-to or a specification, and a `ScholarlyArticle` would claim a journal that there is not. The page
 * shows one date, the day it was written, so there is no other here.
 */
export function postGraph(post: Post): Graph {
  const path = pathOf(post);
  const [headline, description] = [headlineOf(post), plainText(post.answer, post.results.facts)];
  const trail = trailTo(path, { name: nameOf(FINDINGS), path: FINDINGS }, { name: headline, path });
  const page = pageAt(path, { description }, { name: headline, breadcrumb: refTo(trail) });
  const [script, results] = [scriptOf(post), resultsOf(post)];
  const article: Thing = {
    "@type": "BlogPosting",
    "@id": absolute(`${path}#article`),
    url: absolute(path),
    mainEntityOfPage: refTo(page),
    headline,
    description,
    image: absolute(`${path}/opengraph-image`),
    datePublished: post.date,
    inLanguage: LANGUAGE,
    isAccessibleForFree: true,
    author: refTo(AUTHOR),
    publisher: refTo(AUTHOR),
    about: post.topics.map((name) => ({ "@type": "Thing", name })),
    isBasedOn: [refTo(results), refTo(script)],
  };
  return [AUTHOR, page, trail, article, results, script];
}

// ---- Privacy ---- //

export function privacyGraph(head: Head): Graph {
  const path = "/privacy";
  const trail = trailTo(path, { name: nameOf(path), path });
  return [AUTHOR, pageAt(path, head, { breadcrumb: refTo(trail) }), trail];
}

// ---- Support ---- //

/** A page like any other: the way to give is on it to read, and there is no organization and no offer to describe. */
export function supportGraph(head: Head): Graph {
  const name = "Support";
  const trail = trailTo(SUPPORT, { name, path: SUPPORT });
  return [AUTHOR, pageAt(SUPPORT, head, { name, breadcrumb: refTo(trail) }), trail];
}

// ---- The author ---- //

/**
 * The page about the author. As in Google's example the person stands inside the page, whose `mainEntity` they are, with the
 * names of their accounts as other names. It asks for a picture, a byline and counts of followers too, where a page shows them: this one does not.
 */
export function profileGraph(head: Head): Graph {
  const path = MAKER.page;
  const trail = trailTo(path, { name: nameOf(path), path });
  const person = { ...AUTHOR, alternateName: [MAKER.github, MAKER.x].map(handleOf) };
  return [pageAt(path, head, { "@type": "ProfilePage", breadcrumb: refTo(trail), mainEntity: person }), trail];
}
