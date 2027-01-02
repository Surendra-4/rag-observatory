import * as React from "react";
import { Word } from "@/components/ui/Term";
import type { GlossaryId } from "@/lib/learn/glossary";
import { termOf } from "@/lib/learn/terms";
import { plural } from "@/lib/utils/format";

/**
 * The words somebody new to search may not know, each with how it stands in a text. The first time one stands in the
 * running words of a screen, it can be pressed for what it means. In a heading or a link it is left alone.
 */
export const NEW_WORDS = {
  chunk: /\bpassages?\b/i,
  embedding: /\bembeddings?\b/i,
  // Small letters only: "Indexes" with a capital is the room of that name.
  "vector-index": /\bindex(es)?\b/,
  bm25: /\bBM25\b/,
  reranker: /\brerank(er|ers|ing|ed)?\b/i,
  "top-k": /\btop[ -]k\b/i,
} as const satisfies Partial<Record<GlossaryId, RegExp>>;

export type NewWord = keyof typeof NEW_WORDS;
export const ALL_WORDS = Object.keys(NEW_WORDS) as NewWord[];

/** What pressing a usual term shows, where it is one of the new words: for a `TermPill` or a step that has only the word. */
export function explanationFor(term: string) {
  const id = ALL_WORDS.find((one) => NEW_WORDS[one].test(term));
  return id && termOf(id).explanation;
}

/** A word of the glossary where it stands in a sentence. */
export function GlossaryWord({ of, children }: { of: GlossaryId; children: React.ReactNode }) {
  return <Word {...termOf(of)}>{children}</Word>;
}

/** What a text marks up already: links and terms, quoted numbers, code, italics. Nothing is marked inside those. */
const MARKED = /(\[[^\]]*\]\([^)]*\)|\{[^{}]*\}|`[^`]*`|\*[^*]+\*)/;

/**
 * For the texts of one screen, given in the order they are read: each comes back with `mark` around the first place of
 * every new word that none before it had. A word that a text marks as a term of the glossary already counts as met.
 */
export function firstWords(mark: (words: string, id: NewWord) => string): (text: string) => string {
  const waiting = new Set(ALL_WORDS);
  return (text) => text.split(MARKED).map((part, i) => {
    if (i % 2) {
      for (const id of waiting) if (new RegExp(`\\]\\((learn:)?${id}\\)$`).test(part)) waiting.delete(id);
      return part;
    }
    const found = [...waiting].flatMap((id) => {
      const place = NEW_WORDS[id].exec(part);
      return place ? [{ id, at: place.index, words: place[0] }] : [];
    }).sort((a, b) => a.at - b.at);
    let marked = "", from = 0;
    for (const { id, at, words } of found) {
      if (at < from) continue;
      waiting.delete(id);
      marked += part.slice(from, at) + mark(words, id);
      from = at + words.length;
    }
    return marked + part.slice(from);
  }).join("");
}

/** A sentence in which the first of each of these words explains itself. */
export function Helped({ text, words }: { text: string; words: readonly NewWord[] }) {
  const found = words.flatMap((id) => {
    const place = NEW_WORDS[id].exec(text);
    return place ? [{ id, at: place.index, said: place[0] }] : [];
  }).sort((a, b) => a.at - b.at);
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (const { id, at, said } of found) {
    parts.push(text.slice(from, at), <GlossaryWord key={id} of={id}>{said}</GlossaryWord>);
    from = at + said.length;
  }
  parts.push(text.slice(from));
  return <>{parts}</>;
}

/** "23 passages", with the word explaining itself: for where a screen says it first. */
export function Passages({ n }: { n: number }) {
  const said = plural(n, "passage");
  const at = said.lastIndexOf(" ") + 1;
  return <>{said.slice(0, at)}<GlossaryWord of="chunk">{said.slice(at)}</GlossaryWord></>;
}
