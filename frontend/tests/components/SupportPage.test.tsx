import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import About from "@/app/about/page";
import { GET as markdownOfHome } from "@/app/index.md/route";
import HomePage from "@/app/page";
import sitemap from "@/app/sitemap";
import Picture from "@/app/support/opengraph-image";
import Support, { generateMetadata } from "@/app/support/page";
import { AppFrame } from "@/components/layout/AppFrame";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { payAddress } from "@/components/support/UpiCode";
import { qrCode } from "@/lib/qr";
import { llms } from "@/lib/seo/markdown";
import { MAKER, absolute } from "@/lib/site";
import { waysToGive } from "@/lib/support";
import { codeIn } from "../setup/appCode";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ ready: true, status: "anonymous" }) }));
vi.mock("next/navigation", async (original) => ({ ...(await original<typeof import("next/navigation")>()), usePathname: () => "/", useRouter: () => ({ replace: () => {}, push: () => {} }) }));

const SPONSORS = "https://github.com/sponsors/Surendra-4";
/** Nobody's: no bank has this handle. */
const UPI = { id: "someone@example", name: "Some One" };

/** Sets the ways to give, and leaves the others blank. */
function set({ github = "", id = "", name = "" }: { github?: string; id?: string; name?: string }) {
  vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", github);
  vi.stubEnv("NEXT_PUBLIC_UPI_ID", id);
  vi.stubEnv("NEXT_PUBLIC_UPI_NAME", name);
}

beforeEach(() => set({}));
afterEach(() => vi.unstubAllEnvs());

const MISSING = expect.objectContaining({ digest: expect.stringMatching(/;404$/) });
const inSitemap = () => sitemap().map(({ url }) => url).includes(absolute("/support"));
/** The links to the page, from everything that has one once it is there. */
function leadingToIt() {
  const served = document.createElement("div");
  served.innerHTML = renderToStaticMarkup(<><About /><AppFrame><HomePage /></AppFrame></>);
  return Array.from(served.querySelectorAll('a[href="/support"]'), (link) => link.textContent);
}

describe("with no way to give set", () => {
  it.each([["none at all", {}], ["only blanks", { github: " ", id: "  ", name: " " }]])("there is no page and nothing that leads to one: %s", async (_, ways) => {
    set(ways);
    expect(waysToGive()).toBeNull();
    expect(() => Support()).toThrow(MISSING);
    expect(() => generateMetadata()).toThrow(MISSING);
    expect(() => Picture()).toThrow(MISSING);
    expect(leadingToIt()).toEqual([]);
    expect(inSitemap()).toBe(false);
    expect(llms()).not.toContain("/support");
    await expect(markdownOfHome().text()).resolves.not.toContain("/support");
    const { container } = render(<><About /><SiteFooter /></>);
    expect(container).not.toHaveTextContent(/support|give/i);
  });
});

const WAYS = [
  ["GitHub Sponsors", { github: ` ${SPONSORS} ` }],
  ["UPI", UPI],
  ["both", { github: SPONSORS, ...UPI }],
] as const;

