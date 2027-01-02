import * as React from "react";
import { quoted, readText, type Piece } from "@/lib/findings/text";
import type { Results, Text } from "@/lib/findings/types";
import type { GlossaryId } from "@/lib/learn/glossary";
import { GlossaryWord } from "@/components/learn/words";

type Facts = Results["facts"];

/** A text of a post, with the numbers it quotes in their places. `marked` puts them on the tint of evidence: for the short answer. */
export function Rich({ text, facts, marked }: { text: Text; facts: Facts; marked?: boolean }) {
  const show = (piece: Piece, i: number): React.ReactNode => {
    if (piece.type === "words") return piece.text;
    if (piece.type === "quote") {
      const said = quoted(facts, piece.name, piece.unit);
      if (typeof facts[piece.name] !== "number") return said;
      // A number stays on one line with its unit.
      return marked ? <mark key={i} className="marked whitespace-nowrap">{said}</mark> : <span key={i} className="whitespace-nowrap">{said}</span>;
    }
    const inside = piece.pieces.map(show);
    // A term explains itself where it stands, as it does everywhere on the site.
    if (piece.type === "term") return <GlossaryWord key={i} of={piece.id as GlossaryId}>{inside}</GlossaryWord>;
    return piece.type === "italics" ? <em key={i}>{inside}</em> : <code key={i} className="rounded bg-sunken px-1.5 py-0.5 font-mono text-[0.88em] [overflow-wrap:anywhere]">{inside}</code>;
  };
  return <>{readText(text).map(show)}</>;
}
