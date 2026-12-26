import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metadata } from "@/app/learn/page";
import { CHAPTERS_PART, SECTIONS, experimentAnchor, indexAnchor, settingAnchor, stepAnchor } from "@/components/learn/anchors";
import { guideKey } from "@/components/learn/progress";
import { setToken } from "@/lib/auth/token";
import { EVERY_RECIPE } from "@/lib/lab/recipes";
import { GLOSSARY } from "@/lib/learn/glossary";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { SETTINGS } from "@/lib/learn/indexes";
import { ANSWER_STEPS, FILE_STEPS, TWO_HALVES } from "@/lib/learn/steps";
import { READERS, aMoment, at, clearTheStage, goBy, linkIn, openAt, press, readerAt, scrolledTo, setTheStage } from "./stage";

const auth = vi.hoisted(() => ({ reader: null as unknown }));
vi.mock("next/link", () => import("./RouterLink"));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth.reader }));
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 }); // every test here makes the whole of a long page. However slow the machine is, only a hang takes this long

beforeEach(() => {
  auth.reader = READERS.member;
  setTheStage();
});
afterEach(clearTheStage);

const contents = () => screen.getByRole("navigation", { name: "Contents" });

describe("the page", () => {
  it("has one title, in the tab one that names its subject, and no heading skips a level", async () => {
    await openAt();
    expect(document.querySelector("h1")).toHaveTextContent(/^How it works$/);
    expect(metadata.title).toBe("How retrieval-augmented generation (RAG) works");
    const levels = [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")].map(({ tagName }) => Number(tagName[1]));
    expect(levels[0]).toBe(1);
    expect(levels.filter((level) => level === 1)).toHaveLength(1);
    expect(levels.filter((level, i) => i > 0 && level > levels[i - 1] + 1)).toEqual([]);
  });

  it("says under the title of each half when it happens", async () => {
    await openAt();
    for (const half of ["file", "question"] as const) expect(at(half).querySelector("h2")!.parentElement).toHaveTextContent(TWO_HALVES[half]);
  });
});

describe("for someone without an account", () => {
  const visit = (address?: string) => {
    auth.reader = READERS.visitor;
    setToken(null);
    return openAt(address);
  };

  it("leads to the example and to an account where a member is led to the rooms, and else nowhere but into the course", async () => {
    await visit();
    const ways = [...document.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")!]).filter(([, href]) => !/^(\/learn(\/[a-z-]+)?)?(#|$)/.test(href));
    expect(new Set(ways.map((way) => way.join(": ")))).toEqual(new Set(["See it in an example: /#example", "Sign up to build an index: /signup?next=%2Findexes"]));
  });

  it("has the experiments to read, with nothing to tick and nothing of what someone else did in this browser", async () => {
    window.localStorage.setItem(guideKey("asha"), JSON.stringify({ done: [LAB_GUIDE[0].id] }));
    await visit();
    expect(at("experiments")).toHaveTextContent("To do with files of your own, once you have an account.");
    expect(within(at("experiments")).queryByRole("checkbox")).toBeNull();
    expect(at("experiments")).not.toHaveTextContent("Done");
    expect(at("experiments")).not.toHaveTextContent("kept in this browser");
  });
});

describe("the addresses", () => {
  it("are there for every part, step, index, setting, experiment and term, and none of them twice", async () => {
    await openAt();
    const wanted = [
      ...SECTIONS.map(({ id }) => id), "indexes", "glossary", ...[...FILE_STEPS, ...ANSWER_STEPS].map(stepAnchor), ...EVERY_RECIPE.map(({ kind }) => indexAnchor(kind)),
      ...Object.keys(SETTINGS).map(settingAnchor), ...LAB_GUIDE.map(({ id }) => experimentAnchor(id)), ...Object.keys(GLOSSARY),
    ];
    const ids = [...document.querySelectorAll("[id]")].map(({ id }) => id);
    expect(wanted.filter((id) => !ids.includes(id))).toEqual([]);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it("all lead somewhere, where the page links to itself", async () => {
    await openAt();
    const links = [...document.querySelectorAll<HTMLAnchorElement>("a[href^='#'], a[href^='/learn#']")];
    expect(links.length).toBeGreaterThan(SECTIONS.length);
    expect(links.filter(({ hash }) => !document.getElementById(hash.slice(1))).map(({ hash }) => hash)).toEqual([]);
  });
});

describe("arriving at an address", () => {
  it("goes to the part in it when the page comes up, and puts the focus there", async () => {
    expect(await openAt("/learn#question")).toEqual(["question"]);
    expect(at("question")).toHaveFocus();
  });

  it("stays at the top when there is none or nothing goes by it", async () => {
    const places = await openAt("/learn");
    goBy("typing", "#no-such-place");
    expect(places).toEqual([]);
    expect(document.body).toHaveFocus();
  });

  it("goes to an address someone types", async () => {
    const places = await openAt("/learn#question");
    goBy("typing", "#experiments");
    expect(places).toEqual(["question", "experiments"]);
  });

  it("puts the reader back where they were when the browser's Back leads to an address", async () => {
    const places = await openAt("/learn#question");
    scrolledTo(9000);
    goBy("typing", "#file");
    scrolledTo(200);
    places.length = 0;
    goBy("Back", "#question");
    await waitFor(() => expect(window.scrollY).toBe(9000));
    expect(places).toEqual([]);
    expect(at("question")).not.toHaveFocus();
  });

  it("leaves it to the browser where the reader was when this page was not up at the time", async () => {
    const places = await openAt();
    scrolledTo(300);
    goBy("Back", "#experiments");
    await aMoment();
    expect([window.scrollY, places]).toEqual([300, []]);
  });

  it("puts the reader where they were when Back leads there from another room, and goes to the place again when a link does", async () => {
    await openAt("/learn#question");
    scrolledTo(7000);
    const from = async (how: "Back" | "a link", address: string) => {
      cleanup();
      scrolledTo(0); // the other room starts at its top, before the address has changed
      window.history.replaceState({ router: true }, "", address);
      if (how === "Back") window.dispatchEvent(new PopStateEvent("popstate", { state: { router: true } }));
      return openAt(address);
    };
    expect(await from("Back", "/learn#question")).toEqual([]);
    await waitFor(() => expect(window.scrollY).toBe(7000));
    expect(at("question")).not.toHaveFocus();

    expect(await from("a link", "/learn#question")).toEqual(["question"]);
    await aMoment();
    expect(window.scrollY).toBe(0);
    // Back went somewhere else this time.
    window.history.replaceState({ router: true }, "", "/files");
    window.dispatchEvent(new PopStateEvent("popstate", { state: { router: true } }));
    expect(await from("a link", "/learn#file")).toEqual(["file"]);
  });

  it("moves nothing when a link is opened in another tab", async () => {
    const places = await openAt("/learn#question");
    press(linkIn(contents(), "Experiments"), { metaKey: true });
    window.history.replaceState(null, "", "#experiments"); // what a plain press would have come to
    await aMoment();
    expect(places).toEqual(["question"]);
  });
});

describe("the contents", () => {
  const here = () => [...contents().querySelectorAll("a[aria-current=location]")].map((link) => link.textContent);

  it("follow the reader, and keep the last part between two of them", async () => {
    await openAt();
    expect([...contents().querySelectorAll("a")].map((link) => link.textContent)).toEqual([CHAPTERS_PART, ...SECTIONS].map(({ title }) => title));
    expect(here()).toEqual(["The chapters"]); // from the first screen on
    readerAt("question");
    expect(here()).toEqual(["What happens to a question"]);
    readerAt(null);
    expect(here()).toEqual(["What happens to a question"]);
    readerAt("terms");
    expect(here()).toEqual(["Glossary"]);
  });

  it("are a menu behind a button on a narrow screen, and lead to the part chosen there", async () => {
    const places = await openAt();
    readerAt("kinds");
    press(within(contents()).getByRole("button", { name: "Contents" }));
    const menu = within(screen.getByRole("menu", { name: "Contents" }));
    expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([CHAPTERS_PART, ...SECTIONS].map(({ title }) => title));
    expect(menu.getByRole("menuitem", { current: "page" })).toHaveTextContent("The kinds of index");
    press(menu.getByRole("menuitem", { name: "Glossary" }));
    await waitFor(() => expect(places).toEqual(["terms"]));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(at("terms")).toHaveFocus();
  });
});
