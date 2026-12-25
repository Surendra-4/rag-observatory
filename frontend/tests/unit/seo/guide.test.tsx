import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import { guideMarkdown } from "@/lib/seo/markdown";
import { setToken } from "@/lib/auth/token";
import { READERS, clearTheStage, openAt, setTheStage } from "../../components/learn/stage";
import { bare, lines, tables, words } from "./reading";

const auth = vi.hoisted(() => ({ reader: null as unknown }));
vi.mock("next/link", () => import("../../components/learn/RouterLink"));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth.reader }));
// Each test opens all of the longest page there is, which took a machine with other work more than a minute.
vi.setConfig({ testTimeout: 600_000 });

beforeEach(() => {
  auth.reader = READERS.visitor;
  setTheStage();
  setToken(null);
});
afterEach(clearTheStage);

/** The guide as a visitor has it, with everything in it open. */
async function opened(): Promise<HTMLElement> {
  await openAt();
  for (const button of [...document.querySelectorAll("button")].filter(({ textContent }) => /Open every/.test(textContent!) && !/^Close/.test(textContent!))) fireEvent.click(button);
  for (const button of document.querySelectorAll('button[aria-expanded="false"]')) fireEvent.click(button);
  return document.body;
}

describe("the Markdown of the guide", () => {
  const markdown = guideMarkdown();

  it("says nothing that the page does not say", async () => {
    const page = bare((await opened()).textContent!);
    /** Only here: a setting that several kinds have is explained once. */
    const own = /^\*\*Settings explained with another kind:/;
    const said = lines(markdown).filter((line) => !/^The page: /.test(line) && !own.test(line)).flatMap((line) => {
      const text = words(line);
      if (line.startsWith("#")) return text.replace(/^\d+\. /, "").replace(/ \([^()]+\)$/, "");
      if (text.startsWith("Words to know: ")) return text.slice(15).split(/, (?![^(]*\))/).map((word) => word.replace(/ \([^()]+\)$/, ""));
      if (text.startsWith("What to do, in ")) return "What to do";
      // Between a setting or a term and what it is, the page has the usual name once more for a screen reader.
      return text.split(/ \([^()]+\): /);
    });
    const cells = tables(markdown).flat().flat().map((cell) => cell.replace(/^(?:Better|Worse|Mixed|Same)\. /, ""));
    expect([...said, ...cells].filter((text) => !page.includes(bare(text)))).toEqual([]);
  });

  it("leaves nothing out that the page says, but for its drawings and its boxes of defaults", async () => {
    const page = await opened();
    const all = bare(markdown.split("\n").map(words).join("\n"));
    const said = [...page.querySelectorAll("h1, h2, h3, h4, .reading, dd")].filter((one) => !one.closest("figure, nav") && !one.querySelector("a, button, li, dl") && one.closest("dl")?.previousElementSibling?.textContent !== "By default");
    expect(said.length).toBeGreaterThan(200);
    expect([...new Set(said.map(({ textContent }) => textContent!))].filter((text) => !all.includes(bare(text)))).toEqual([]);
  });
});
