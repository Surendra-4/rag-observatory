import * as React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SECTIONS, experimentAnchor, indexAnchor, settingAnchor, stepAnchor } from "@/components/learn/anchors";
import { guideKey } from "@/components/learn/progress";
import { LearnPage } from "@/components/learn/LearnPage";
import { setToken } from "@/lib/auth/token";
import { EVERY_RECIPE, FAMILIES } from "@/lib/lab/recipes";
import { GLOSSARY, type GlossaryId } from "@/lib/learn/glossary";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { FAMILY_WORDS, INDEXES, SETTINGS, SMALL_LIBRARY_NOTE } from "@/lib/learn/indexes";
import { ANSWER_STEPS, FILE_STEPS, STEPS, TWO_HALVES } from "@/lib/learn/steps";
import { READERS, at, clearTheStage, isOpen, openAt, press, scrolledTo, setTheStage, toggleOf } from "./stage";

const auth = vi.hoisted(() => ({ reader: null as unknown }));
vi.mock("next/link", () => import("./RouterLink"));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth.reader }));
vi.setConfig({ testTimeout: 60_000 }); // every test here makes the whole of a long page, which takes a busy machine a while

/** The page as the server sends it, and as whoever runs no scripts gets it: nobody knows yet who reads. */
function served(): HTMLElement {
  auth.reader = READERS.someone;
  const page = document.createElement("div");
  page.innerHTML = renderToString(<LearnPage />);
  return page;
}

const spaced = (text: string) => text.replace(/\s+/g, " ").trim();

/** Everything the guide has to say, by the address where it says it. */
const TEXTS: readonly (readonly [string, readonly string[]])[] = [
  ...SECTIONS.map(({ id, title }) => [id, [title]] as const),
  ["file", [TWO_HALVES.file]], ["question", [TWO_HALVES.question]],
  ...[...FILE_STEPS, ...ANSWER_STEPS].map((id) => {
    const { name, what, how, setting, look, leftOut, words } = STEPS[id];
    return [stepAnchor(id), [name, what, how, setting, look.slice(1), leftOut ?? "", ...words.map((word) => GLOSSARY[word].name)]] as const;
  }),
  ["indexes", [SMALL_LIBRARY_NOTE.title, ...SMALL_LIBRARY_NOTE.paragraphs, ...FAMILIES.flatMap(({ id }) => [FAMILY_WORDS[id].heading, FAMILY_WORDS[id].line])]],
  ...EVERY_RECIPE.map(({ kind }) => {
    const { name, idea, search, trade, choose } = INDEXES[kind];
    return [indexAnchor(kind), [name, idea, ...search, ...Object.values(trade), choose]] as const;
  }),
  ["indexes", Object.values(SETTINGS).flatMap(({ label, what, raising }) => [label, what, ...Object.values(raising).map(({ text }) => text)])],
  ...LAB_GUIDE.map(({ id, title, learn, steps, notice }) => [experimentAnchor(id), [title, learn, ...steps, notice]] as const),
  ...(Object.keys(GLOSSARY) as GlossaryId[]).map((id) => [id, [GLOSSARY[id].name, GLOSSARY[id].definition]] as const),
];

/** What of it a page does not say, or not at its address. */
function missingIn(page: ParentNode): string[] {
  return TEXTS.flatMap(([id, texts]) => {
    const said = spaced(page.querySelector(`[id="${id}"]`)?.textContent ?? "");
    return texts.filter((text) => !said.includes(spaced(text))).map((text) => `${id}: ${text}`);
  });
}

beforeEach(() => { setTheStage(); });
afterEach(clearTheStage);

describe("the page that the server sends", () => {
  it("has every lesson, kind of index, setting, experiment and term, each at its address", () => {
    const page = served();
    expect(missingIn(page)).toEqual([]);
    expect(Object.keys(SETTINGS).filter((key) => !page.querySelector(`#${CSS.escape(settingAnchor(key))}`))).toEqual([]);
    expect(page.querySelectorAll("#glossary dl > div")).toHaveLength(Object.keys(GLOSSARY).length);
    expect(page.textContent).not.toContain("Loading");
  });

  it("says of each figure in words what it shows", () => {
    const captions = [...served().querySelectorAll("figure.figure > figcaption")].map((caption) => spaced(caption.textContent!));
    expect(captions).toHaveLength(EVERY_RECIPE.length + 2);
    for (const caption of captions) expect(caption).toMatch(/^Figure \d+\. .{20,}/);
  });

  it("is the same text once it is known that a visitor reads", async () => {
    auth.reader = READERS.visitor;
    setToken(null);
    await openAt();
    expect(missingIn(document)).toEqual([]);
  });

  it("is the same text once it is known that a member reads, with their own server's numbers in it", async () => {
    auth.reader = READERS.member;
    await openAt();
    expect(screen.queryAllByText("On this server").length).toBeGreaterThan(8);
    expect(missingIn(document)).toEqual([]);
  });
});

