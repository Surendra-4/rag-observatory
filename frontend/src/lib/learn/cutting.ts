/** The four ways of cutting that need no model, in their plainest form and without overlap, for the drawing in the chapter on cutting. */

/** Made up for the drawing: a lease in three short parts, each under its heading. */
export const LEASE = `Rent

The rent is due on the first of each month. It includes water, but not heating.

Pets

Pets are welcome. Dogs must be kept on a lead in the yard. New pets must be announced to the landlord in writing.

Term

It ends after two years, unless one side objects.`;

export const SIZE = 120;

const PARAGRAPHS = LEASE.split("\n\n");

/** Puts pieces together, in their order, for as long as they fit. */
function filled(pieces: readonly string[], between: string): string[] {
  const passages: string[] = [];
  for (const piece of pieces) {
    const last = passages.at(-1);
    if (last !== undefined && (last + between + piece).length <= SIZE) passages[passages.length - 1] = last + between + piece;
    else passages.push(piece);
  }
  return passages;
}

const byLength = (): string[] => PARAGRAPHS.join(" ").match(new RegExp(`.{1,${SIZE}}`, "g"))!;
/** A heading has no full stop, so it goes with the sentence after it. */
const bySentences = (): string[] => filled(PARAGRAPHS.join(" ").split(/(?<=[.!?]) /), " ");
/** No paragraph here is longer than a passage, so none has to be cut at a smaller break. */
const byBreaks = (): string[] => filled(PARAGRAPHS, "\n");
const byHeadings = (): string[] => PARAGRAPHS.flatMap((heading, i) => (i % 2 ? [] : [`${heading}\n${PARAGRAPHS[i + 1]}`]));

export const FOUR_CUTS: readonly { name: string; passages: readonly string[] }[] = [
  { name: "By length", passages: byLength() },
  { name: "Whole sentences", passages: bySentences() },
  { name: "At the largest break", passages: byBreaks() },
  { name: "By headings", passages: byHeadings() },
];
