/** What the sections of the home page share. */

/** The title of a section. Castoro has one weight: size and space make it a title. */
export const TITLE = "font-display text-[2.125rem] leading-[1.06] tracking-[-0.018em] sm:text-[2.875rem]";

/** The one or two sentences under a title. */
export const SAY = "text-[1.0625rem] leading-[1.55] text-fg-muted";

/** A section as a page of a book: its title at the left, and what it is about at the right. In one column where the engraving is cropped, too. */
export const SPREAD = "grid grid-cols-[minmax(0,1fr)] gap-y-8 min-[56.3125rem]:grid-cols-[20.625rem_minmax(0,1fr)] min-[56.3125rem]:gap-x-14 xl:gap-x-20";

/** A quiet link that stands by itself, such as the one under a title. */
export const QUIET = "link inline-flex min-h-11 items-center rounded font-semibold underline-offset-[6px]";

/** A quiet line that opens something, with an arrow after it that turns. */
export const OPENS = "inline-flex min-h-11 items-center gap-2 rounded text-start text-[0.9375rem] font-semibold text-accent-text decoration-1 underline-offset-4 hover:underline";
