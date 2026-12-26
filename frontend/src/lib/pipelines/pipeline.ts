/**
 * A pipeline as the Build room works on it: reading and changing one setting by its path, which options it chooses, and
 * what two of them have in common. The rules are those of src/pipelines/spec.py and registry.py, over options.json.
 */

import { STAGES, type Option, type Setting, type Stage } from "@/content/pipelines";
import type { Pipeline } from "@/lib/api/pipelines";
import { NOT_HERE, ONE_CALL, TURNED_ON } from "./words";

const SETTINGS: ReadonlyMap<string, Setting> = new Map(STAGES.flatMap(({ settings }) => settings.map((setting) => [setting.id, setting] as const)));
const OPTIONS: ReadonlyMap<string, Option> = new Map(STAGES.flatMap(({ options }) => options.map((option) => [option.id, option] as const)));

function found<T>(all: ReadonlyMap<string, T>, id: string, what: string): T {
  const one = all.get(id);
  if (!one) throw new Error(`There is no ${what} “${id}”.`);
  return one;
}

export const settingOf = (id: string): Setting => found(SETTINGS, id, "setting");
export const optionOf = (id: string): Option => found(OPTIONS, id, "option");
export const stageOf = (id: string): Stage => {
  const stage = STAGES.find((one) => one.id === id);
  if (!stage) throw new Error(`There is no stage “${id}”.`);
  return stage;
};

/** The value at a path: "cutting.size". Null below a part that is not there. */
export function valueAt(pipeline: Pipeline, path: string): unknown {
  let value: unknown = pipeline;
  for (const name of path.split(".")) value = value === null || value === undefined ? null : (value as Record<string, unknown>)[name];
  return value ?? null;
}

/** The same pipeline with another value at that path. A part that is not there is made. */
export function withValue(pipeline: Pipeline, path: string, value: unknown): Pipeline {
  const put = (holds: Record<string, unknown> | null, [name, ...rest]: string[]): Record<string, unknown> =>
    ({ ...holds, [name]: rest.length ? put((holds?.[name] ?? null) as Record<string, unknown> | null, rest) : value });
  return put(pipeline as unknown as Record<string, unknown>, path.split(".")) as unknown as Pipeline;
}

/** Whether two values, such as two pipelines, say the same. The order of the names in them does not count. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const [one, other] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const names = Object.keys(one);
  return names.length === Object.keys(other).length && names.every((name) => Object.hasOwn(other, name) && same(one[name], other[name]));
}

/** Not off, not 0, not empty. */
const isSet = (value: unknown): boolean =>
  Array.isArray(value) ? value.length > 0 : value !== null && typeof value === "object" ? Object.keys(value).length > 0 : Boolean(value);

/** Whether the pipeline chooses the option. One that nothing chooses is always so. */
export function chooses(pipeline: Pipeline, option: Option): boolean {
  if (!option.when) return true;
  const { setting, how, value } = option.when;
  const now = valueAt(pipeline, setting);
  if (how === "equals") return now === value;
  if (how === "has") return Array.isArray(now) && now.includes(value);
  if (how === "other") return !namedModels(setting).includes(now);
  return isSet(now);
}

/** The values of a setting that choose an option of their own. */
const namedModels = (setting: string): unknown[] => [...OPTIONS.values()].flatMap(({ when }) => (when?.setting === setting && when.how === "equals" ? [when.value] : []));

export const chosenIn = (pipeline: Pipeline, stage: Stage): Option[] => stage.options.filter((option) => chooses(pipeline, option));

/** Whether a setting does something in this pipeline: an option that is chosen reads it. */
export const uses = (pipeline: Pipeline, setting: string): boolean => [...OPTIONS.values()].some((option) => option.reads.includes(setting) && chooses(pipeline, option));

/** The pipeline with this option chosen, or not. Only for one that a switch turns on and off. */
export function turned(pipeline: Pipeline, option: Option, on: boolean): Pipeline {
  if (!option.when) return pipeline;
  const { setting, how, value } = option.when;
  if (how === "has") {
    const others = (valueAt(pipeline, setting) as unknown[]).filter((one) => one !== value);
    const order = settingOf(setting).choices ?? [];
    const all = on ? [...others, value] : others;
    return withValue(pipeline, setting, [...all].sort((a, b) => order.indexOf(a as string) - order.indexOf(b as string)));
  }
  const { kind, default: atFirst } = settingOf(setting);
  if (kind === "switch") return withValue(pipeline, setting, on);
  return withValue(pipeline, setting, on ? TURNED_ON[setting] : isSet(atFirst) ? 0 : atFirst);
}

