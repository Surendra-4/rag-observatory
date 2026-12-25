import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metadata } from "@/app/learn/page";
import { SECTIONS, experimentAnchor, indexAnchor, settingAnchor, stepAnchor } from "@/components/learn/anchors";
import { LearnPage } from "@/components/learn/LearnPage";
import { guideKey } from "@/components/learn/progress";
import { setToken } from "@/lib/auth/token";
import { EVERY_RECIPE } from "@/lib/lab/recipes";
import { DEFAULTS } from "@/lib/learn/defaults";
import { GLOSSARY } from "@/lib/learn/glossary";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { SETTINGS } from "@/lib/learn/indexes";
import { ANSWER_STEPS, FILE_STEPS, STEPS, TWO_HALVES } from "@/lib/learn/steps";
import { READERS, SETUP, aMoment, at, clearTheStage, goBy, isOpen, linkIn, openAt, press, readerAt, scrolledTo, setTheStage, toggleOf } from "./stage";

const auth = vi.hoisted(() => ({ reader: null as unknown }));
vi.mock("next/link", () => import("./RouterLink"));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth.reader }));
vi.setConfig({ testTimeout: 60_000 }); // every test here makes the whole of a long page, which takes a busy machine a while

beforeEach(() => {
  auth.reader = READERS.member;
  setTheStage();
});
afterEach(clearTheStage);

const marked = () => [...document.querySelectorAll("[data-here]")].map(({ id }) => id);

