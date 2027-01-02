import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AboutRoute, { metadata as aboutHead } from "@/app/about/page";
import ListRoute, { metadata as listHead } from "@/app/findings/page";
import PrivacyRoute, { metadata as privacyHead } from "@/app/privacy/page";
import TermsRoute, { metadata as termsHead } from "@/app/terms/page";
import { PostPage } from "@/components/findings/PostPage";
import { ChapterPage } from "@/components/learn/course/ChapterPage";
import { SECTIONS } from "@/components/learn/anchors";
import { GlossaryPage } from "@/components/learn/GlossaryPage";
import { everyPlace } from "@/components/learn/places";
import { REPO } from "@/components/layout/SiteFooter";
import { COURSE } from "@/content/course";
import { POSTS } from "@/content/findings";
import { setToken } from "@/lib/auth/token";
import { dayInWords } from "@/lib/findings/posts";
import { chapterGraph, findingsGraph, glossaryGraph, learnGraph, postGraph, privacyGraph, profileGraph, termsGraph, type Graph, type Thing } from "@/lib/seo/schema";
import { SITE_URL, handleOf } from "@/lib/site";
import { READERS, at, clearTheStage, openAt, setTheStage } from "../learn/stage";

const auth = vi.hoisted(() => ({ reader: null as unknown }));
vi.mock("next/link", () => import("../learn/RouterLink"));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth.reader }));
vi.setConfig({ testTimeout: 60_000 }); // it makes the whole of "How it works" and of every post

/** The words of a place, with single spaces. */
const wordsOf = (place: Element | null | undefined) => place?.textContent?.replace(/\s+/g, " ").trim();
const the = (graph: Graph, type: string) => graph.find((thing) => [thing["@type"]].flat().includes(type))!;
const written = (page: HTMLElement) => JSON.parse(page.querySelector('script[type="application/ld+json"]')!.textContent!)["@graph"];
const plainly = (graph: Graph) => JSON.parse(JSON.stringify(graph));
/** The page names the author that its data has, and leads to the address that the data gives for them. */
function namesTheAuthor(place: Element, graph: Graph) {
  const { name, url } = the(graph, "Person") as { name?: string; url?: string };
  const link = place.querySelector('a[rel="author"]')!;
  expect([wordsOf(link), SITE_URL + link.getAttribute("href")]).toEqual([name, url]);
  expect(wordsOf(place)).toMatch(new RegExp(`^By ${name}\\b`));
}

describe("the data of How it works", () => {
  afterEach(clearTheStage);

  it("has the parts and the lessons that a visitor reads there, each at its place, and the glossary", async () => {
    auth.reader = READERS.visitor;
    setTheStage();
    setToken(null);
    await openAt();
    const graph = learnGraph({});
    const page = the(graph, "LearningResource");
    expect(wordsOf(document.querySelector("h1"))).toBe(page.name);
    const chapters = COURSE.map(({ slug }) => ({ "@id": `${SITE_URL}/learn/${slug}#page` }));
    const sections = SECTIONS.map(({ id }) => ({ "@id": `${SITE_URL}/learn#${id}` }));
    expect(page.hasPart).toEqual([...chapters, { "@id": `${SITE_URL}/learn/glossary#glossary` }, ...sections]);
    for (const { "@id": id } of sections) {
      const part = graph.find((thing) => thing["@id"] === id)!;
      expect(wordsOf(at(new URL(id).hash.slice(1)).querySelector("h2"))).toBe(part.name);
    }
    for (const lesson of page.teaches as string[]) expect(at("experiments")).toHaveTextContent(lesson);
  });
});

describe("the data of the glossary", () => {
  it("defines every term that the page shows, in its order and in its words, each at its place", () => {
    auth.reader = READERS.visitor;
    const { container } = render(<GlossaryPage places={everyPlace()} />);
    const graph = glossaryGraph({});
    expect(wordsOf(container.querySelector("h1"))).toBe(the(graph, "LearningResource").name);
    const shown = [...container.querySelectorAll("dl > div")];
    const terms = the(graph, "DefinedTermSet").hasDefinedTerm as Thing[];
    expect(terms.map(({ url }) => url)).toEqual(shown.map(({ id }) => `${SITE_URL}/learn/glossary#${id}`));
    terms.forEach(({ name, alternateName, description }, i) => {
      const title = wordsOf(shown[i].querySelector("dt"));
      for (const called of [name, alternateName ?? []].flat() as string[]) expect(title).toContain(called);
      expect(shown[i].querySelector("dd")!.firstChild!.textContent).toBe(description);
    });
  });
});

