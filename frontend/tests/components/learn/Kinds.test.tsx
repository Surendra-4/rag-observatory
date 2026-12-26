import { act, render, screen, waitFor, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexAnchor, settingAnchor } from "@/components/learn/anchors";
import { KindsHere } from "@/components/learn/course/KindsHere";
import { Kinds } from "@/components/learn/Kinds";
import { recipeWith, settingsOf } from "@/components/learn/kindSettings";
import { STATIONS } from "@/lib/lab/compose";
import { applying, EVERY_RECIPE, FAMILIES, recipeFor } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { FAMILY_WORDS, INDEXES, SETTINGS, SMALL_LIBRARY_NOTE } from "@/lib/learn/indexes";
import { CHECK_WORDS, PART_WORDS, STATION_WORDS } from "@/lib/learn/parts";
import { READERS, SETUP, at, clearTheStage, goBy, linkIn, press, setTheStage } from "./stage";

const auth = vi.hoisted(() => ({ reader: null as unknown }));
vi.mock("next/link", () => import("./RouterLink"));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth.reader }));
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 }); // every test here makes all kinds of index. However slow the machine is, only a hang takes this long

const KINDS = EVERY_RECIPE.map(({ kind }) => kind);

beforeEach(() => { auth.reader = READERS.member; setTheStage(); });
afterEach(() => { clearTheStage(); window.history.replaceState(null, "", "/learn"); });

/** The kinds as the chapter has them, and whatever it scrolls to. */
async function open(hash = ""): Promise<string[]> {
  const places: string[] = [];
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { places.push(this.id); });
  window.history.replaceState(null, "", `/learn/vector-indexes${hash}`);
  await act(async () => { render(<main id="kinds"><KindsHere /></main>); });
  return places;
}
const headings = (level: string) => [...at("kinds").querySelectorAll(level)].map((heading) => heading.textContent);
/** What folds below a kind. */
const more = (kind: IndexKind) => at(indexAnchor(kind)).querySelector("details")!;
const opened = () => KINDS.filter((kind) => more(kind).open);

