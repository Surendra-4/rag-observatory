import { GLOSSARY, type GlossaryId } from "./glossary";

/** The way to a place on the page "How it works", from any page. A term is there under its own id. */
export const learnHref = (anchor: string): string => `/learn#${anchor}`;

/**
 * An entry of the glossary as the kit's `Term`, `TermPill` and `ThreadStep` take it: `<Term {...termOf("bm25")} />`.
 * Where it stands beside another name than the glossary's, that name goes last: `<TermPill {...termOf("embedding")} name={name} />`.
 */
export function termOf(id: GlossaryId): { name: string; term: string; explanation: { text: string; more: string } } {
  const { name, term, short, definition } = GLOSSARY[id];
  return { name, term: short ?? term, explanation: { text: definition, more: learnHref(id) } };
}
