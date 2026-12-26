import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LearnPage } from "@/components/learn/LearnPage";
import { guideMarkdown } from "@/lib/seo/markdown";
import { bare, lines, tables, words } from "./reading";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ ready: false, status: "loading", user: null }) }));

/** The page as the server sends it. What is folded is in it as well, so nothing has to be drawn and opened piece by piece. */
const served = document.createElement("div");
served.innerHTML = renderToString(<LearnPage />);

describe("the Markdown of the guide", () => {
  const markdown = guideMarkdown();

  it("says nothing that the page does not say", () => {
    const page = bare(served.textContent!);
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

  it("leaves nothing out that the page says, but for its drawings and its boxes of defaults", () => {
    const all = bare(markdown.split("\n").map(words).join("\n"));
    const said = [...served.querySelectorAll("h1, h2, h3, h4, .reading, dd")].filter((one) => !one.closest("figure, nav") && !one.querySelector("a, button, li, dl") && one.closest("dl")?.previousElementSibling?.textContent !== "By default");
    expect(said.length).toBeGreaterThan(30);
    expect([...new Set(said.map(({ textContent }) => textContent!))].filter((text) => !all.includes(bare(text)))).toEqual([]);
  });
});
