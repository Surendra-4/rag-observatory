import { act } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// As a build that knows its server to have the rooms Build and Evaluate: `next.config.ts` makes the last one of the other two.
vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/");
  vi.stubEnv("RAG_PIPELINES__ENABLED", "true");
  vi.stubEnv("PIPELINES_AS_BUILT", "yes");
});
const auth = vi.hoisted(() => ({ reader: null as unknown }));
vi.mock("next/link", () => import("./RouterLink"));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth.reader }));

import { stepAnchor } from "@/components/learn/anchors";
import { ChapterPage } from "@/components/learn/course/ChapterPage";
import { COURSE } from "@/content/course";
import type { Chapter } from "@/lib/learn/course";
import { isOfRooms, stageHref } from "@/lib/learn/rooms";
import { STEPS } from "@/lib/learn/steps";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import { READERS, clearTheStage, setTheStage } from "./stage";

let root: Root | undefined;
beforeEach(() => { auth.reader = READERS.someone; setTheStage(); });
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.replaceChildren(); clearTheStage(); });
afterAll(() => { vi.unstubAllEnvs(); });

const spaced = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();
const roomsIn = (page: ParentNode) => [...page.querySelectorAll("a")].map((link) => link.getAttribute("href")!).filter(isOfRooms);
const stepsOf = ({ sections }: Chapter) => sections.flatMap(({ blocks }) => blocks.flatMap((block) => (block.type === "step" ? [block.id] : [])));

describe.each(COURSE.map((chapter) => [chapter.slug, chapter] as const))("the chapter %s on a site with the rooms", (_, chapter) => {
  it("is served whole with what it says of them, and is the same page once the scripts run and the server has spoken", async () => {
    const page = document.body.appendChild(document.createElement("div"));
    page.innerHTML = renderToString(<ChapterPage chapter={chapter} />);
    const [served, ways] = [spaced(page.textContent), roomsIn(page)];
    expect(ways.length).toBeGreaterThan(0);
    expect(page.querySelectorAll("[hidden]")).toHaveLength(0);
    expect(served).not.toMatch(/Loading|\bundefined\b|\[object|\{[^{}\n]*\}|(?:learn|build|measure|evaluate):/);
    // The two lines are for a site that does not know its server.
    expect(served).not.toContain("What stands under “On this site” in this chapter holds");

    const wrong: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((...said) => { wrong.push(said); });
    await act(async () => { root = hydrateRoot(page, <ChapterPage chapter={chapter} />, { onRecoverableError: (error) => { wrong.push(error); } }); });
    act(() => noteWhatTheServerSays({ pipelines: true }));
    expect(wrong).toEqual([]);
    expect(spaced(page.textContent)).toBe(served);
    expect(roomsIn(page)).toEqual(ways);
  });

  it("leads from the setting of a step to its stage in Build", () => {
    const page = document.createElement("div");
    page.innerHTML = renderToString(<ChapterPage chapter={chapter} />);
    for (const id of stepsOf(chapter)) {
      const { stage, setting } = STEPS[id];
      const place = page.querySelector(`#${stepAnchor(id)}`)!;
      expect(spaced(place.textContent), id).toContain(spaced(setting));
      expect(roomsIn(place), id).toEqual(stage ? [stageHref(stage)] : []);
    }
  });
});
