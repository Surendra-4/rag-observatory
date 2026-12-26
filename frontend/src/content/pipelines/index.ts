import type { Pipeline } from "@/lib/api/pipelines";
import written from "./options.json";

/*
 * What a pipeline can choose, and what can be measured, as the server's own code lists it. options.json is written by
 * scripts/write_pipeline_options.py and never by hand. The words for people are not in it.
 */

/** One setting of a stage. */
export interface Setting {
  /** Its path in a pipeline: "cutting.size". */
  id: string;
  /** "part": a group of settings that is off as a whole, and is there with `null` in its place: "cutting.large". */
  kind: "switch" | "whole" | "number" | "choice" | "list" | "pairs" | "text" | "part";
  default: unknown;
  /** It can be null: off. */
  can_be_off?: true;
  least?: number;
  most?: number;
  /** Of a text in characters, of a list in entries. */
  longest?: number;
  choices?: string[];
  /** A person's own words, files or dates: left out of a file or a link unless they say otherwise. */
  typed?: true;
  /** It is handed to the chat model, and not every one takes it. Then it is not among what the server offers. */
  of_the_chat_model?: true;
}

export interface Option {
  /** "cutting.headings" */
  id: string;
  /** What chooses it: the setting equals `value`, is a list that has it, is on at all, or is some value without an option of its own. Missing: it is always so. */
  when?: { setting: string; how: "equals" | "has" | "set" | "other"; value?: string | boolean };
  /** The settings that change what it does. */
  reads: string[];
  /** Calls to the chat model for one question, beside the one that writes the answer: at least, and at most. */
  calls: [number, number];
  /** "small": within `most_hosted`. "no": only on a copy of one's own. */
  hosted: "yes" | "small" | "no";
  most_hosted?: Record<string, number>;
}

export interface Stage {
  id: string;
  /** "files": a change makes the passages anew. "question": it works at once. */
  side: "files" | "question";
  settings: Setting[];
  options: Option[];
}

export interface Metric {
  id: string;
  number: string;
  kind: "search" | "answer" | "judged" | "cost";
  needs: Array<"marks" | "right_answer" | "answer" | "alike" | "judge" | "price">;
  /** Its value depends on how many passages from the top are looked at. */
  at_k: boolean;
  more_is_better: boolean | null;
  /** From 0 to 1. Otherwise a time, a count or a price. */
  share: boolean;
  /** How long the prompt is that it fills, in characters. Only on "within_a_prompt". */
  characters?: number;
}

const { version, defaults, stages, metrics } = written as unknown as { version: 1; defaults: Pipeline; stages: Stage[]; metrics: Metric[] };

export const VERSION = version;
/** What a pipeline is without a change: as the site does it where nobody has set the server up otherwise. */
export const DEFAULTS = defaults;
/** In the order of the work. */
export const STAGES: readonly Stage[] = stages;
export const METRICS: readonly Metric[] = metrics;
