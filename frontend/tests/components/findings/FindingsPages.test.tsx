import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PostRoute, { generateMetadata, generateStaticParams } from "@/app/findings/[slug]/page";
import ListRoute, { metadata } from "@/app/findings/page";
import type { Post } from "@/lib/findings/types";

const content = vi.hoisted(() => ({ POSTS: [] as Post[] }));
vi.mock("@/content/findings", () => content);
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ ready: true, status: "anonymous" }) }));

const { post: sample } = await import("../../setup/samplePost");
const other = (slug: string, title: string): Post => ({ ...sample, slug, title });
const at = (slug: string) => ({ params: Promise.resolve({ slug }) });

beforeEach(() => { content.POSTS.splice(0, Infinity, other("one", "First?"), other("two", "Second?"), other("three", "Third?"), other("four", "Fourth?")); });

describe("the list of findings", () => {
  it("is every question with the verdict on it and the number that carries it, in the order of the posts", () => {
    content.POSTS[0] = { ...content.POSTS[0], answer: "About {best_size:chars}. With those, it was there for {found_best:share} of my questions." };
    render(<ListRoute />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Findings");
    expect(screen.getAllByRole("heading", { level: 2 }).map((title) => title.textContent)).toEqual(["First?", "Second?", "Third?", "Fourth?"]);
    expect(screen.getByRole("link", { name: "Second?" })).toHaveAttribute("href", "/findings/two");
    const verdict = screen.getAllByRole("listitem")[0].querySelector("p")!;
    expect(verdict).toHaveTextContent(/^About 500 characters\.$/);
    expect(verdict.querySelectorAll("mark")).toHaveLength(1);
    expect(metadata.title).toBe("RAG experiments with their numbers");
  });

  it("names the author once, and the day of the newest", () => {
    content.POSTS[2] = { ...content.POSTS[2], date: "2027-01-02" };
    render(<ListRoute />);
    expect(screen.getByText(/^By/)).toHaveTextContent("By Surendra. The newest is from 2 January 2027.");
  });

  it("has a small chart beside each question, and says in words what is in it", () => {
    const [first] = content.POSTS;
    const bars: Post = { ...first, slug: "bars", sections: [{ id: "result", title: "", blocks: [{ type: "bars", of: "time", caption: "" }] }] };
    content.POSTS.splice(0, Infinity, { ...first, chart: { of: "five" } }, bars, { ...first, slug: "none", sections: [] });
    render(<ListRoute />);
    const [five, time, none] = screen.getAllByRole("listitem");
    // The mark is on the line of the site’s own search, at the value it starts with.
    expect(within(five).getByRole("img", { name: /^Merged \(RRF\), by passages fetched: 55% at 1, 93\.4% at 20\./ })).toHaveTextContent("89.3%Passages fetched: 10");
    expect(within(time).getByRole("img", { name: /^Time per question: Word search 3\.1 ms, Meaning search 8\.4 ms/ })).toBeInTheDocument();
    expect(within(none).queryByRole("figure")).toBeNull();
  });

  it("says so while there is nothing, and leads to what there is to read", () => {
    content.POSTS.length = 0;
    render(<ListRoute />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Nothing has been written up yet");
    expect(screen.getByRole("link", { name: "How it works" })).toHaveAttribute("href", "/learn");
  });
});

describe("the page of a finding", () => {
  it("is made for every post when the site is built", () => {
    expect(generateStaticParams()).toEqual([{ slug: "one" }, { slug: "two" }, { slug: "three" }, { slug: "four" }]);
  });

  it("shows the post, and the others at its end, from the next one on", async () => {
    render(await PostRoute(at("two")));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Second?");
    const others = within(screen.getByRole("region", { name: "Other questions" })).getAllByRole("link");
    expect(others.map((link) => link.textContent)).toEqual(["Third?", "Fourth?", "First?"]);
  });

  it("asks no other question again that it has under “Read next”", async () => {
    content.POSTS[1] = { ...content.POSTS[1], next: [{ href: "/learn#step-cut", label: "How a file is cut" }, { href: "/findings/three", label: "The third question" }] };
    render(await PostRoute(at("two")));
    expect(within(screen.getByRole("region", { name: "Other questions" })).getAllByRole("link").map((link) => link.textContent)).toEqual(["Fourth?", "First?"]);
  });

  it("is named by its question and described by its short answer, with the numbers in their places", async () => {
    expect(await generateMetadata(at("one"))).toMatchObject({
      title: "First?", description: expect.stringContaining("among the first 5 for 86.4% of my questions."), openGraph: { type: "article", title: "First?", publishedTime: "2026-12-24" },
    });
  });

  it("has in its head the words of its own that a post has for it, with the numbers in their places", async () => {
    content.POSTS[0] = { ...content.POSTS[0], head: { title: "First, for search", description: "It was {found_best:share}." } };
    expect(await generateMetadata(at("one"))).toMatchObject({ title: "First, for search", description: "It was 86.4%.", openGraph: { title: "First, for search" } });
    render(await PostRoute(at("one")));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("First?");
  });

  it("is a plain “not found” for an address that no post has", async () => {
    await expect(PostRoute(at("nope"))).rejects.toThrow(/404/);
    await expect(generateMetadata(at("nope"))).rejects.toThrow(/404/);
  });
});
