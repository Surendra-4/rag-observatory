/**
 * A link that holds a pipeline: `/p#1.` and, in letters that every address may have, the settings in which it differs from the
 * site's own. A browser keeps what stands behind the # to itself, so no server is told, and there is nothing to store, to log or
 * to take back.
 *
 * **Whatever comes in is a stranger's.** `pipelineIn` takes each value only if it is one that can be chosen, by the ranges in
 * content/pipelines/options.json, and builds the pipeline anew from these. Anything else, a setting there is none of, a number out of
 * its range, a text where a number belongs, makes the whole link damaged.
 *
 * No link holds a file, a day or a name.
 */

import { DEFAULTS, STAGES, VERSION, type Setting } from "@/content/pipelines";
import type { Pipeline } from "@/lib/api/pipelines";
import { absolute } from "@/lib/site";
import { same, valueAt, withValue } from "./pipeline";
import { SETTING_WORDS } from "./words";

/** More than the longest that this page makes: every typed setting filled to its end. */
const MOST = 120_000;
/** They say something only where the files are. */
const NEVER: ReadonlySet<string> = new Set(["searching.only.documents", "searching.only.added_after"]);

const ALL: readonly Setting[] = STAGES.flatMap(({ settings }) => settings);
const SETTINGS: ReadonlyMap<string, Setting> = new Map(ALL.map((setting) => [setting.id, setting]));
/** What holds settings: "cutting", "cutting.large", "searching.only". */
const HOLDERS: ReadonlySet<string> = new Set(ALL.flatMap(({ id }) => { const names = id.split("."); return names.slice(1).map((_, n) => names.slice(0, n + 1).join(".")); }));
const PARTS: readonly Setting[] = ALL.filter(({ kind }) => kind === "part");

type Holder = Record<string, unknown>;
const isHolder = (value: unknown): value is Holder => typeof value === "object" && value !== null && !Array.isArray(value);

// ---- What a person typed ------------------------------------------------ //

/** The settings that hold a person's own words, or that name a file or a day of theirs, as far as they are filled in. */
export const typedIn = (pipeline: Pipeline): Array<{ id: string; value: unknown }> =>
  ALL.flatMap(({ id, typed, default: usual }) => { const value = valueAt(pipeline, id); return typed && !same(value, usual) ? [{ id, value }] : []; });

export const withoutTyped = (pipeline: Pipeline): Pipeline => typedIn(pipeline).reduce((p, { id }) => withValue(p, id, structuredClone(SETTINGS.get(id)!.default)), pipeline);

/** Whether a link can hold the setting at all. */
export const fitsInALink = (id: string): boolean => !NEVER.has(id);

// ---- Out ----------------------------------------------------------------- //

/** What a link says of a pipeline, with the version in front. */
export function packed(pipeline: Pipeline): string {
  const differs: Holder = {};
  const put = (id: string, value: unknown) => {
    const names = id.split(".");
    const last = names.pop()!;
    let holds = differs;
    for (const name of names) holds = (holds[name] ??= {}) as Holder;
    holds[last] ??= value;
  };
  for (const { id } of PARTS) if (valueAt(pipeline, id) !== null) put(id, {});
  for (const { id, kind, default: usual } of ALL) {
    const value = valueAt(pipeline, id);
    const within = PARTS.find((part) => id.startsWith(`${part.id}.`));
    if (kind === "part" || NEVER.has(id) || same(value, usual) || (within && valueAt(pipeline, within.id) === null)) continue;
    put(id, value);
  }
  return `${VERSION}.${lettersOf(new TextEncoder().encode(JSON.stringify(differs)))}`;
}

export const linkTo = (pipeline: Pipeline): string => `${absolute("/p")}#${packed(pipeline)}`;

/** Base64 with the letters that an address may have. */
const lettersOf = (bytes: Uint8Array): string => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

// ---- In ------------------------------------------------------------------ //

const LINK = new RegExp(`^#${VERSION}\\.([A-Za-z0-9_-]+)$`);

/** The pipeline behind the # of an address. Null for anything that is none. */
export function pipelineIn(hash: string): Pipeline | null {
  if (hash.length > MOST) return null;
  const letters = LINK.exec(hash)?.[1];
  if (!letters || hash.endsWith("\n")) return null;
  try {
    const bytes = Uint8Array.from(atob(letters.replaceAll("-", "+").replaceAll("_", "/")), (letter) => letter.charCodeAt(0));
    return fitted(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  } catch {
    return null; // no text, no JSON, or nested too deep to be read
  }
}

/** The site's own pipeline with these settings changed, or null if one of them is none, or cannot be so. */
function fitted(body: unknown): Pipeline | null {
  let pipeline = structuredClone(DEFAULTS);
  const take = (holds: unknown, path: string): boolean => isHolder(holds) && Object.entries(holds).every(([name, value]) => {
    const id = path ? `${path}.${name}` : name;
    if (id === "version") return value === VERSION;
    if (HOLDERS.has(id)) {
      if (!isHolder(value)) return false;
      // A part that is there is on, with what it is by default where nothing else is said.
      if (SETTINGS.has(id)) pipeline = withValue(pipeline, id, Object.fromEntries(ALL.filter((one) => one.id.startsWith(`${id}.`)).map((one) => [one.id.slice(id.length + 1), one.default])));
      return take(value, id);
    }
    const setting = SETTINGS.get(id);
    if (!setting || NEVER.has(id) || !fits(setting, value)) return false;
    pipeline = withValue(pipeline, id, value);
    return true;
  });
  return take(body, "") ? pipeline : null;
}

/** Whether `value` can be chosen there. As src/pipelines/spec.py has it, and a little stricter: nothing is turned into what it is not. */
function fits({ id, kind, can_be_off: canBeOff, least = -Infinity, most = Infinity, longest = Infinity, choices }: Setting, value: unknown): boolean {
  if (value === null) return canBeOff === true;
  switch (kind) {
    case "switch": return typeof value === "boolean";
    case "whole": return Number.isSafeInteger(value) && (value as number) >= least && (value as number) <= most;
    case "number": return typeof value === "number" && Number.isFinite(value) && value >= least && value <= most;
    case "choice": return typeof value === "string" && choices!.includes(value);
    case "list": {
      const known = choices ?? (id === "searching.only.kinds" ? Object.keys(SETTING_WORDS[id].choices!) : null);
      return Array.isArray(value) && value.length <= longest && new Set(value).size === value.length && value.every((one) => isWord(one) && (!known || known.includes(one)));
    }
    case "pairs": return isHolder(value) && Object.keys(value).length <= longest && Object.entries(value).every((pair) => pair.every(isWord));
    case "text": return isText(value, longest) && (id !== "vectors.model" || value !== "");
    case "part": return false;
  }
}

/** A label, a kind or an abbreviation: `_Word` in spec.py. */
const isWord = (value: unknown): value is string => isText(value, 100) && value !== "";
/** Counted in characters, as the server does, and without half ones, which no request can carry. */
const isText = (value: unknown, longest: number): value is string => typeof value === "string" && !/[\ud800-\udfff]/u.test(value) && [...value].length <= longest;