describe.each(WAYS)("with %s set", (_, ways) => {
  beforeEach(() => set(ways));

  it("there is a page, with a link on About, at the top, at the end and in the foot of the home page, in the sitemap, in llms.txt and in the Markdown of the home page", async () => {
    render(<Support />);
    expect(screen.getAllByRole("heading", { level: 1 }).map((title) => title.textContent)).toEqual(["Support"]);
    expect(leadingToIt()).toEqual(["Support", "Support", "How to give", "Support"]);
    expect(inSitemap()).toBe(true);
    expect(llms()).toContain(`- [Support](${absolute("/support")}): `);
    await expect(markdownOfHome().text()).resolves.toBe(llms());
  });

  it("shows that way and no other", () => {
    render(<Support />);
    const link = screen.queryByRole("link", { name: "Open GitHub Sponsors" });
    if ("github" in ways) expect(link).toHaveAttribute("href", SPONSORS);
    else { expect(link).toBeNull(); expect(document.body).not.toHaveTextContent(/GitHub/); }
    if ("id" in ways) {
      expect(screen.getByText(UPI.id)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
      expect(screen.getByRole("img", { name: /QR code/ })).toBeInTheDocument();
      expect(document.body).toHaveTextContent(`Your app shows the name ${UPI.name} before you pay.`);
    } else { expect(screen.queryByRole("img")).toBeNull(); expect(document.body).not.toHaveTextContent(/UPI|QR/); }
  });

  it("is no more than words, a link and a drawing: it asks for nothing and loads nothing", () => {
    const { container } = render(<Support />);
    expect(container.querySelector("form, input, select, textarea, iframe, img, image, use, object, embed, video, audio, link, style, script:not([type='application/ld+json'])")).toBeNull();
    expect(container.querySelector("[src], [srcset], [data], [action], [ping], [style*='url']")).toBeNull();
    const outside = screen.getAllByRole("link").map((link) => link.getAttribute("href")!).filter((href) => !href.startsWith("/"));
    expect(outside).toEqual("github" in ways ? [SPONSORS] : []);
  });

  it("says who gets the money, that nothing changes, and that the site takes none and is not told", () => {
    render(<Support />);
    expect(document.body).toHaveTextContent(`What you give goes to me, ${MAKER.name}.`);
    expect(document.body).toHaveTextContent("Giving changes nothing about what you can do on the site.");
    expect(document.body).toHaveTextContent("The site takes no payment itself, and is not told of a gift.");
  });

  it("promises nothing: no word of tax or charity, of what a gift buys, of a goal or of who gave", () => {
    const { container } = render(<Support />);
    const said = `${container.textContent} ${generateMetadata().description}`;
    expect(said).not.toMatch(/\btax|deduct|charit|non-?profit|foundation|donat|sponsored by|supporters|\bgoal|reward|perk|thank|\bpays? for\b|\bbuys?\b/i);
    expect(said).not.toMatch(/[$€£₹%]|\brupees?\b|\bdollars?\b/i);
  });
});

it("begins with the words that the home page has too", () => {
  set({ github: SPONSORS });
  const [costs, ...rest] = generateMetadata().description!.split(/(?<=\.) /);
  expect(costs).toBe("The RAG Observatory is free to use, and running it costs money.");
  expect(rest).toEqual(["If you want to give something, this page says how."]);
  expect(renderToStaticMarkup(<HomePage />)).toContain(`${costs} If you want to give something, the Support page says how.`);
});

it("says of itself in its head what stands on it", () => {
  set(UPI);
  render(<Support />);
  expect(screen.getByText(generateMetadata().description!)).toBeInTheDocument();
});

it("draws the code of the very ID that it shows, on white with a margin of four squares", () => {
  expect(payAddress(UPI)).toBe("upi://pay?pa=someone@example&pn=Some%20One&cu=INR");
  expect(payAddress({ id: UPI.id, name: "A & B=C" })).toBe("upi://pay?pa=someone@example&pn=A%20%26%20B%3DC&cu=INR");
  set(UPI);
  render(<Support />);
  const code = screen.getByRole("img", { name: /QR code/ });
  const rows = qrCode(payAddress(UPI));
  expect(code.getAttribute("viewBox")).toBe(`0 0 ${rows.length + 8} ${rows.length + 8}`);
  const [paper, ink] = code.querySelectorAll("path");
  expect([paper.getAttribute("fill"), ink.getAttribute("fill")]).toEqual(["#fff", "#000"]);
  const drawn = rows.map((row) => Array.from(row, () => "0"));
  for (const [, x, y, wide] of ink.getAttribute("d")!.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) for (let i = 0; i < +wide; i++) drawn[+y - 4][+x - 4 + i] = "1";
  expect(drawn.map((row) => row.join(""))).toEqual(rows);
});

describe("a setting that cannot be right", () => {
  it.each([
    [{ github: "https://example.com/sponsors/someone" }, /NEXT_PUBLIC_GITHUB_SPONSORS_URL/],
    [{ github: "http://github.com/sponsors/someone" }, /NEXT_PUBLIC_GITHUB_SPONSORS_URL/],
    [{ github: "https://github.com/someone" }, /NEXT_PUBLIC_GITHUB_SPONSORS_URL/],
    [{ github: "javascript:alert(1)//https://github.com/sponsors/someone" }, /NEXT_PUBLIC_GITHUB_SPONSORS_URL/],
    [{ id: "someone", name: UPI.name }, /NEXT_PUBLIC_UPI_ID/],
    [{ id: "someone@example&am=5", name: UPI.name }, /NEXT_PUBLIC_UPI_ID/],
    [{ id: UPI.id }, /belong together/],
    [{ name: UPI.name }, /belong together/],
    [{ github: SPONSORS, id: UPI.id }, /belong together/],
  ])("stops the build, and is not repeated in what the build says: %o", (ways, why) => {
    set(ways);
    expect(() => Support()).toThrow(why);
    expect(() => Support()).not.toThrow(/someone|Some One|example/);
  });
});

it("keeps every way to give in the settings: none is written in the code", () => {
  expect(codeIn("src")).not.toMatch(/github\.com\/sponsors\/(?!NAME\b)[\w-]/);
  for (const folder of ["src/components/support", "src/app/support"]) expect(codeIn(folder), folder).not.toMatch(/Surendra|initlayers|https?:/);
});

it("stands in the foot between About and Privacy", () => {
  set({ github: SPONSORS });
  render(<SiteFooter />);
  const names = within(screen.getByRole("navigation", { name: "Footer" })).getAllByRole("link").map((link) => link.textContent);
  expect(names.slice(-5)).toEqual(["About", "Support", "Privacy", "Terms", "Run it on your own computer"]);
});
