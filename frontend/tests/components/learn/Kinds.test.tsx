import { cleanup, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { indexAnchor, recipeWith, settingAnchor, settingsOf } from "@/components/learn/anchors";
import { Kinds } from "@/components/learn/Kinds";
import { STATIONS } from "@/lib/lab/compose";
import { applying, EVERY_RECIPE, FAMILIES, recipeFor } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { FAMILY_WORDS, INDEXES, SETTINGS, SMALL_LIBRARY_NOTE } from "@/lib/learn/indexes";
import { CHECK_WORDS, PART_WORDS, STATION_WORDS } from "@/lib/learn/parts";
import { NOWHERE, READERS, SETUP, at, isOpen, linkIn, press, toggleOf } from "./stage";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => READERS.member }));

const KINDS = EVERY_RECIPE.map(({ kind }) => kind);

const open = (left_out: typeof SETUP.left_out = []) => render(<Kinds setup={{ ...SETUP, left_out }} arrival={NOWHERE} />);
const headings = (level: string) => [...at("indexes").querySelectorAll(level)].map((heading) => heading.textContent);
const opened = () => KINDS.filter((kind) => isOpen(at(indexAnchor(kind))));
/** What opens below a kind. */
const more = (kind: IndexKind) => at(toggleOf(at(indexAnchor(kind))).getAttribute("aria-controls")!);

