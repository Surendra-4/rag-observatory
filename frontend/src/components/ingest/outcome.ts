import type { IngestionResponse } from "@/lib/api";
import { plural } from "@/lib/utils/format";
import { notCleaned } from "@/lib/utils/notCleaned";

/** What was added, in one sentence. Null where all of it was in the library already: that is said of each file, with the one that holds its text. */
export function added({ successes, chunks, already_here: copies = [] }: IngestionResponse): string | null {
  if (!successes.length) return "Nothing was added.";
  if (copies.length >= successes.length) return null;
  if (!chunks) return "No new text was found, so nothing changed.";
  return `Added ${plural(successes.length - copies.length, "file")}, ${plural(chunks, "passage")}.`;
}

/** "1 file wasn’t added": it could not be read, or there was no room for it. */
export const notAdded = (files: number): string => `${plural(files, "file")} ${files === 1 ? "wasn’t" : "weren’t"} added`;

/** "1 file was added, but not whole": some of it could not be read. */
export const notWhole = (files: number): string => `${plural(files, "file")} ${files === 1 ? "was" : "were"} added, but not whole`;

/** The server names a file by where it lay while it was read. */
export const fileAt = (path: string): string => path.split(/[\\/]/).pop() ?? path;

/** What the program that read a file said of it, in its own words. The server tells the admin only. */
export const saidOf = ({ technical = [] }: IngestionResponse, path: string): string | undefined => technical.find((file) => file.path === path)?.reason;

/** What a library that was emptied first may have left on the server, where it did. */
export const leftBehind = ({ not_cleaned: left = 0 }: IngestionResponse): string | null => (left > 0 ? `The old library was replaced. ${notCleaned(left, "its")}` : null);

/** What had to go for it, and why, where a file was in the library before. Not for a library that was emptied first. */
export function replaced({ successes, chunks, chunks_replaced: older }: IngestionResponse): string | null {
  if (!older) return null;
  const them = successes.length === 1 ? "the file is" : "files that were here already are";
  return `${chunks === 1 ? "It takes" : "They take"} the place of ${plural(older, "older one")}, because ${them} now cut differently.`;
}
