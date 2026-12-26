/**
 * What the course says of Build and Evaluate, the two rooms of a server with pipelines (`RAG_PIPELINES__ENABLED`). Where a site has
 * them, most of what stands under "On this site" is what happens while nobody chooses otherwise. Where it has none, no page may name
 * them or lead there. So a text that is not true in both cases is written twice, side by side (`either`), and one place decides
 * which is said: `courseFor` in `src/content/course/index.ts` for the chapters, `HAS_ROOMS` for the steps and the glossary.
 *
 * Every page with a step or a term on it reads this file, so it holds nothing more.
 */

/**
 * Whether the site was built together with a server that has the rooms: `next.config.ts` writes it into the pages and into what runs
 * in the browser alike, so no text changes under a reader. False as well where the build does not know its server.
 */
export const HAS_ROOMS = process.env.PIPELINES_AS_BUILT === "yes";

/** Something that a site without the rooms says in one way, and one with them in another. */
export type Either<T> = { readonly withoutRooms: T; readonly withRooms: T };
export const either = <T>(withoutRooms: T, withRooms: T): Either<T> => ({ withoutRooms, withRooms });
/** Words that hold in both cases, and what there is to add where the site has the rooms. */
export const more = (text: string, withRooms: string): Either<string> => either(text, `${text} ${withRooms}`);

/** Something as an author writes it: any part of it can be there for both cases. What names a thing for the code cannot. */
export type Written<T> = Either<T> | (T extends string | number | boolean | undefined ? T
  : T extends readonly (infer One)[] ? readonly Written<One>[]
  : { [Name in keyof T]: Name extends "type" | "id" | "slug" | "of" ? T[Name] : Written<T[Name]> });

/** It as one of the two sites says it. */
export function asSaid<T>(written: Written<T>, rooms: boolean): T {
  const read = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(read);
    if (value === null || typeof value !== "object") return value;
    if ("withRooms" in value) return read((value as Either<unknown>)[rooms ? "withRooms" : "withoutRooms"]);
    return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, read(one)]));
  };
  return read(written) as T;
}

/** The way to a stage of Build, which opens there: "second_reading". */
export const stageHref = (stage: string): string => `/build?stage=${stage}`;
/** The way to a part of Evaluate: "measure", where every metric has its card. */
export const partHref = (part: string): string => `/evaluate#${part}`;

/** Whether an address is one of a room that not every server has. */
export const isOfRooms = (href: string): boolean => /^\/(?:build|evaluate|p)(?:[?#/]|$)/.test(href);

/** Said in every chapter that speaks of a choice in Build, or of a metric in Evaluate. */
export const NOT_YET = "No pipeline from Build has been measured here yet.";
export const NOTHING_EVALUATED = "Nothing has been measured here with Evaluate yet.";
