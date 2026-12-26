import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { JsonLd } from "@/components/seo/JsonLd";
import { REPO } from "@/components/layout/SiteFooter";
import { COURSE } from "@/content/course";
import { POSTS } from "@/content/findings";
import { chapterGraph, findingsGraph, glossaryGraph, homeGraph, learnGraph, postGraph, privacyGraph, profileGraph, supportGraph, type Graph, type Thing } from "@/lib/seo/schema";
import { MAKER, SITE_NAME, SITE_URL } from "@/lib/site";
import { post as sample } from "../../setup/samplePost";

const HEAD = { title: "A title", description: "What the page is about." };
const PAGES: Readonly<Record<string, Graph>> = {
  "/": homeGraph(HEAD),
  "/learn": learnGraph(HEAD),
  ...Object.fromEntries(COURSE.map((chapter) => [`/learn/${chapter.slug}`, chapterGraph(chapter, HEAD)])),
  "/learn/glossary": glossaryGraph(HEAD),
  "/findings": findingsGraph(POSTS, HEAD),
  "/about": profileGraph(HEAD),
  "/privacy": privacyGraph(HEAD),
  "/support": supportGraph(HEAD),
  ...Object.fromEntries(POSTS.map((post) => [`/findings/${post.slug}`, postGraph(post)])),
};
const pages = Object.entries(PAGES);

/** The page's data as a reader of the page gets it. */
function read(graph: Graph): { "@context": string; "@graph": Thing[] } {
  const page = document.createElement("div");
  page.innerHTML = renderToStaticMarkup(createElement(JsonLd, { graph }));
  const scripts = page.querySelectorAll("script");
  expect(scripts).toHaveLength(1);
  expect(page.childNodes).toHaveLength(1);
  expect(scripts[0].type).toBe("application/ld+json");
  return JSON.parse(scripts[0].textContent!);
}

/** Everything in it that has properties, at any depth. */
const within = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.flatMap(within) : typeof value === "object" && value !== null ? [value as Record<string, unknown>, ...Object.values(value).flatMap(within)] : [];
const typesIn = (graph: Graph) => [...new Set(within(graph).flatMap((thing) => (thing["@type"] ?? []) as string | string[]))].sort();
const texts = (graph: Graph) => within(graph).flatMap((thing) => Object.values(thing).flat().filter((value) => typeof value === "string"));