describe("the kinds of index", () => {
  it("begin with what they are for, and stand under the idea they rest on, each with its own", () => {
    open();
    for (const paragraph of SMALL_LIBRARY_NOTE.paragraphs) expect(at("indexes")).toHaveTextContent(paragraph);
    expect(headings("h3")).toEqual([SMALL_LIBRARY_NOTE.title, ...FAMILIES.map(({ id }) => FAMILY_WORDS[id].heading)]);
    expect(headings("h4")).toEqual(FAMILIES.flatMap(({ kinds }) => kinds.map((kind) => INDEXES[kind].name)));
    for (const { id, kinds } of FAMILIES) {
      const family = within(at("indexes")).getByRole("heading", { level: 3, name: FAMILY_WORDS[id].heading }).parentElement!;
      expect(family).toHaveTextContent(FAMILY_WORDS[id].line);
      expect([...family.querySelectorAll("h4")].map((heading) => heading.textContent)).toEqual(kinds.map((kind) => INDEXES[kind].name));
    }
  });

  it("are all in sight at the top, each with a way to its place", () => {
    open();
    const overview = within(at("indexes")).getByRole("list", { name: "Every kind" });
    expect([...overview.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")])).toEqual(KINDS.map((kind) => [INDEXES[kind].name, `/learn#index-${kind}`]));
    expect(KINDS.filter((kind) => !document.getElementById(indexAnchor(kind)))).toEqual([]);
  });

  it("show their idea, a drawing and how a search goes, and open to the rest and the way to build one", () => {
    open();
    for (const kind of KINDS) {
      const { name, idea, search, trade, choose } = INDEXES[kind];
      const place = at(indexAnchor(kind));
      for (const text of [idea, ...search]) {
        expect(place).toHaveTextContent(text);
        expect(more(kind)).not.toHaveTextContent(text);
      }
      expect(place.querySelector("svg[viewBox]")).not.toBeNull();
      for (const text of [...Object.values(trade), choose]) expect(more(kind)).toHaveTextContent(text);
      expect(linkIn(more(kind), "Build an index")).toHaveAttribute("href", "/indexes");
      expect(toggleOf(place)).toHaveTextContent(`More about ${kind === "custom" ? "your own" : name}`);
    }
  });

  it("say before they are opened what is inside", () => {
    open();
    const inside = (kind: IndexKind) => toggleOf(at(indexAnchor(kind))).textContent;
    expect(inside("flat")).toBe("More about Exact scanWhat it gives and costs, and when to choose it");
    expect(inside("trees")).toBe("More about TreesWhat it gives and costs, when to choose it, and what its settings do");
    expect(inside("custom")).toBe("More about your ownWhat it gives and costs, when to choose it, every part, and what its settings do");
  });

  it("open one by one, and all of them at once", () => {
    open();
    const all = () => within(at("indexes")).getAllByRole("button", { name: /^(Open|Close) every kind$/ });
    expect(opened()).toEqual([]);
    expect(KINDS.filter((kind) => !more(kind).hidden)).toEqual([]);
    press(toggleOf(at("index-lsh")));
    expect(opened()).toEqual(["lsh"]);
    expect(more("lsh").hidden).toBe(false);
    press(all()[0]);
    expect(opened()).toEqual(KINDS);
    expect(all()[0]).toHaveAccessibleName("Close every kind");
    press(all()[0]);
    expect(opened()).toEqual([]);
  });

  it("say why the server's own indexes are left out, in its words, and nothing of them where they are not", () => {
    const { unmount } = open();
    expect(at("indexes")).not.toHaveTextContent("Server indexes");
    unmount();
    open([{ step: "server_indexes", reason: "no_disk", why: "There is no disk here." }]);
    expect(at("indexes")).toHaveTextContent("Server indexes are left out on this server");
    expect(at("indexes")).toHaveTextContent("There is no disk here.");
  });
});

describe("someone who is sent to a kind", () => {
  const sentTo = (id: string) => {
    cleanup();
    render(<Kinds setup={SETUP} arrival={NOWHERE} />).rerender(<Kinds setup={SETUP} arrival={{ id, goThere: true }} />);
  };

  it("finds it open, and no other", () => {
    sentTo("index-trees");
    expect(opened()).toEqual(["trees"]);
    expect(isOpen(at("setting-n_trees"))).toBe(false);
  });

  it.each([["nprobe", "ivf"], ["rerank", "sq"], ["pca_d", "custom"]])("finds it open for a setting in it, too, and the setting as well: %s", (key, kind) => {
    sentTo(settingAnchor(key));
    expect(opened()).toEqual([kind]);
    expect(isOpen(at(settingAnchor(key)))).toBe(true);
  });
});

describe("the settings of a kind", () => {
  const named = (kind: IndexKind) => [...more(kind).querySelectorAll<HTMLElement>("tbody th")].map((head) => toggleOf(head).textContent);

  it("are all it is built and searched with, in the lab's order. Your own lists what no other kind has", () => {
    open();
    for (const recipe of EVERY_RECIPE.filter(({ kind }) => kind !== "custom")) expect(named(recipe.kind)).toEqual(applying(recipe, {}).map(({ label }) => label));
    expect(named("flat")).toEqual([]);
    expect(more("flat").querySelector("table")).toBeNull();
    expect(named("custom")).toEqual(["Numbers kept"]);
    expect(more("custom")).toHaveTextContent("No other kind has this setting. Those of the other parts are explained with the kinds they come from.");
    expect(more("ivfpq")).not.toHaveTextContent("No other kind has this setting.");
  });

  it("say in a word what raising one does to each aspect, and why once it is pressed", () => {
    open();
    const row = at("setting-nprobe");
    expect([...row.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["AccuracyBetter", "SpeedWorse", "Build timeSame", "MemorySame"]);
    const why = at(toggleOf(row).getAttribute("aria-controls")!);
    expect(why.hidden).toBe(true);
    press(toggleOf(row));
    expect(why.hidden).toBe(false);
    for (const text of [SETTINGS.nprobe.what, ...Object.values(SETTINGS.nprobe.raising).map((effect) => effect.text)]) expect(why).toHaveTextContent(text);
    press(toggleOf(row));
    expect(why.hidden).toBe(true);
  });

  it("have their address once, at the first kind that has them", () => {
    open();
    for (const { key } of EVERY_RECIPE.flatMap(({ params }) => params.filter(({ choices }) => !choices))) {
      expect(at(settingAnchor(key)).closest("li")).toBe(at(indexAnchor(recipeWith(key)!.kind)));
      expect(document.querySelectorAll(`#${settingAnchor(key)}`)).toHaveLength(1);
    }
    expect([recipeWith("nlist")!.kind, recipeWith("rerank")!.kind, recipeWith("pca_d")!.kind]).toEqual(["ivf", "sq", "custom"]);
    // What is chosen at a station is no setting here.
    expect(STATIONS.filter((station) => recipeWith(station))).toEqual([]);
    expect(KINDS.filter((kind) => settingsOf(kind).length === 0)).toEqual(["flat"]);
  });
});

describe("Your own", () => {
  it("has every station and every part there is to choose, and the line for FAISS", () => {
    open();
    press(toggleOf(at("index-custom")));
    for (const station of STATIONS) {
      for (const text of [STATION_WORDS[station].ask, STATION_WORDS[station].what, ...Object.values(PART_WORDS[station])]) expect(more("custom")).toHaveTextContent(text);
    }
    // By the lab's names, with the usual term where the lab has one.
    const choices = recipeFor("custom").params.flatMap(({ choices = [] }) => choices.map(({ label, term = "" }) => label + term));
    expect([...more("custom").querySelectorAll("dt")].map((name) => name.textContent)).toEqual(expect.arrayContaining(choices));
    expect(more("custom")).toHaveTextContent(CHECK_WORDS.what);
    expect(more("custom").querySelector("code")).toHaveTextContent(/^IVF32,SQ8,Refine\(Flat\)$/);
    // The usual name of a part explains it, and leads on to the glossary.
    press(within(more("custom")).getByRole("button", { name: "PCA: what it means" }));
    expect(linkIn(screen.getByRole("dialog"), "Read more")).toHaveAttribute("href", "/learn#pca");
  });
});