describe("the data of a chapter", () => {
  it.each(COURSE.map((chapter) => [chapter.slug, chapter] as const))("says of %s what the chapter says", (_, chapter) => {
    auth.reader = READERS.visitor;
    const { container } = render(<ChapterPage chapter={chapter} />);
    const page = the(chapterGraph(chapter, chapter.head), "LearningResource");
    expect(wordsOf(container.querySelector("h1 > span:last-child"))).toBe(page.name);
    const titles = [...container.querySelectorAll("h2")].map(wordsOf);
    for (const title of page.teaches as string[]) expect(titles).toContain(title);
    expect(page.description).toBe(chapter.head.description);
  });
});

describe("the data of the findings", () => {
  it("lists the posts as the page does", () => {
    auth.reader = READERS.visitor;
    const { container } = render(<ListRoute />);
    const graph = findingsGraph(POSTS, listHead);
    expect(written(container)).toEqual(plainly(graph));
    expect(wordsOf(screen.getByRole("heading", { level: 1 }))).toBe(the(graph, "CollectionPage").name);
    const listed = the(graph, "ItemList").itemListElement as { url: string; name: string }[];
    expect(listed.map(({ url, name }) => [new URL(url).pathname, name])).toEqual([...container.querySelectorAll("h2 a")].map((link) => [link.getAttribute("href"), wordsOf(link)]));
    namesTheAuthor(container.querySelector("ol")!.previousElementSibling!, graph);
  });

  it.each(POSTS.map((post) => [post.slug, post] as const))("says of %s what the post says", (_, post) => {
    auth.reader = READERS.visitor;
    const { container } = render(<PostPage post={post} />);
    const graph = postGraph(post);
    const article = the(graph, "BlogPosting");
    const [verdict, more, dateline] = container.querySelectorAll("header p");
    expect(article.headline).toBe(wordsOf(container.querySelector("h1")));
    expect(article.description).toBe(`${wordsOf(verdict)} ${wordsOf(more)}`);
    namesTheAuthor(dateline, graph);
    expect(dateline.querySelector("time")).toHaveAttribute("datetime", article.datePublished as string);
    expect(dateline).toHaveTextContent(dayInWords(article.datePublished as string));
    for (const { name } of article.about as { name: string }[]) expect(dateline).toHaveTextContent(name);

    const method = container.querySelector("#method")!;
    const script = the(graph, "SoftwareSourceCode");
    expect([...method.querySelectorAll("a")].map(({ href }) => href)).toContain(script.url);
    expect(method).toHaveTextContent(script.name as string);
    const results = graph.find((thing) => thing["@id"]?.endsWith("#results"))!;
    expect(method).toHaveTextContent(dayInWords(results.dateCreated as string));
    for (const { name, description } of (results.isBasedOn as { name?: string; description?: string }[]).slice(1)) {
      expect(method).toHaveTextContent(name!);
      expect(method).toHaveTextContent(description!);
    }
    for (const title of (results.variableMeasured ?? []) as string[]) expect(wordsOf(container)).toContain(title);
  });
});

describe("the data of About", () => {
  it("is about the person whom the page names, by the accounts that it leads to", () => {
    const { container } = render(<AboutRoute />);
    const graph = profileGraph(aboutHead);
    expect(written(container)).toEqual(plainly(graph));
    const page = the(graph, "ProfilePage");
    expect(page.name).toBe(wordsOf(container.querySelector("h1")));
    const { name, sameAs, alternateName } = page.mainEntity as { name: string; sameAs: string[]; alternateName: string[] };
    expect(wordsOf(container)).toContain(`I’m ${name}. `);
    const accounts = [...container.querySelectorAll<HTMLAnchorElement>('a[rel="me"]')];
    expect(accounts.map(({ href }) => href)).toEqual(sameAs);
    expect(accounts.map((link) => wordsOf(link)!.replace("@", ""))).toEqual(alternateName);
    expect(sameAs.map(handleOf)).toEqual(alternateName);
  });
});

describe("the data of Terms", () => {
  it("goes by the title of the page", () => {
    const { container } = render(<TermsRoute />);
    const graph = termsGraph(termsHead);
    expect(written(container)).toEqual(plainly(graph));
    expect(the(graph, "WebPage").name).toBe(wordsOf(container.querySelector("h1")));
    expect(wordsOf(container)).toContain(termsHead.description!.match(/^.*?\./)![0]);
  });
});

describe("the data of Privacy", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("goes by the title of the page", () => {
    auth.reader = READERS.visitor;
    vi.stubGlobal("fetch", () => new Promise(() => {})); // it asks which ways to sign in there are
    const { container } = render(<PrivacyRoute />);
    const graph = privacyGraph(privacyHead);
    expect(written(container)).toEqual(plainly(graph));
    expect(the(graph, "WebPage").name).toBe(wordsOf(container.querySelector("h1")));
    expect(container.querySelector(`a[href^="${REPO}"]`)).not.toBeNull();
  });
});