describe("the kinds of index", () => {
  it("begin with what they are for, and stand under the idea they rest on, each with its own", async () => {
    await open();
    for (const paragraph of SMALL_LIBRARY_NOTE.paragraphs) expect(at("kinds")).toHaveTextContent(paragraph);
    expect(headings("h3")).toEqual([SMALL_LIBRARY_NOTE.title, ...FAMILIES.map(({ id }) => FAMILY_WORDS[id].heading)]);
    expect(headings("h4")).toEqual(FAMILIES.flatMap(({ kinds }) => kinds.map((kind) => INDEXES[kind].name)));
    for (const { id, kinds } of FAMILIES) {
      const family = within(at("kinds")).getByRole("heading", { level: 3, name: FAMILY_WORDS[id].heading }).parentElement!;
      expect(family).toHaveTextContent(FAMILY_WORDS[id].line);
      expect([...family.querySelectorAll("h4")].map((heading) => heading.textContent)).toEqual(kinds.map((kind) => INDEXES[kind].name));
    }
  });

  it("are all in sight at the top, each with a way to its place", async () => {
    await open();
    const overview = within(at("kinds")).getByRole("list", { name: "Every kind" });
    expect([...overview.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")])).toEqual(KINDS.map((kind) => [INDEXES[kind].name, `/learn/vector-indexes#index-${kind}`]));
    expect(KINDS.filter((kind) => !document.getElementById(indexAnchor(kind)))).toEqual([]);
  });

  it("show their idea, a drawing and how a search goes, and fold away the rest and the way to build one", async () => {
    await open();
    expect(opened()).toEqual([]);
    await waitFor(() => expect(KINDS.filter((kind) => !at(indexAnchor(kind)).querySelector("figure svg[viewBox]"))).toEqual([])); // the drawings come by themselves
    for (const kind of KINDS) {
      const { name, idea, search, trade, choose } = INDEXES[kind];
      const place = at(indexAnchor(kind));
      for (const text of [idea, ...search]) {
        expect(place).toHaveTextContent(text);
        expect(more(kind)).not.toHaveTextContent(text);
      }
      for (const text of [...Object.values(trade), choose]) expect(more(kind)).toHaveTextContent(text);
      expect(linkIn(more(kind), "Build an index")).toHaveAttribute("href", "/indexes");
      expect(more(kind).querySelector("summary")).toHaveTextContent(`More about ${kind === "custom" ? "your own" : name}`);
    }
  });

  it("say before they are opened what is inside", async () => {
    await open();
    const inside = (kind: IndexKind) => more(kind).querySelector("summary")!.textContent;
    expect(inside("flat")).toBe("More about Exact scanWhat it gives and costs, and when to choose it");
    expect(inside("trees")).toBe("More about TreesWhat it gives and costs, when to choose it, and what its settings do");
    expect(inside("custom")).toBe("More about your ownWhat it gives and costs, when to choose it, every part, and what its settings do");
  });

  it("are in the page that the server sends with all of that, for whoever runs no scripts", () => {
    auth.reader = READERS.someone;
    const page = document.createElement("div");
    page.innerHTML = renderToString(<KindsHere />);
    const said = page.textContent!.replace(/\s+/g, " ");
    for (const { name, choose, trade } of Object.values(INDEXES)) for (const text of [name, choose, ...Object.values(trade)]) expect(said).toContain(text);
    for (const { label, what, raising } of Object.values(SETTINGS)) for (const text of [label, what, ...Object.values(raising).map((effect) => effect.text)]) expect(said).toContain(text);
    expect(page.querySelectorAll("[hidden]")).toHaveLength(0);
  });

  it("say why the server's own indexes are left out, in its words, and nothing of them where they are not", async () => {
    setTheStage(() => ({ ...SETUP, left_out: [{ step: "server_indexes", reason: "no_disk", why: "There is no disk here." }] }));
    auth.reader = { ...READERS.member, user: { id: "somebody-new" } };
    await open();
    expect(at("kinds")).toHaveTextContent("Server indexes are left out on this server");
    expect(at("kinds")).toHaveTextContent("There is no disk here.");
  });
});

describe("someone who is sent to a kind", () => {
  it("finds it at its name, with nothing folded open that they did not ask for", async () => {
    expect(await open("#index-trees")).toEqual(["index-trees"]);
    expect(at("index-trees")).toHaveFocus();
    expect(opened()).toEqual([]);
  });

  it.each([["nprobe", "ivf"], ["rerank", "sq"], ["pca_d", "custom"]] as const)("finds a setting unfolded, and no other kind: %s", async (key, kind) => {
    const places = await open(`#${settingAnchor(key)}`);
    expect(opened()).toEqual([kind]);
    expect(places.at(-1)).toBe(settingAnchor(key));
    expect(at(settingAnchor(key))).toHaveFocus();
  });

  it("finds it also when they go there from this page", async () => {
    const places = await open();
    goBy("typing", "#setting-efSearch");
    expect(opened()).toEqual(["hnsw"]);
    expect(places.at(-1)).toBe("setting-efSearch");
  });
});

describe("the settings of a kind", () => {
  const explained = (kind: IndexKind) => [...more(kind).querySelectorAll("li[id^=setting-]")].map(({ id }) => id.slice("setting-".length));

  it("are explained at the first kind that has them, and named with the way there at the others", async () => {
    await open();
    for (const kind of KINDS) {
      const keys = kind === "custom" ? settingsOf(kind) : applying(recipeFor(kind), {}).map(({ key }) => key);
      const here = keys.filter((key) => recipeWith(key)!.kind === kind);
      expect(explained(kind)).toEqual(here);
      for (const key of keys.filter((one) => !here.some((other) => other === one))) expect(linkIn(more(kind), SETTINGS[key as keyof typeof SETTINGS].label)).toHaveAttribute("href", `/learn/vector-indexes#${settingAnchor(key)}`);
    }
    expect(more("flat")).not.toHaveTextContent("setting");
    expect([recipeWith("nlist")!.kind, recipeWith("rerank")!.kind, recipeWith("pca_d")!.kind]).toEqual(["ivf", "sq", "custom"]);
    // What is chosen at a station is no setting here.
    expect(STATIONS.filter((station) => recipeWith(station))).toEqual([]);
  });

  it("say what each is, and of each aspect in a word what raising it does, and why", async () => {
    await open();
    const place = at("setting-nprobe");
    expect(place).toHaveTextContent(SETTINGS.nprobe.what);
    expect([...place.querySelectorAll("dl > div")].map((row) => row.textContent)).toEqual([
      `AccuracyBetter. ${SETTINGS.nprobe.raising.accuracy.text}`, `SpeedWorse. ${SETTINGS.nprobe.raising.speed.text}`, `Build timeSame. ${SETTINGS.nprobe.raising.build.text}`, `MemorySame. ${SETTINGS.nprobe.raising.memory.text}`,
    ]);
  });
});

describe("Your own", () => {
  it("has every station and every part there is to choose, and the line for FAISS", async () => {
    await open();
    for (const station of STATIONS) {
      for (const text of [STATION_WORDS[station].ask, STATION_WORDS[station].what, ...Object.values(PART_WORDS[station])]) expect(more("custom")).toHaveTextContent(text);
    }
    // By the lab's names, with the usual term where the lab has one.
    const choices = recipeFor("custom").params.flatMap(({ choices = [] }) => choices.map(({ label, term = "" }) => label + term));
    expect([...more("custom").querySelectorAll("dt")].map((name) => name.textContent)).toEqual(expect.arrayContaining(choices));
    expect(more("custom")).toHaveTextContent(CHECK_WORDS.what);
    expect(more("custom").querySelector("code")).toHaveTextContent(/^IVF32,SQ8,Refine\(Flat\)$/);
    // The usual name of a part explains it, and leads on to the glossary.
    more("custom").open = true;
    press(within(more("custom")).getByRole("button", { name: "PCA: what it means" }));
    expect(linkIn(screen.getByRole("dialog"), "Read more")).toHaveAttribute("href", "/learn/glossary#pca");
  });
});

describe("the list of the kinds on /learn", () => {
  it("has every kind under its idea with the settings that are explained there, each leading to the chapter", () => {
    render(<Kinds />);
    for (const { id, kinds } of FAMILIES) {
      const family = screen.getByRole("heading", { level: 3, name: FAMILY_WORDS[id].heading }).parentElement!;
      expect([...family.querySelectorAll("li[id^=index-]")].map((one) => one.id)).toEqual(kinds.map(indexAnchor));
    }
    for (const kind of KINDS) expect(at(indexAnchor(kind)).querySelector("a")).toHaveAttribute("href", `/learn/vector-indexes#${indexAnchor(kind)}`);
    expect([...document.querySelectorAll("li[id^=setting-]")].map(({ id }) => id).sort()).toEqual(Object.keys(SETTINGS).map(settingAnchor).sort());
  });
});
