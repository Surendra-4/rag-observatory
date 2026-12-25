import { describe, expect, it } from "vitest";
import { POSTS } from "@/content/findings";
import { plainText } from "@/lib/findings/text";
import { feed } from "@/lib/seo/feed";
import { answerOf, titleOf } from "@/lib/seo/markdown";
import { MAKER, absolute } from "@/lib/site";

const ATOM = "http://www.w3.org/2005/Atom";
const read = (xml: string) => new DOMParser().parseFromString(xml, "application/xml").documentElement;
const children = (parent: Element, name: string) => [...parent.children].filter((child) => child.localName === name);
const only = (parent: Element, name: string): Element => {
  const found = children(parent, name);
  expect(found, name).toHaveLength(1);
  return found[0];
};
const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;

describe("the feed of the Findings", () => {
  const root = read(feed());
  const entries = children(root, "entry");

  it("has what RFC 4287 asks of a feed", () => {
    expect([root.localName, root.namespaceURI]).toEqual(["feed", ATOM]);
    for (const name of ["id", "title"]) expect(only(root, name).textContent).not.toBe("");
    expect(only(root, "updated").textContent).toMatch(MOMENT);
    expect(["name", "uri"].map((part) => only(only(root, "author"), part).textContent)).toEqual([MAKER.name, absolute(MAKER.page)]);
    expect(children(root, "link").map((link) => [link.getAttribute("rel"), link.getAttribute("type"), link.getAttribute("href")])).toEqual([
      ["self", "application/atom+xml", absolute("/findings/feed.xml")], ["alternate", "text/html", absolute("/findings")],
    ]);
  });

  it("lists every post, the newest first, each with its address, its days, its answer and its full text", () => {
    expect(entries.map((entry) => only(entry, "title").textContent)).toEqual(POSTS.map(titleOf));
    const days = entries.map((entry) => only(entry, "published").textContent!);
    expect(days).toEqual([...days].sort().reverse());
    expect(only(root, "updated").textContent).toBe(entries.map((entry) => only(entry, "updated").textContent!).sort().at(-1));
    entries.forEach((entry, i) => {
      expect(only(entry, "updated").textContent).toMatch(MOMENT);
      expect(days[i]).toBe(`${POSTS[i].date}T00:00:00Z`);
      expect(only(entry, "link").getAttribute("href")).toBe(absolute(`/findings/${POSTS[i].slug}`));
      expect(only(entry, "summary").textContent).toBe(answerOf(POSTS[i]));
      const content = only(entry, "content");
      expect(content.getAttribute("type")).toBe("html");
      const page = new DOMParser().parseFromString(content.textContent!, "text/html").body;
      expect([...page.querySelectorAll("h2")].map(({ textContent }) => textContent)).toEqual([...POSTS[i].sections.map(({ title }) => plainText(title, POSTS[i].results.facts)), ...(POSTS[i].next ? ["Read next"] : []), "How it was measured"]);
      expect(page.querySelectorAll("table").length).toBeGreaterThan(0);
    });
  });

  it("names every post for good, by a name that does not go with the address of the site", () => {
    const names = [root, ...entries].map((one) => only(one, "id").textContent);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(["/findings", ...POSTS.map(({ slug }) => `/findings/${slug}`)].map((path) => `tag:rag-observatory.vercel.app,2026-12-24:${path}`));
  });
});
