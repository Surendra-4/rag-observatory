import { afterAll, describe, expect, it, vi } from "vitest";

// As a build that knows its server to have the rooms Build and Evaluate: `next.config.ts` makes the last one of the other two.
vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/");
  vi.stubEnv("RAG_PIPELINES__ENABLED", "true");
  vi.stubEnv("PIPELINES_AS_BUILT", "yes");
});
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ ready: false, status: "loading", user: null }) }));

import { COURSE, courseFor } from "@/content/course";
import { GLOSSARY, GLOSSARY_LIMITS } from "@/lib/learn/glossary";
import { STEPS, stepsFor } from "@/lib/learn/steps";
import { chapterCopy, glossaryCopy, llms, llmsFull } from "@/lib/seo/markdown";
import { absolute } from "@/lib/site";
import { heldToThePages } from "./heldToThePage";
import { linked } from "./reading";

afterAll(() => { vi.unstubAllEnvs(); });

heldToThePages();

describe("what a site with the rooms gives to programs", () => {
  it("is its own text, in the copies and in the one file", () => {
    expect(COURSE).toEqual(courseFor(true));
    expect(STEPS).toEqual(stepsFor(true));
    expect(llmsFull()).toContain(absolute("/build?stage=second_reading"));
    expect(linked(chapterCopy(COURSE.find(({ slug }) => slug === "rag-evaluation")!))).toContain(absolute("/evaluate#measure"));
    for (const text of [llms(), llmsFull(), glossaryCopy()]) expect(text).not.toMatch(/\{[^{}\n]*\}|\]\((?:build|measure|evaluate|learn):|\bundefined\b/);
  });

  it("has definitions that fit their room, and that say what a pipeline can do", () => {
    for (const id of ["temperature", "max-tokens"] as const) expect(GLOSSARY[id].definition, id).toContain("where this site’s chat model takes one");
    expect(GLOSSARY["chat-model"].definition).not.toContain("admin");
    for (const id of ["chunking", "chat-model", "temperature", "max-tokens"] as const) {
      expect(GLOSSARY[id].definition, id).toMatch(/\b(?:Build|Evaluate)\b/);
      expect(GLOSSARY[id].definition.length, id).toBeLessThanOrEqual(GLOSSARY_LIMITS.definition);
      expect(GLOSSARY[id].definition.split(/[.?](?=\s|$)/).filter(Boolean), id).toHaveLength(2);
    }
  });
});
