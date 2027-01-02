import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import About, { metadata } from "@/app/about/page";
import { Byline } from "@/components/findings/Dateline";
import { PostPage } from "@/components/findings/PostPage";
import { REPO } from "@/components/layout/SiteFooter";
import { POSTS } from "@/content/findings";
import { MAKER, handleOf } from "@/lib/site";
import { codeIn } from "../setup/appCode";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ ready: true, status: "anonymous" }) }));

const leadsTo = (name: string) => screen.getByRole("link", { name }).getAttribute("href");

describe("the page about the site and who makes it", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("says who that is, with the two accounts, all from the one place that holds them", () => {
    render(<About />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("About");
    expect(document.body).toHaveTextContent(`I am ${MAKER.name}, and I make the RAG Observatory`);
    expect(leadsTo(handleOf(MAKER.github))).toBe(MAKER.github);
    expect(leadsTo(`@${handleOf(MAKER.x)}`)).toBe(MAKER.x);
    for (const folder of ["src/components/about", "src/app/about", "src/lib/seo"]) expect(codeIn(folder), folder).not.toMatch(/Surendra|initlayers/);
  });

  it("leads nowhere outside the site but to those accounts and the repository", () => {
    vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", "");
    render(<About />);
    const outside = screen.getAllByRole("link").map((link) => link.getAttribute("href")!).filter((href) => !href.startsWith("/"));
    expect(outside).toEqual([`${REPO}/tree/main/scripts/findings`, REPO, `${REPO}/blob/main/LICENSE`, MAKER.github, MAKER.x, `${REPO}/issues`]);
    expect(document.querySelector("img, iframe, form, input")).toBeNull();
  });

  it("calls the code public, as its license does, and leads to the license itself", () => {
    render(<About />);
    expect(screen.getByRole("heading", { name: "The code is public" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "MITNC-1.1 license" })).toHaveAttribute("href", `${REPO}/blob/main/LICENSE`);
    // The license calls itself source-available and not open source, so the page does not say "open" of the code.
    expect(document.body.textContent).not.toMatch(/code is open|open[- ]source/i);
  });

  it("gives the contact address of the Privacy page where one is set, and says nothing of one where none is", () => {
    vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", " hello@example.org ");
    const { unmount } = render(<About />);
    expect(leadsTo("hello@example.org")).toBe("mailto:hello@example.org");
    unmount();
    vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", " ");
    render(<About />);
    expect(document.body).not.toHaveTextContent(/contact address/);
  });

  it("is described by its own first sentence", () => {
    render(<About />);
    const [first] = metadata.description!.match(/^.*?\(RAG\)\./)!;
    expect(screen.getByText(first)).toBeInTheDocument();
  });
});

it.each(POSTS.map((post) => [post.slug, post] as const))("%s says who wrote it, with the way to the page about them", (_, post) => {
  const { container } = render(<PostPage post={post} />);
  // Not a new word in the short answer, which is a link to what it means.
  const link = container.querySelector("header a:not([data-word])")!;
  expect(link).toHaveTextContent(MAKER.name);
  expect(link).toHaveAttribute("href", MAKER.page);
  expect(link.parentElement).toHaveTextContent(new RegExp(`^${render(<Byline />).container.textContent}, \\d+ \\w+ \\d{4}\\. About `));
});
