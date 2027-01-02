import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChapterPage } from "@/components/learn/course/ChapterPage";
import { GlossaryPage } from "@/components/learn/GlossaryPage";
import { everyPlace } from "@/components/learn/places";
import { COURSE } from "@/content/course";
import { GLOSSARY } from "@/lib/learn/glossary";
import { chapterMarkdown, glossaryMarkdown } from "@/lib/seo/markdown";
import { bare, lines, tables, words } from "./reading";

/**
 * Holds the Markdown of the course to its pages, as this site says them. What it says hangs on what its build knows of the server, so
 * a test file for another case sets that before anything is loaded.
 */
export function heldToThePages() {
  // One chapter at a time: a test that makes the whole course at once would depend on how busy the machine is.
  describe.each(COURSE.map((chapter) => [chapter.slug, chapter] as const))("the Markdown of the chapter %s", (_, chapter) => {
    const page = document.createElement("div");
    page.innerHTML = renderToString(<ChapterPage chapter={chapter} />);
    const markdown = chapterMarkdown(chapter);

    it("says nothing that the page does not say", () => {
      // How a kind of index searches is drawn with a figure between its parts, and a setting has its usual name once more for a screen reader.
      const shown = bare(page.textContent!);
      const said = lines(markdown).filter((line) => !/^The page: /.test(line)).flatMap((line) => {
        const text = words(line);
        if (line.startsWith("### On this site")) return text.replace(/ \([^()]+\)$/, "");
        if (text.startsWith("Words to know: ")) return text.slice(15).split(/, (?![^(]*\))/).map((word) => word.replace(/ \([^()]+\)$/, ""));
        if (text.startsWith("What to do, in ")) return "What to do";
        if (text.startsWith("Figure: ")) return text.slice(8);
        if (/^\d+: .+: “.+”$/.test(text)) return text.replace(/^\d+: /, "").split(": “");
        // The passages of a drawing stand under each other there.
        if (text.includes("” / “")) return text.slice(text.indexOf("“") + 1, -1).split("” / “");
        // A name with its usual term, what it does, and what it costs.
        return text.split(/(?<=\))\. | (?=Costs: )/);
      });
      expect([...said, ...tables(markdown).flat().flat()].filter((text) => !shown.includes(bare(text)))).toEqual([]);
    });

    it("leaves nothing out that the page says, but for its drawings, its boxes of defaults and the ways on", () => {
      const all = bare(markdown.split("\n").map(words).join("\n"));
      const said = [...page.querySelectorAll("h1 > span:last-child, h2, h3, p, li, dt, dd, th, td, blockquote, figcaption")]
        .filter((one) => !one.closest("nav") && !one.querySelector("p, li, dl, button, blockquote") && !one.closest("button"))
        .filter((one) => !/^(?:By default|Left out|Setting|What to look for|Words to know|What to (?:do|notice))/.test(one.textContent!) && one.closest("dl")?.previousElementSibling?.textContent !== "By default")
        .filter((one) => !one.closest("ol")?.querySelector("svg") && !/^You make an account first/.test(one.textContent!) && !one.closest('figure[aria-label="How two made-up lists are merged"]'))
        .filter((one) => !(one.tagName === "LI" && one.closest("#try"))) // the steps have their numbers there
        .filter((one) => !(one.tagName === "LI" && one.querySelector(":scope > span[aria-hidden]"))) // and here
        .filter((one) => !one.closest("[id^=index-] figure")); // the drawing of a kind of index
      expect(said.length).toBeGreaterThan(40);
      const plain = (text: string) => bare(text.replace(/^Figure\s*\d*\.?/, "").replace(/^\d+(?=\D)/, ""));
      expect([...new Set(said.map(({ textContent }) => textContent!))].filter((text) => !all.includes(plain(text)) && !all.includes(bare(text)))).toEqual([]);
    });

    it("gives every address whole, and leaves no mark of the author's in it", () => {
      expect([...markdown.matchAll(/\]\(([^)]*)\)/g)].map(([, address]) => address).filter((address) => !/^https?:\/\/[^/]+/.test(address))).toEqual([]);
      expect(markdown).not.toMatch(/\{[^{}\n]*\}|learn:|\bundefined\b/);
    });
  });

  describe("the Markdown of the glossary", () => {
    const page = document.createElement("div");
    page.innerHTML = renderToString(<GlossaryPage places={everyPlace()} />);
    const markdown = glossaryMarkdown();

    it("has every term with what the page says of it, in its order, and nothing else", () => {
      const entries = lines(markdown).filter((line) => line.startsWith("- ")).map((line) => bare(words(line)));
      expect(entries).toEqual([...page.querySelectorAll("dl > div")].map((entry) => bare(entry.textContent!)));
      expect(entries).toHaveLength(Object.keys(GLOSSARY).length);
      expect(lines(markdown).filter((line) => line.startsWith("## ")).map(words)).toEqual([...page.querySelectorAll("h2")].map(({ textContent }) => textContent));
    });
  });
}
