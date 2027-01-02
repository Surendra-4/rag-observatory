import * as React from "react";
import Link from "next/link";
import type { Piece } from "@/lib/findings/text";
import { FACTS, readSaid, say, type Said, type Text } from "@/lib/learn/course";
import type { GlossaryId } from "@/lib/learn/glossary";
import { isOfRooms } from "@/lib/learn/rooms";
import { GlossaryWord } from "../words";

function show(piece: Said | Piece, i: number): React.ReactNode {
  switch (piece.type) {
    case "words": return piece.text;
    // A number stays on one line with its unit.
    case "quote": return typeof FACTS[piece.name] === "number" ? <span key={i} className="whitespace-nowrap">{say(piece.name, piece.unit)}</span> : say(piece.name);
    case "italics": return <em key={i}>{piece.pieces.map(show)}</em>;
    case "code": return <code key={i} className="rounded bg-sunken px-1.5 py-0.5 font-mono text-[0.88em] [overflow-wrap:anywhere]">{piece.pieces.map(show)}</code>;
    case "link": {
      const inside = piece.pieces.map(show);
      // The first place of a new word on the page, marked by `withWords`.
      if (piece.href.startsWith("help:")) return <GlossaryWord key={i} of={piece.href.slice("help:".length) as GlossaryId}>{inside}</GlossaryWord>;
      // A chapter leads to a room from many places, each time by another address. Nothing of the rooms is fetched before somebody goes there.
      return piece.href.startsWith("/") ? <Link key={i} href={piece.href} prefetch={isOfRooms(piece.href) ? false : undefined} className="link">{inside}</Link> : <a key={i} href={piece.href} className="link">{inside}</a>;
    }
  }
}

/** A text of a chapter, with the numbers it quotes in their places and its links. */
export const Say = ({ text }: { text: Text }) => <>{readSaid(text).map(show)}</>;
