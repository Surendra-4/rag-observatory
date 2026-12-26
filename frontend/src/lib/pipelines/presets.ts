/**
 * Four pipelines to start from. They are proposals: none of them has been measured, and the page says so. What each changes is
 * never written by hand but told from its settings (`changesInWords`).
 */

import type { Pipeline, SomeOfAPipeline } from "@/lib/api/pipelines";
import { STAGES } from "@/content/pipelines";
import { chooses, insideRange, isTaken, valueAt, whyNot, withValue, type Server } from "./pipeline";
import { OPTION_WORDS } from "./words";

export interface Preset {
  id: string;
  name: string;
  /** What it was put together for. */
  for: string;
  changes: SomeOfAPipeline;
}

export const PRESETS: readonly Preset[] = [
  { id: "site", name: "As the site does it", for: "What every question here goes through while you choose nothing else.", changes: {} },
  {
    id: "facts", name: "Facts", for: "Put together for questions with a short, exact answer.",
    changes: { cutting: { size: 300, overlap: 50 }, second_reading: { by: "reader", reads: 10 }, sent: { neighbours: 1 } },
  },
  {
    id: "long", name: "Long documents", for: "Put together for reports and manuals with headings.",
    changes: { cutting: { by: "headings", size: 500, large: { size: 1500, swap: "most" } }, steps: { mode: "files_first", files: 3 } },
  },
  {
    id: "careful", name: "Careful", for: "Put together for files where a wrong answer does harm.",
    changes: { second_reading: { by: "reader", reads: 10 }, sent: { nothing_below: 0.2 }, answer: { say_where_from: true, temperature: 0.2 } },
  },
];

function merged(over: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  const next = { ...over };
  for (const [name, value] of Object.entries(changes)) {
    const below = over[name];
    const both = [below, value].every((one) => one !== null && typeof one === "object" && !Array.isArray(one));
    next[name] = both ? merged(below as Record<string, unknown>, value as Record<string, unknown>) : value;
  }
  return next;
}

/** The whole pipeline that a preset makes of the site's own. A setting that the chat model of this server does not take stays as the site has it, since a change of it would do nothing. */
export function pipelineOf({ changes }: Preset, site: Pipeline, server: Pick<Server, "offered">): Pipeline {
  const before = insideRange(site);
  const made = merged(before as unknown as Record<string, unknown>, changes as Record<string, unknown>) as unknown as Pipeline;
  return STAGES.flatMap(({ settings }) => settings).reduce((all, { id }) => (isTaken(id, server) ? all : withValue(all, id, valueAt(before, id))), made);
}

/** The names of the options it needs that this server does not have. */
export function lacking(preset: Preset, site: Pipeline, server: Server): string[] {
  const [before, next] = [insideRange(site), pipelineOf(preset, site, server)];
  return STAGES.flatMap(({ options }) => options.filter((option) => option.when && chooses(next, option) && !chooses(before, option) && whyNot(option, server)))
    .map(({ id }) => OPTION_WORDS[id].name);
}
