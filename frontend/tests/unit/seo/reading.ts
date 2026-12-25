/** Reads the Markdown of `lib/seo` back, to hold it against the pages. */

/** The words of a line without its marks: a link is its text, and an escaped sign is the sign. */
export const words = (line: string): string => line
  .replace(/^(?:#+|-|\d+\.) /, "")
  .replace(/\[((?:\\.|[^\]\\])+)\]\([^)]+\)/g, "$1")
  .replace(/(?<!\\)(?:\*+|`)/g, "")
  .replace(/\\(.)/g, "$1");

/** What is left to compare where one side has a line break, a colon or brackets and the other has a column. A point or a comma within a number stays. */
export const bare = (text: string): string => text.replace(/[\s:()|]|[.,](?!\d)/g, "");

/** The lines of a text that are no part of a table. */
export const lines = (markdown: string): string[] => markdown.split("\n").filter((line) => line && !line.startsWith("|"));

/** Each table as its rows of cells, the head first. */
export const tables = (markdown: string): string[][][] => markdown.split("\n\n").filter((block) => block.startsWith("|")).map((block) => block.trim().split("\n")
  .filter((_, i) => i !== 1).map((row) => row.slice(2, -2).split(/(?<!\\) \| /).map(words)));

export const addresses = (text: string): string[] => [...text.matchAll(/https?:\/\/[^\s()<>"`]+/g)].map(([address]) => address.replace(/[.,:;]+$/, ""));

/** The addresses that Markdown links to, whole or not. */
export const linked = (markdown: string): string[] => [...markdown.matchAll(/\]\(([^)]*)\)/g)].map(([, address]) => address);
