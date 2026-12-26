import * as React from "react";
import { act, render, screen } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SECTIONS, experimentAnchor, indexAnchor, settingAnchor, stepAnchor } from "@/components/learn/anchors";
import { guideKey } from "@/components/learn/progress";
import { LearnPage } from "@/components/learn/LearnPage";
import { setToken } from "@/lib/auth/token";
import { EVERY_RECIPE, FAMILIES } from "@/lib/lab/recipes";
import { pageWith } from "@/lib/learn/addresses";
import { GLOSSARY, type GlossaryId } from "@/lib/learn/glossary";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { FAMILY_WORDS, INDEXES, SETTINGS } from "@/lib/learn/indexes";
import { ANSWER_STEPS, FILE_STEPS, STEPS, TWO_HALVES } from "@/lib/learn/steps";
import { READERS, at, clearTheStage, openAt, scrolledTo, setTheStage } from "./stage";

const auth = vi.hoisted(() => ({ reader: null as unknown }));
vi.mock("next/link", () => import("./RouterLink"));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth.reader }));
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 }); // every test here makes the whole of a long page. However slow the machine is, only a hang takes this long

/** The page as the server sends it, and as whoever runs no scripts gets it: nobody knows yet who reads. */
function served(): HTMLElement {
  auth.reader = READERS.someone;
  const page = document.createElement("div");
  page.innerHTML = renderToString(<LearnPage />);
  return page;
}

const spaced = (text: string) => text.replace(/\s+/g, " ").trim();

/** Everything the page has to say, by the address where it says it. What each thing means is told in a chapter or in the glossary (Chapter, Kinds and Glossary.test.tsx). */
const TEXTS: readonly (readonly [string, readonly string[]])[] = [
  ...SECTIONS.map(({ id, title }) => [id, [title]] as const),
  ["file", [TWO_HALVES.file]], ["question", [TWO_HALVES.question]],
  ...[...FILE_STEPS, ...ANSWER_STEPS].map((id) => [stepAnchor(id), [STEPS[id].name, STEPS[id].what]] as const),
  ["kinds", FAMILIES.map(({ id }) => FAMILY_WORDS[id].heading)],
  ...EVERY_RECIPE.map(({ kind }) => [indexAnchor(kind), [INDEXES[kind].name, INDEXES[kind].term]] as const),
  ...Object.entries(SETTINGS).map(([key, { label }]) => [settingAnchor(key), [label]] as const),
  ...LAB_GUIDE.map(({ id, title, learn }) => [experimentAnchor(id), [title, learn]] as const),
  ...(Object.keys(GLOSSARY) as GlossaryId[]).map((id) => [id, [GLOSSARY[id].name]] as const),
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
  it("has every step, kind of index, setting, experiment and term, each at its address, with nothing hidden", () => {
    const page = served();
    expect(missingIn(page)).toEqual([]);
    expect(page.querySelectorAll("#terms li[id]")).toHaveLength(Object.keys(GLOSSARY).length);
    expect(page.querySelectorAll("[hidden]")).toHaveLength(0);
    expect(page.textContent).not.toContain("Loading");
  });

  it("leads on from everything that is told elsewhere to where that is", () => {
    const page = served();
    const elsewhere = TEXTS.filter(([place]) => pageWith(place));
    expect(elsewhere.length).toBeGreaterThan(150);
    for (const [id] of elsewhere) expect(page.querySelector(`[id="${id}"] a`)?.getAttribute("href"), id).toMatch(/^\/learn\/[a-z-]+#/);
  });

  it.each(["visitor", "member"] as const)("is the same text once it is known that a %s reads, and no server is asked for it", async (who) => {
    const sent = setTheStage();
    auth.reader = READERS[who];
    if (who === "visitor") setToken(null);
    await openAt();
    expect(missingIn(document)).toEqual([]);
    expect(sent).toEqual([]);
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
  });

  it("a part in the address is gone to, and has the focus", async () => {
    expect(await comeToLife("/learn#question")).toEqual([]);
    expect(places).toEqual(["question"]);
    expect(at("question")).toHaveFocus();
  });

  it("someone whom the browser has brought there already, and who may have read on, is not moved", async () => {
    window.scrollTo(0, 9000);
    await comeToLife("/learn#question");
    expect(places).toEqual([]);
    expect(at("question")).toHaveFocus();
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
      expect(screen.getByText(/done, kept in this browser/)).toBeInTheDocument();
    };
    return { places, known };
  }

  it("the reader keeps their place and the focus", async () => {
    const { places, known } = await begin("/learn#question");
    expect(places).toEqual(["question"]);
    act(() => at("experiments").focus());
    scrolledTo(4000);
    await known();
    expect(places).toEqual(["question"]);
    expect(at("experiments")).toHaveFocus();
  });

  it("whoever has not moved stays at the place in the address", async () => {
    const { places, known } = await begin("/learn#question");
    await known();
    expect(new Set(places)).toEqual(new Set(["question"]));
    expect(at("question")).toHaveFocus();
  });

  it("the experiments count what they have done themselves", async () => {
    window.localStorage.setItem(guideKey("asha"), JSON.stringify({ done: LAB_GUIDE.slice(0, 2).map(({ id }) => id) }));
    const { known } = await begin("/learn");
    await known();
    expect(at("experiments")).toHaveTextContent(`2 of ${LAB_GUIDE.length} done`);
  });
});