describe("what a page says of itself", () => {
  it.each(pages)("is one script on %s, whole and readable", (_, graph) => {
    const data = read(graph);
    expect(data["@context"]).toBe("https://schema.org");
    expect(data["@graph"]).toEqual(JSON.parse(JSON.stringify(graph)));
    for (const text of texts(graph)) expect(text).not.toMatch(/undefined|NaN|\[object|^\s*$|[{}]/);
  });

  it.each(pages)("names only whole addresses on %s: of this site, of its author, of the repository", (_, graph) => {
    const addresses = texts(graph).filter((text) => /^(?:[a-z]+:)?\/|^#/i.test(text));
    expect(addresses.length).toBeGreaterThan(5);
    const known = [`${SITE_URL}/`, REPO, MAKER.github, MAKER.x];
    for (const address of addresses) {
      expect(known.some((start) => address === start || address.startsWith(start.endsWith("/") ? start : `${start}/`)), address).toBe(true);
      expect(new URL(address).href).toBe(address);
    }
  });

  it.each(pages)("gives each thing on %s one id, and refers to nothing that is not there", (_, graph) => {
    const ids = graph.map((thing) => thing["@id"]);
    expect(new Set(ids).size).toBe(ids.length);
    const named = within(graph).filter((thing) => thing["@type"]).map((thing) => thing["@id"]);
    const meant = within(graph).filter((thing) => !thing["@type"]).map((thing) => thing["@id"]);
    for (const id of meant) expect(named).toContain(id);
  });

  it("claims no more than each page can back", () => {
    const below = ["BreadcrumbList", "ListItem", "Person"];
    expect(typesIn(PAGES["/"])).toEqual(["Person", "SoftwareSourceCode", "WebPage", "WebSite"]);
    expect(typesIn(PAGES["/learn"])).toEqual(["DefinedTerm", "DefinedTermSet", "LearningResource", "WebPage", "WebPageElement", ...below].sort());
    for (const { slug } of COURSE) expect(typesIn(PAGES[`/learn/${slug}`])).toEqual(["DefinedTerm", "LearningResource", "WebPage", ...below].sort());
    expect(typesIn(PAGES["/learn/glossary"])).toEqual(["DefinedTerm", "DefinedTermSet", "LearningResource", "WebPage", ...below].sort());
    expect(typesIn(PAGES["/findings"])).toEqual(["CollectionPage", "ItemList", ...below].sort());
    expect(typesIn(PAGES["/privacy"])).toEqual(["WebPage", ...below].sort());
    expect(typesIn(PAGES["/support"])).toEqual(["WebPage", ...below].sort());
    expect(typesIn(PAGES["/about"])).toEqual(["ProfilePage", ...below].sort());
    const post = ["BlogPosting", "CreativeWork", "SoftwareSourceCode", "Thing", "WebPage", ...below];
    expect(typesIn(PAGES["/findings/chunk-size"])).toEqual(["DataDownload", "Dataset", ...post].sort());
    expect(typesIn(PAGES["/findings/rank-fusion"])).toEqual(["MediaObject", ...post].sort());
  });

  it("has a way down to every page but the first, of two steps at least", () => {
    for (const [path, graph] of pages) {
      const trail = graph.find((thing) => thing["@type"] === "BreadcrumbList");
      if (path === "/") expect(trail).toBeUndefined();
      else {
        const steps = trail!.itemListElement as { position: number; item: string }[];
        expect(steps.map(({ position }) => position)).toEqual(steps.map((_, i) => i + 1));
        expect(steps[0].item).toBe(`${SITE_URL}/`);
        expect(steps.at(-1)!.item).toBe(SITE_URL + path);
        expect(steps).toHaveLength(path.split("/").length);
      }
    }
  });

  it("cannot be ended by a text that is in it", () => {
    const title = "</script><script>alert(1)</script><!-- & \u2028 \"quoted\" \\";
    const data = read(postGraph({ ...sample, title }));
    expect(data["@graph"].find((thing) => thing["@type"] === "BlogPosting")).toMatchObject({ headline: title });
    expect(renderToStaticMarkup(createElement(JsonLd, { graph: postGraph({ ...sample, title }) })).match(/<\/?script/g)).toHaveLength(2);
  });
});

describe("the numbers of a post", () => {
  const named = (graph: Graph, end: string) => graph.find((thing) => thing["@id"]?.endsWith(end))!;

  it("are a data set under the repository's license where the file holds numbers alone, and not where it quotes the texts", () => {
    const sets = POSTS.filter((post) => named(postGraph(post), "#results")["@type"] === "Dataset").map(({ slug }) => slug);
    expect(sets.sort()).toEqual(["chunk-size", "how-many-passages", "how-small", "which-index"]);
    for (const post of POSTS) {
      const results = named(postGraph(post), "#results");
      const quotes = JSON.stringify(post.results.tables).includes('"passage":');
      expect(results.license === undefined, post.slug).toBe(quotes);
      expect((results.description as string).length).toBeGreaterThan(50);
      expect((results.description as string).length).toBeLessThan(5000);
    }
  });

  it("come from the script and the file in the repository", () => {
    for (const post of POSTS) {
      const graph = postGraph(post);
      expect(named(graph, "#article").isBasedOn).toEqual([{ "@id": `${SITE_URL}/findings/${post.slug}#results` }, { "@id": `${REPO}/blob/main/${post.results.made.script}` }]);
      expect(named(graph, "#results")).toMatchObject({ dateCreated: post.results.made.on });
      expect(texts(graph)).toContain(`${REPO}/raw/main/frontend/src/content/findings/${post.slug}.json`);
      expect(named(graph, post.results.made.script).programmingLanguage).toBe(post.results.made.script.endsWith(".py") ? "Python" : "TypeScript");
    }
  });
});

describe("the site and its author", () => {
  it("names the site on the home page and nowhere else, with the address of that page", () => {
    expect(PAGES["/"][0]).toMatchObject({ "@type": "WebSite", name: SITE_NAME, alternateName: "RAG Observatory", url: `${SITE_URL}/`, description: HEAD.description });
    for (const [path, graph] of pages) if (path !== "/") expect(typesIn(graph)).not.toContain("WebSite");
  });

  const people = (graph: Graph) => within(graph).filter((thing) => thing["@type"] === "Person");
  const PERSON = { "@type": "Person", "@id": `${SITE_URL}/#author`, name: "Surendra", url: `${SITE_URL}/about`, sameAs: ["https://github.com/Surendra-4", "https://x.com/initlayers"] };

  it.each(pages)("name one and the same person on %s, whose address is the page about them", (_, graph) => {
    expect(people(graph)).toHaveLength(1);
    expect(people(graph)[0]).toMatchObject(PERSON);
  });

  it("are the site’s author on the home page, and a post’s on its own", () => {
    const by = { author: { "@id": PERSON["@id"] }, publisher: { "@id": PERSON["@id"] } };
    expect(PAGES["/"][0]).toMatchObject(by);
    for (const post of POSTS) expect(postGraph(post).find((thing) => thing["@type"] === "BlogPosting")).toMatchObject(by);
  });

  it("have a page that is about that one person, who stands inside it as Google asks, with the names of their accounts", () => {
    const [page] = PAGES["/about"];
    expect(page).toMatchObject({ "@type": "ProfilePage", url: PERSON.url, name: "About", description: HEAD.description });
    // What is not on the page is not here: no picture, no byline, no place, no work.
    expect(page.mainEntity).toEqual({ ...PERSON, alternateName: ["Surendra-4", "initlayers"] });
  });
});
