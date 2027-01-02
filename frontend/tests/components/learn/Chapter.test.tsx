import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { experimentAnchor, stepAnchor } from "@/components/learn/anchors";
import { ChapterList } from "@/components/learn/course/ChapterList";
import { ChapterPage } from "@/components/learn/course/ChapterPage";
import { experimentsOf } from "@/components/learn/course/experimentOf";
import { guideKey } from "@/components/learn/progress";
import { COURSE, courseFor } from "@/content/course";
import { GLOSSARY_PATH, chapterName, chapterPath } from "@/lib/learn/addresses";
import { SUM, type Chapter } from "@/lib/learn/course";
import { DEFAULTS } from "@/lib/learn/defaults";
import { MEASURED_HERE, toFinding } from "@/lib/learn/findings";
import { GLOSSARY } from "@/lib/learn/glossary";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { isOfRooms } from "@/lib/learn/rooms";
import { STEPS } from "@/lib/learn/steps";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import { READERS, at, clearTheStage, setTheStage } from "./stage";
import { expectAccessible } from "../../setup/accessible";

const auth = vi.hoisted(() => ({ reader: null as unknown }));
vi.mock("next/link", () => import("./RouterLink"));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth.reader }));

beforeEach(() => {
  auth.reader = READERS.visitor;
  setTheStage();
});
afterEach(() => {
  act(() => noteWhatTheServerSays({ pipelines: false }));
  clearTheStage();
});

const spaced = (text: string) => text.replace(/\s+/g, " ").trim();
const stepsOf = ({ sections }: Chapter) => sections.flatMap(({ blocks }) => blocks.flatMap((block) => (block.type === "step" ? [block.id] : [])));
const open = async (chapter: Chapter) => { await act(async () => { render(<ChapterPage chapter={chapter} />); }); };

