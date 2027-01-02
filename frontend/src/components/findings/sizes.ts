/** How the text of a paper is set, from the largest: the question, the result, the titles of its parts, the text and what is said about a figure. */

export const QUESTION = "break-words font-display text-[2.25rem] leading-[1.1] tracking-[-0.015em] sm:text-[2.875rem] sm:leading-[1.07]";
export const RESULT = "text-balance font-display text-[1.375rem] leading-[1.42] sm:text-[1.625rem] sm:leading-[1.4]";
export const TITLE = "font-display text-[1.625rem] leading-[1.15] tracking-[-0.01em] sm:text-[1.875rem]";
/** The titles of what comes after the paper itself. */
export const SMALL_TITLE = "font-display text-[1.375rem] leading-tight tracking-[-0.005em]";
/** The question of a post where it is listed. The whole of its place leads to the post. */
export const LISTED = "group decoration-accent decoration-1 underline-offset-[6px] before:absolute before:inset-0 before:rounded hover:underline focus-visible:outline-none focus-visible:before:outline focus-visible:before:outline-2 focus-visible:before:outline-accent";
/** What an author sets in italics stands upright in it. */
export const CAPTION = "max-w-[var(--measure)] font-display text-[1.0625rem] italic leading-normal text-fg-muted [&_em]:not-italic";

/** A table of a few columns is no wider than it needs to be: over the whole page its numbers would lie far apart. */
export const tableWidth = (columns: number): string => `${columns * 12}rem`;
