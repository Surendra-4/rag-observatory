import * as React from "react";
import Link from "next/link";
import { quoted, readText, type Piece } from "@/lib/findings/text";
import type { Results, Text } from "@/lib/findings/types";
import { learnHref } from "@/lib/learn/terms";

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
    // As quiet as a term is everywhere on the site: a paragraph can have several. The guide is long, so it is fetched only for whoever goes there.
    if (piece.type === "term") return <Link key={i} href={learnHref(piece.id)} prefetch={false} className="rounded-[2px] underline decoration-border-strong decoration-dotted hover:text-accent-text hover:decoration-accent">{inside}</Link>;
    return piece.type === "italics" ? <em key={i}>{inside}</em> : <code key={i} className="rounded bg-sunken px-1.5 py-0.5 font-mono text-[0.88em] [overflow-wrap:anywhere]">{inside}</code>;
  };
  return <>{readText(text).map(show)}</>;
}