describe.each(COURSE.map((chapter) => [chapter.slug, chapter] as const))("the chapter %s", (slug, chapter) => {
  /** As the server sends it, to whoever runs no scripts too. */
  const served = () => {
    auth.reader = READERS.someone;
    const page = document.createElement("div");
    page.innerHTML = renderToString(<ChapterPage chapter={chapter} />);
    return page;
  };

  it("is served with one title, its number in the course, and headings that skip no level", () => {
    const page = served();
    const headings = [...page.querySelectorAll("h1, h2, h3, h4")];
    expect(headings.filter(({ tagName }) => tagName === "H1").map(({ textContent }) => textContent)).toEqual([expect.stringContaining(chapterName(slug))]);
    const levels = headings.map(({ tagName }) => Number(tagName[1]));
    expect(levels.filter((level, i) => (i ? level > levels[i - 1] + 1 : level !== 1))).toEqual([]);
    expect(page.querySelector("h1 .sr-only")).toHaveTextContent(String(COURSE.indexOf(chapter) + 1));
  });

  it("is served whole: every section, nothing hidden, nothing left to load, every address once", () => {
    const page = served();
    for (const { id, title } of chapter.sections) expect(page.querySelector(`section#${id} h2`)).toHaveTextContent(title);
    expect(page.querySelectorAll("[hidden]")).toHaveLength(0);
    expect(page.textContent).not.toMatch(/Loading|\bundefined\b|\bNaN\b|\[object|\{[^{}\n]*\}|learn:/);
    const ids = [...page.querySelectorAll("[id]")].map(({ id }) => id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    // Everything the contents name is on the page.
    expect([...page.querySelectorAll<HTMLAnchorElement>("nav[aria-label=Contents] a")].filter((link) => !ids.includes(link.getAttribute("href")!.slice(1)))).toEqual([]);
  });

  it("says of its steps all that the page before it said, with the numbers of a new server", () => {
    const page = served();
    for (const id of stepsOf(chapter)) {
      const { name, what, how, setting, look, leftOut, words } = STEPS[id];
      const place = page.querySelector(`#${stepAnchor(id)}`)!;
      const said = spaced(place.textContent!);
      for (const text of [name, what, how, setting, look.slice(1), leftOut ?? "", ...words.map((word) => GLOSSARY[word].name)]) expect(said, id).toContain(spaced(text));
    }
    for (const { href } of stepsOf(chapter).flatMap((id) => MEASURED_HERE[id] ?? [])) expect(page.querySelector(`a[href="${href}"]`), href).not.toBeNull();
  });

  it("ends with what it leaves out, where to try it and what measured it, and leads to its neighbors", () => {
    const page = served();
    const titles = [...page.querySelectorAll("h2")].slice(-3).map(({ textContent }) => textContent);
    expect(titles).toEqual(["What this chapter leaves out", "Try it yourself", "Measured here"]);
    expect(page.querySelectorAll("#measured li")).toHaveLength(chapter.measured.by.length); // none has no empty list either
    for (const finding of chapter.measured.by) expect(page.querySelector("#measured")).toHaveTextContent(toFinding(finding).label);
    const i = COURSE.indexOf(chapter);
    const ways = [...page.querySelectorAll("nav[aria-label=Chapters] a")].map((link) => link.getAttribute("href"));
    expect(ways).toEqual([COURSE[i + 1] ? chapterPath(COURSE[i + 1].slug) : "/learn", ...(COURSE[i - 1] ? [chapterPath(COURSE[i - 1].slug)] : [])]);
  });

  it("closes with the same three lines wherever it says what a thing costs", () => {
    const page = served();
    const sums = chapter.sections.flatMap(({ blocks }) => blocks.filter(({ type }) => type === "sum"));
    const shown = [...page.querySelectorAll("section > div > div > dl")].filter((list) => list.querySelector("dt")?.textContent === SUM.costs);
    expect(shown.map((list) => [...list.querySelectorAll("dt")].map(({ textContent }) => textContent))).toEqual(sums.map(() => Object.values(SUM)));
  });

  // The rule of Lighthouse: a label of its own has to hold what is seen on the button, also what is hidden from a screen reader.
  it("gives every button a name, and one that has a label of its own the words that are seen on it", async () => {
    await open(chapter);
    const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    for (const button of document.querySelectorAll("button")) {
      const without = (unseen: string) => {
        const copy = button.cloneNode(true) as HTMLElement;
        for (const one of copy.querySelectorAll(unseen)) one.remove();
        return plain(copy.textContent!);
      };
      const label = button.getAttribute("aria-label");
      expect(label === null ? without('[aria-hidden="true"]') : plain(label)).not.toBe("");
      if (label !== null) expect(plain(label)).toContain(without(".sr-only"));
    }
  });
});

it("draws the merge with the sums its explanation gives", async () => {
  await open(COURSE.find(({ slug }) => slug === "search")!);
  const example = within(at("step-merge")).getByRole("figure", { name: "How two made-up lists are merged" });
  for (const [passage, sum, score] of [["Passage A", "1/65 + 1/65", "0.031"], ["Passage B", "1/61", "0.016"]]) {
    expect(example).toHaveTextContent(`${passage}${sum} = ${score}`);
    expect(STEPS.merge.how).toContain(`(${score})`);
  }
});

describe("whose numbers a chapter gives", () => {
  const chunking = COURSE.find(({ slug }) => slug === "chunking")!;

  it("are those of a new server for a visitor, and no server is asked", async () => {
    const sent = setTheStage();
    await open(chunking);
    expect(at("step-cut")).toHaveTextContent(`By defaultPassage size${DEFAULTS.cut.chunk_size} characters`);
    expect(sent).toEqual([]);
  });

  it("are a member's own, once their server has said them", async () => {
    auth.reader = READERS.member;
    await open(chunking);
    await waitFor(() => expect(at("step-cut")).toHaveTextContent("On this serverPassage size640 characters"));
    expect(within(at("step-cut")).getByText("See your passages")).toHaveAttribute("href", "/files");
  });
});

describe("the experiment of a chapter", () => {
  const chapters = COURSE.filter((chapter) => experimentsOf(chapter).length);

  it("is told in one chapter, and every one of the lab guide is in some", () => {
    expect(chapters.flatMap(experimentsOf).map(({ id }) => id).sort()).toEqual(LAB_GUIDE.map(({ id }) => id).sort());
  });

  it("is there with its steps and what to notice, and a visitor makes an account on the way to it", async () => {
    for (const chapter of chapters) {
      await open(chapter);
      for (const { id, title, learn, steps, notice, room } of experimentsOf(chapter)) {
        const place = at(experimentAnchor(id));
        for (const text of [title, learn, ...steps, notice]) expect(place).toHaveTextContent(text);
        expect(within(place).getByRole("link", { name: `Go to ${room.name}` })).toHaveAttribute("href", `/signup?next=${encodeURIComponent(room.href)}`);
        expect(within(place).queryByRole("checkbox")).toBeNull();
      }
      cleanup();
    }
  });

  it("is ticked by a member, in the same place as on /learn", async () => {
    auth.reader = READERS.member;
    const chapter = chapters[0];
    const [{ id }] = experimentsOf(chapter);
    await open(chapter);
    fireEvent.click(within(at(experimentAnchor(id))).getByRole("checkbox", { name: "I have done this" }));
    expect(JSON.parse(window.localStorage.getItem(guideKey("asha"))!).done).toEqual([id]);
  });
});

it("speaks of the Build room only where the server has one", async () => {
  for (const chapter of COURSE.filter(({ build }) => build)) {
    await open(chapter);
    expect(document.querySelector('a[href="/build"]'), chapter.slug).toBeNull();
    act(() => noteWhatTheServerSays({ pipelines: true }));
    expect(document.querySelector('#try a[href="/build"]'), chapter.slug).not.toBeNull();
    act(() => noteWhatTheServerSays({ pipelines: false }));
    cleanup();
  }
});

it("speaks of the Evaluate room only where the server has one", async () => {
  const chapters = COURSE.filter(({ evaluate }) => evaluate);
  expect(chapters.length).toBeGreaterThan(0);
  for (const chapter of chapters) {
    await open(chapter);
    expect(document.querySelector('a[href="/evaluate"]'), chapter.slug).toBeNull();
    act(() => noteWhatTheServerSays({ pipelines: true }));
    expect(document.querySelector('#try a[href="/evaluate"]'), chapter.slug).not.toBeNull();
    act(() => noteWhatTheServerSays({ pipelines: false }));
    cleanup();
  }
});

// The browser could hide the two lines, but it can only hide what was sent. A site that knows its server says it all in its place, or nothing.
it("has the two lines on a site that does not know its server, and on no other", () => {
  act(() => noteWhatTheServerSays({ pipelines: true }));
  const ways = (rooms: boolean | null) => {
    render(<ChapterPage chapter={courseFor(rooms).find(({ slug }) => slug === "production-rag")!} />);
    const all = [...document.querySelectorAll("a")].map((link) => link.getAttribute("href")!).filter(isOfRooms);
    const lines = ["/build", "/evaluate"].filter((href) => document.querySelector(`#try a[href="${href}"]`));
    cleanup();
    return { all, lines };
  };
  expect(ways(false)).toEqual({ all: [], lines: [] });
  expect(ways(null)).toEqual({ all: ["/build", "/evaluate"], lines: ["/build", "/evaluate"] });
  const known = ways(true);
  expect(known.lines).toEqual([]);
  expect(known.all).toContain("/build?stage=cleaning");
});

it("the list of the chapters leads to each, in their order, and says what is in it", () => {
  render(<ChapterList />);
  const list = within(at("chapters"));
  // Beside the ways to the chapters there are the new words, each of which leads to what it means.
  expect(list.getAllByRole("link").filter((link) => !link.hasAttribute("data-word")).map((link) => link.getAttribute("href"))).toEqual([...COURSE.map(({ slug }) => chapterPath(slug)), GLOSSARY_PATH]);
  COURSE.forEach(({ sections }, i) => { for (const { title } of sections) expect(list.getAllByRole("listitem")[i]).toHaveTextContent(title); });
  expect(screen.queryByText(/coming soon/i)).toBeNull();
  expect(LAB_GUIDE.length).toBeGreaterThan(0);
});

it.each([COURSE[2], COURSE[5]].map((chapter) => [chapter.slug, chapter] as const))("the chapter %s breaks none of the rules of accessibility that a program can tell", async (_, chapter) => {
  await open(chapter);
  await expectAccessible();
}, 60_000);