describe("when the scripts run", () => {
  let root: Root | undefined;
  let place: HTMLElement;
  let places: string[];

  beforeEach(() => {
    places = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { places.push(this.id); });
    window.scrollTo(0, 0);
  });
  afterEach(() => {
    act(() => root?.unmount());
    place.remove();
  });

  /** The scripts reach the page that the server sent. Returns what they found to be another page than theirs. */
  async function comeToLife(address: string, reader: unknown = READERS.someone): Promise<unknown[]> {
    window.history.replaceState(null, "", address);
    place = document.body.appendChild(served());
    auth.reader = reader;
    const wrong: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((...said) => { wrong.push(said); });
    await act(async () => { root = hydrateRoot(place, <LearnPage />, { onRecoverableError: (error) => { wrong.push(error); } }); });
    return wrong;
  }

  it("they find their own page in it, whoever reads", async () => {
    expect(await comeToLife("/learn")).toEqual([]);
    expect(place.querySelector(".served")).toBeNull();
  });

  it("a term in the address is opened and gone to, and has the focus", async () => {
    expect(await comeToLife("/learn#bm25")).toEqual([]);
    expect(places).toEqual(["bm25"]);
    expect(at("bm25").closest("[hidden]")).toBeNull();
    expect(at("bm25")).toHaveFocus();
  });

  it("someone whom the browser has brought there already, and who may have read on, is not moved", async () => {
    window.scrollTo(0, 9000);
    await comeToLife("/learn#bm25");
    expect(places).toEqual([]);
    expect(at("bm25").closest("[hidden]")).toBeNull();
    expect(at("bm25")).toHaveFocus();
  });
});

describe("once it is known that a member reads, and the page is made anew in their frame", () => {
  const VisitorFrame = ({ children }: { children: React.ReactNode }) => <main>{children}</main>;
  const MemberFrame = ({ children }: { children: React.ReactNode }) => <main>{children}</main>;

  /** The page at an address, before it is known. Gives what makes it known. */
  async function begin(address: string) {
    const places: string[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { places.push(this.id); });
    window.scrollTo(0, 0);
    window.history.replaceState(null, "", address);
    auth.reader = READERS.someone;
    const page = render(<VisitorFrame><LearnPage /></VisitorFrame>);
    await act(async () => {});
    const known = async () => {
      auth.reader = READERS.member;
      await act(async () => { page.rerender(<MemberFrame><LearnPage /></MemberFrame>); });
      await waitFor(() => expect(at("step-cut")).toHaveTextContent("On this server"));
    };
    return { places, known };
  }

  it("the reader keeps their place, the focus, and what they have opened and closed", async () => {
    const { places, known } = await begin("/learn#rrf");
    expect(places).toEqual(["rrf"]);
    press(toggleOf(at("step-merge")));
    press(toggleOf(at("index-lsh")));
    act(() => at("find-term").focus());
    fireEvent.change(at("find-term"), { target: { value: "recall" } });
    scrolledTo(4000);
    await known();
    expect(places).toEqual(["rrf"]);
    expect([isOpen(at("step-merge")), isOpen(at("index-lsh")), isOpen(at("index-pq")), isOpen(at("step-cut"))]).toEqual([false, true, false, true]);
    expect(at("find-term")).toHaveValue("recall");
    fireEvent.change(at("find-term"), { target: { value: "" } });
    expect(at("rrf").closest("[hidden]")).toBeNull();
    expect(at("rrf")).toHaveAttribute("data-here");
    expect(at("find-term")).toHaveFocus();
  });

  it("whoever has not moved stays at the place in the address", async () => {
    const { places, known } = await begin("/learn#rrf");
    await known();
    expect(new Set(places)).toEqual(new Set(["rrf"]));
    expect(at("rrf")).toHaveFocus();
  });

  it("the experiments begin with the next one of their own", async () => {
    window.localStorage.setItem(guideKey("asha"), JSON.stringify({ done: [LAB_GUIDE[0].id] }));
    const { known } = await begin("/learn");
    await known();
    expect(LAB_GUIDE.map(({ id }) => id).filter((id) => isOpen(at(experimentAnchor(id))))).toEqual([LAB_GUIDE[1].id]);
  });
});