// ---- The side of the files -------------------------------------------- //

/** What the passages depend on, without the settings that this way of cutting does not read. As `files_side` in spec.py. */
function filesSide({ cleaning, cutting, vectors }: Pipeline): object {
  const { deepest_heading, jump, large, overlap, ...cut } = cutting;
  return {
    cleaning: { ...cleaning, hide: [...cleaning.hide].sort() },
    cutting: { ...cut, ...(cut.by === "headings" && { deepest_heading }), ...(cut.by === "meaning" ? { jump } : { overlap }), large: large && { size: large.size } },
    vectors: { ...vectors, in_front: [...vectors.in_front].sort() },
  };
}

/** Whether both search the same passages. */
export const samePassages = (a: Pipeline, b: Pipeline): boolean => same(filesSide(a), filesSide(b));

/** `pipeline` over the passages of `other`: only its side of the question is its own. */
export const overPassagesOf = (pipeline: Pipeline, { cleaning, cutting, vectors }: Pipeline): Pipeline => ({ ...pipeline, cleaning, cutting, vectors });

/** The stages in which two pipelines differ, in the order of the work. */
export const stagesThatDiffer = (a: Pipeline, b: Pipeline): Stage[] =>
  STAGES.filter(({ settings }) => settings.some(({ id }) => !same(valueAt(a, id), valueAt(b, id))));

// ---- Within what can be chosen ------------------------------------------ //

/** The longest overlap that can be chosen for a size: a quarter of it. */
export const mostOverlap = (size: number): number => Math.min(settingOf("cutting.overlap").most!, Math.floor(size / 4));

/**
 * The pipeline with every number brought into the range that can be chosen. The one "As the site does it" follows the
 * admin's settings, which may lie outside, and the server would refuse to save such a number.
 */
export function insideRange(pipeline: Pipeline): Pipeline {
  let inside = pipeline;
  for (const { id, least, most } of SETTINGS.values()) {
    const value = valueAt(inside, id);
    if (typeof value !== "number") continue;
    const held = Math.min(most ?? Infinity, Math.max(least ?? -Infinity, value));
    if (held !== value) inside = withValue(inside, id, held);
  }
  return inside;
}

// ---- What this server has ------------------------------------------------ //

export interface Server {
  /** The options that it has, by their ids, and those settings of the chat model that its chat model takes. */
  offered: ReadonlySet<string>;
  hosted: boolean;
}

/** Why the option cannot be chosen on this server, in a sentence. Null for one that can. */
export function whyNot(option: Option, { offered, hosted }: Server): string | null {
  if (hosted && option.hosted === "no") return NOT_HERE.hosted;
  return offered.has(option.id) ? null : NOT_HERE.yet;
}

/** Whether a setting does anything on this server: one that is handed to the chat model does only where that takes it. */
export const isTaken = (setting: string, { offered }: Pick<Server, "offered">): boolean => !settingOf(setting).of_the_chat_model || offered.has(setting);

/** The most that can be chosen here of a setting: less than elsewhere for some options on the hosted site. */
export function mostHere(setting: Setting, pipeline: Pipeline, { hosted }: Server): number | undefined {
  const bounds = hosted ? [...OPTIONS.values()].flatMap((option) => (option.most_hosted?.[setting.id] !== undefined && chooses(pipeline, option) ? [option.most_hosted[setting.id]] : [])) : [];
  const all = [...bounds, ...(setting.most === undefined ? [] : [setting.most])];
  return all.length ? Math.min(...all) : undefined;
}

// ---- What it takes --------------------------------------------------------- //

/** Calls to the chat model for one question beside the one that writes the answer: at least, and at most. */
export function callsOf(options: readonly Option[]): [number, number] {
  let [least, most] = [0, 0];
  let together = false;
  for (const { id, calls } of options) {
    if (ONE_CALL.includes(id)) {
      if (together) continue;
      together = true;
    }
    least += calls[0];
    most += calls[1];
  }
  return [least, most];
}

/** The same for what is chosen at a stage. options.json has the widest range there is, and a mode that has `steps.rounds` asks no more often than those (`calls_a_question` in src/pipelines/registry.py). */
export function callsAt(pipeline: Pipeline, stage: Stage): [number, number] {
  const chosen = chosenIn(pipeline, stage);
  const [least, most] = callsOf(chosen);
  return chosen.some(({ reads }) => reads.includes("steps.rounds")) ? [Math.min(least, pipeline.steps.rounds), Math.min(most, pipeline.steps.rounds)] : [least, most];
}