describe("the page", () => {
  it("has one title, the same in the tab, and no heading skips a level", async () => {
    await openAt();
    expect(document.querySelector("h1")).toHaveTextContent(metadata.title);
    const levels = [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")].map(({ tagName }) => Number(tagName[1]));
    expect(levels[0]).toBe(1);
    expect(levels.filter((level) => level === 1)).toHaveLength(1);
    expect(levels.filter((level, i) => i > 0 && level > levels[i - 1] + 1)).toEqual([]);
  });

  it("says under the title of each half when it happens", async () => {
    await openAt();
    for (const half of ["file", "question"] as const) expect(at(half).querySelector("h2")!.parentElement!.parentElement).toHaveTextContent(TWO_HALVES[half]);
  });

  it("asks the server for its settings once. If they do not come it says so once, and can ask again", async () => {
    let starting = true;
    const sent = setTheStage(() => (starting ? null : SETUP));
    await openAt();
    const problem = screen.getByRole("alert");
    expect(problem).toHaveTextContent("The settings of this server did not load");
    expect(problem).toHaveTextContent("The server is starting.");
    starting = false;
    await act(async () => { press(problem.querySelector("button")!); });
    expect(sent.map(({ path }) => path)).toEqual(["/api/v1/study/setup", "/api/v1/study/setup"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(at("step-cut")).toHaveTextContent("Passage size640 characters");
  });
});

describe("for someone without an account", () => {
  const visit = (address?: string) => {
    auth.reader = READERS.visitor;
    setToken(null);
    return openAt(address);
  };
  const fact = (id: string, label: string) => within(at(stepAnchor(id))).getByText(label, { selector: "dt" }).nextElementSibling!.textContent;

  it("gives the numbers of a new server and says that they are the defaults, without asking a server", async () => {
    const sent = setTheStage();
    await visit();
    expect(sent).toEqual([]);
    expect(screen.queryByText("On this server")).toBeNull();
    expect(screen.getAllByText("By default").length).toBeGreaterThan(8);
    expect(fact("cut", "Passage size")).toBe(`${DEFAULTS.cut.chunk_size} characters`);
    expect(fact("embed", "Numbers per vector")).toBe(String(DEFAULTS.embedding.dimension));
    expect(fact("answer", "Chat model")).toBe(DEFAULTS.chat_model.model);
    for (const id of ["reworded", "second_reading"]) expect(within(at(stepAnchor(id))).getByText("Left out").parentElement).toHaveTextContent("It is turned off.");
    // Whether image files are read depends on what is installed where the server runs.
    expect(within(at("step-read")).queryByText("Text in image files")).toBeNull();
  });

  it("has every text a member reads", async () => {
    await visit();
    for (const id of [...FILE_STEPS, ...ANSWER_STEPS]) expect(at(stepAnchor(id))).toHaveTextContent(`Look at ${STEPS[id].look.charAt(0).toLowerCase()}${STEPS[id].look.slice(1)}`);
    for (const { id, steps } of LAB_GUIDE.slice(0, 1)) for (const step of steps) expect(at(experimentAnchor(id))).toHaveTextContent(step);
    expect(Object.keys(GLOSSARY).filter((id) => !document.getElementById(id))).toEqual([]);
  });

  it("leads to an account where a member is led to their own files, questions and indexes, and to the example for an answer", async () => {
    await visit();
    const ways = [...document.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")!]).filter(([, href]) => !/^(\/learn)?#/.test(href));
    expect(new Set(ways.map((way) => way.join(": ")))).toEqual(new Set([
      "Sign up to see your own passages: /signup?next=%2Ffiles", "Sign up to see your own vectors: /signup?next=%2Findexes",
      "See it in an example: /#example", "Sign up to build one: /signup?next=%2Findexes", "Sign up to build an index: /signup?next=%2Findexes", "Sign up to do this: /signup?next=%2Ffiles",
    ]));
  });

  it("has the experiments to read, with nothing to tick and nothing of what someone else did in this browser", async () => {
    window.localStorage.setItem(guideKey("asha"), JSON.stringify({ done: [LAB_GUIDE[0].id] }));
    await visit();
    expect(at("experiments")).toHaveTextContent("To do with files of your own, once you have an account.");
    expect(within(at("experiments")).queryByRole("checkbox")).toBeNull();
    expect(at("experiments")).not.toHaveTextContent("Done");
    expect(at("experiments")).not.toHaveTextContent("kept in this browser");
  });

  it("is not taken for anyone before that is known, and is then brought to the place in the address", async () => {
    const places: string[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { places.push(this.id); });
    window.history.replaceState(null, "", "/learn#bm25");
    auth.reader = READERS.someone;
    const page = render(<LearnPage />);
    expect(document.querySelector("h1")).toHaveTextContent(metadata.title);
    expect(screen.getByRole("status")).toHaveTextContent("Loading the page");
    expect(document.getElementById("bm25")).toBeNull();
    auth.reader = READERS.visitor;
    await act(async () => { page.rerender(<LearnPage />); });
    expect(screen.queryByText("Loading the page")).toBeNull();
    expect(places).toEqual(["bm25"]);
    expect(at("bm25")).toHaveFocus();
  });
});

describe("the addresses", () => {
  it("are there for every part, step, index, setting, experiment and term, and none of them twice", async () => {
    await openAt();
    const wanted = [
      ...SECTIONS.map(({ id }) => id), ...[...FILE_STEPS, ...ANSWER_STEPS].map(stepAnchor), ...EVERY_RECIPE.map(({ kind }) => indexAnchor(kind)),
      ...Object.keys(SETTINGS).map(settingAnchor), ...LAB_GUIDE.map(({ id }) => experimentAnchor(id)), ...Object.keys(GLOSSARY),
    ];
    const ids = [...document.querySelectorAll("[id]")].map(({ id }) => id);
    expect(wanted.filter((id) => !ids.includes(id))).toEqual([]);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it("all lead somewhere, where the page links to itself", async () => {
    await openAt();
    const links = [...document.querySelectorAll<HTMLAnchorElement>("a[href*='#']")];
    expect(links.length).toBeGreaterThan(SECTIONS.length);
    expect(links.filter(({ hash }) => !document.getElementById(hash.slice(1))).map(({ hash }) => hash)).toEqual([]);
  });
});

describe("arriving at an address", () => {
  let settingsCome: () => void;
  beforeEach(() => { setTheStage(() => new Promise((resolve) => { settingsCome = () => resolve(SETUP); })); });

  it.each([
    ["keeps the reader there when the settings come and make the page taller", () => {}, ["rrf", "rrf"]],
    ["lets a reader go who has moved on before the settings come", () => window.scrollTo(0, 500), ["rrf"]],
  ])("%s", async (_, meanwhile, expected) => {
    const places = await openAt("/learn#rrf");
    meanwhile();
    act(() => at("find-term").focus());
    await act(async () => settingsCome());
    expect(at("step-cut")).toHaveTextContent("Passage size640 characters");
    expect(places).toEqual(expected);
    expect(at("find-term")).toHaveFocus();
  });

  it("goes to the term in it when the page comes up, puts the focus there and marks it", async () => {
    expect(await openAt("/learn#bm25")).toEqual(["bm25"]);
    expect(at("bm25")).toHaveFocus();
    expect(marked()).toEqual(["bm25"]);
  });

  it("stays at the top, with nothing marked, when there is none or nothing goes by it", async () => {
    const places = await openAt("/learn");
    goBy("typing", "#no-such-term");
    expect(places).toEqual([]);
    expect(marked()).toEqual([]);
    expect(document.body).toHaveFocus();
  });

  it("follows Read more in an explanation, also a second time", async () => {
    const places = await openAt();
    const readMore = () => {
      press(within(at("step-merge")).getByRole("button", { name: "RRF: what it means" }));
      press(linkIn(screen.getByRole("dialog"), "Read more"));
    };
    readMore();
    await waitFor(() => expect(places).toEqual(["rrf"]));
    // The explanation closed and gave the focus back to its pill. The reader is at the term all the same.
    expect(at("rrf")).toHaveFocus();
    expect(marked()).toEqual(["rrf"]);
    readMore();
    await waitFor(() => expect(places).toEqual(["rrf", "rrf"]));
  });

  it("goes to an address someone types", async () => {
    const places = await openAt("/learn#bm25");
    goBy("typing", "#cosine-similarity");
    expect(places).toEqual(["bm25", "cosine-similarity"]);
    expect(marked()).toEqual(["cosine-similarity"]);
  });

  it("puts the reader back where they were when the browser's Back leads to an address, and only marks the term", async () => {
    const places = await openAt("/learn#rrf");
    scrolledTo(9000);
    goBy("typing", "#bm25");
    scrolledTo(200);
    places.length = 0;
    goBy("Back", "#rrf");
    expect(marked()).toEqual(["rrf"]);
    await waitFor(() => expect(window.scrollY).toBe(9000));
    expect(places).toEqual([]);
    expect(at("rrf")).not.toHaveFocus();
  });

  it("leaves it to the browser where the reader was when this page was not up at the time", async () => {
    const places = await openAt();
    scrolledTo(300);
    goBy("Back", "#cosine-similarity");
    await aMoment();
    expect([window.scrollY, places]).toEqual([300, []]);
  });

  it("finds the page as they left it when Back leads there from another room, and goes to the place again when a link does", async () => {
    await openAt("/learn#setting-efSearch");
    await act(async () => settingsCome());
    press(toggleOf(at("step-merge")));
    scrolledTo(7000);
    const asLeft = () => [isOpen(at(indexAnchor("hnsw"))), isOpen(at(settingAnchor("efSearch"))), isOpen(at("step-merge")), isOpen(at("step-cut"))];
    expect(asLeft()).toEqual([true, true, false, true]);
    const from = async (how: "Back" | "a link", address: string) => {
      cleanup();
      scrolledTo(0); // the other room starts at its top, before the address has changed
      window.history.replaceState({ router: true }, "", address);
      if (how === "Back") window.dispatchEvent(new PopStateEvent("popstate", { state: { router: true } }));
      return openAt(address);
    };
    expect(await from("Back", "/learn#setting-efSearch")).toEqual([]);
    expect(asLeft()).toEqual([true, true, false, true]);
    await waitFor(() => expect(window.scrollY).toBe(7000));
    expect(at("setting-efSearch")).not.toHaveFocus();

    expect(await from("a link", "/learn#setting-efSearch")).toEqual(["setting-efSearch"]);
    expect(asLeft()).toEqual([true, true, true, true]);
    await aMoment();
    expect(window.scrollY).toBe(0);
    // Back went somewhere else this time.
    window.history.replaceState({ router: true }, "", "/files");
    window.dispatchEvent(new PopStateEvent("popstate", { state: { router: true } }));
    expect(await from("a link", "/learn#bm25")).toEqual(["bm25"]);
  });

  it("moves nothing when a link is opened in another tab", async () => {
    const places = await openAt("/learn#rrf");
    press(linkIn(at("rrf"), "Merge"), { metaKey: true });
    window.history.replaceState(null, "", "#step-merge"); // what a plain press would have come to
    await aMoment();
    expect(places).toEqual(["rrf"]);
  });

  it("opens the step it leads to, though the reader had closed it, and shows it from its name on", async () => {
    const places = await openAt();
    press(toggleOf(at("step-merge")));
    expect(isOpen(at("step-merge"))).toBe(false);
    press(linkIn(at("rrf"), "Merge"));
    await waitFor(() => expect(places).toEqual(["step-merge"]));
    expect(isOpen(at("step-merge"))).toBe(true);
    expect(at("step-merge")).toHaveFocus();
  });

  it("opens the setting, with the kind it is in, and the experiment it leads to, and no other", async () => {
    await openAt("/learn#setting-efSearch");
    expect(EVERY_RECIPE.map(({ kind }) => kind).filter((kind) => isOpen(at(indexAnchor(kind))))).toEqual(["hnsw"]);
    expect(Object.keys(SETTINGS).filter((key) => isOpen(at(settingAnchor(key))))).toEqual(["efSearch"]);
    const last = LAB_GUIDE[LAB_GUIDE.length - 1].id;
    goBy("typing", `#experiment-${last}`);
    expect(LAB_GUIDE.map(({ id }) => id).filter((id) => isOpen(at(experimentAnchor(id))))).toEqual([LAB_GUIDE[0].id, last]);
  });
});

describe("the contents", () => {
  const contents = () => screen.getByRole("navigation", { name: "Contents" });
  const here = () => [...contents().querySelectorAll("a[aria-current=location]")].map((link) => link.textContent);

  it("follow the reader, and keep the last part between two of them", async () => {
    await openAt();
    expect([...contents().querySelectorAll("a")].map((link) => link.textContent)).toEqual(SECTIONS.map(({ title }) => title));
    expect(here()).toEqual(["What happens to a file"]); // from the first screen on
    readerAt("question");
    expect(here()).toEqual(["What happens to a question"]);
    readerAt(null);
    expect(here()).toEqual(["What happens to a question"]);
    readerAt("glossary");
    expect(here()).toEqual(["Glossary"]);
  });

  it("are a menu behind a button on a narrow screen, and lead to the part chosen there", async () => {
    const places = await openAt();
    readerAt("indexes");
    press(within(contents()).getByRole("button", { name: "Contents" }));
    const menu = within(screen.getByRole("menu", { name: "Contents" }));
    expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(SECTIONS.map(({ title }) => title));
    expect(menu.getByRole("menuitem", { current: "page" })).toHaveTextContent("The kinds of index");
    press(menu.getByRole("menuitem", { name: "Glossary" }));
    await waitFor(() => expect(places).toEqual(["glossary"]));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(at("glossary")).toHaveFocus();
  });
});
