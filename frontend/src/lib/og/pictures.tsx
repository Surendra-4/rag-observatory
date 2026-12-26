import type { ReactNode } from "react";
import { dayInWords } from "@/lib/findings/posts";
import { firstSentence, plainText, quoted, readText, type Piece } from "@/lib/findings/text";
import type { Post } from "@/lib/findings/types";
import { SITE_NAME } from "@/lib/site";
import { PostChart } from "./chart";
import { observatory, type Drawing } from "./engraving";
import { INKS, SIZE, SQUARE_FROM } from "./paper";

/** At the left and the right. */
const MARGIN = 64;
const ACROSS = SIZE.width - 2 * MARGIN;
/** The column that no app cuts away. */
const COLUMN = { left: SQUARE_FROM + 23, width: SIZE.height - 2 * 23 };

function Sheet({ children }: { children: ReactNode }) {
  return <div style={{ display: "flex", position: "relative", width: "100%", height: "100%", background: INKS.bg, color: INKS.fg, fontFamily: "Hanken Grotesk" }}>{children}</div>;
}

/** The crest of components/brand/Logo.tsx. */
function Crest({ height }: { height: number }) {
  return (
    <svg viewBox="0 0 34 40" width={(height * 34) / 40} height={height}>
      <path d="M1 1H33V21C33 30 26 35.5 17 39 8 35.5 1 30 1 21Z" fill={INKS.accent} />
      <path d="M6.6 23.2A10.4 10.4 0 0 1 11.2 14.6L16.2 23.2ZM15 12.9A10.4 10.4 0 0 1 27.4 23.2H20.9Z" fill={INKS["accent-fg"]} />
      <path d="M6.6 25.4H27.4V27.4H6.6Z" fill={INKS["accent-fg"]} />
      <path d="M10.6 3.6l1.5 3.5 3.5 1.5-3.5 1.5-1.5 3.5-1.5-3.5-3.5-1.5 3.5-1.5z" fill={INKS.marker} />
    </svg>
  );
}

/** The site's own rule, a thick line over a fine one. */
const DoubleRule = () => (
  <div style={{ width: ACROSS, height: 6, display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
    <div style={{ height: 3, background: INKS.accent }} />
    <div style={{ height: 1, background: INKS.accent }} />
  </div>
);

/** The foot of a title page: who printed it. */
function Imprint({ room, ruled = true, crest = true }: { room?: string; ruled?: boolean; crest?: boolean }) {
  return (
    <div style={{ position: "absolute", left: MARGIN, bottom: 26, width: ACROSS, display: "flex", flexDirection: "column", alignItems: "center" }}>
      {ruled && <DoubleRule />}
      <div style={{ display: "flex", alignItems: "center", height: 42, marginTop: 18, fontFamily: "Castoro", fontSize: 28, lineHeight: 1, letterSpacing: "-0.005em" }}>
        {crest && <div style={{ display: "flex", marginRight: 16 }}><Crest height={42} /></div>}
        <div>{room ? `${room} · ${SITE_NAME}` : SITE_NAME}</div>
      </div>
    </div>
  );
}

export function HomePicture() {
  const { src, width, height } = observatory();
  const tall = (ACROSS * height) / width;
  return (
    <Sheet>
      <img src={src} width={ACROSS} height={tall} style={{ position: "absolute", left: MARGIN, top: 24 }} />
      <div style={{ position: "absolute", left: 0, top: 24 + tall + 26, width: SIZE.width, display: "flex", flexDirection: "column", alignItems: "center", fontFamily: "Castoro", fontSize: 80, lineHeight: 1, letterSpacing: "-0.022em" }}>
        <div>Learn how AI</div>
        <div>finds its answers.</div>
      </div>
      <Imprint ruled={false} />
    </Sheet>
  );
}

/** The title page of a room: its plate, its title, its sentence. A page without a plate has the crest in its place. A `long` title, as of a chapter, is set smaller. */
export function RoomPicture({ title, sentence, plate, long }: { title: string; sentence: string; plate?: Drawing; long?: boolean }) {
  const tall = long ? 176 : 264;
  return (
    <Sheet>
      <div style={{ position: "absolute", left: COLUMN.left, top: 28, width: COLUMN.width, height: 490, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
        {plate ? <img src={plate.src} width={(tall * plate.width) / plate.height} height={tall} /> : <Crest height={170} />}
        <div style={{ marginTop: plate ? 20 : 44, fontFamily: "Castoro", fontSize: long ? 58 : 92, lineHeight: long ? 1.1 : 1, letterSpacing: "-0.015em", textAlign: "center", textWrap: "balance" }}>{title}</div>
        <div style={{ marginTop: 20, fontSize: long ? 26 : 29, lineHeight: 1.4, color: INKS["fg-muted"], textAlign: "center", textWrap: "balance" }}>{sentence}</div>
      </div>
      <Imprint crest={!!plate} />
    </Sheet>
  );
}

type Said = { text: string; marked?: boolean };

/** A text as the words to set, each with what touches it: a number of the results is one word with its unit, as on the page. */
function wordsOf(text: string, facts: Post["results"]["facts"]): Said[][] {
  const flat = (pieces: readonly Piece[]): Said[] =>
    pieces.flatMap((piece): Said[] => (piece.type === "words" ? [{ text: piece.text }] : piece.type === "quote" ? [{ text: quoted(facts, piece.name, piece.unit), marked: typeof facts[piece.name] === "number" }] : flat(piece.pieces)));
  const words: Said[][] = [[]];
  for (const said of flat(readText(text))) {
    if (said.marked) words[words.length - 1].push(said);
    else said.text.split(/\s+/).forEach((part, i) => {
      if (i) words.push([]);
      if (part) words[words.length - 1].push({ text: part });
    });
  }
  return words.filter((word) => word.length);
}

/** The question as large as its length allows: at 300 pixels wide, as a chat shows it, it can still be read. */
const titleSize = (title: string): number => (title.length <= 36 ? 68 : title.length <= 60 ? 63 : 57);

/** A finding as its page opens: the question, the result with its number, and in the margins its day and its chart. */
export function PostPicture({ post }: { post: Post }) {
  const { title: question, answer, date, results: { facts } } = post;
  const title = plainText(question, facts);
  const result = firstSentence(answer);
  const said = plainText(result, facts).length;
  return (
    <Sheet>
      <div style={{ position: "absolute", left: MARGIN, top: 16, width: ACROSS, height: 516, display: "flex", alignItems: "center" }}>
        <div style={{ display: "flex", width: "100%", alignItems: "flex-start" }}>
          <div style={{ marginTop: 14, width: COLUMN.left - MARGIN, fontSize: 21, lineHeight: 1.4, color: INKS["fg-muted"] }}>{dayInWords(date)}</div>
          <div style={{ width: COLUMN.width, display: "flex", flexDirection: "column" }}>
            <div style={{ fontFamily: "Castoro", fontSize: titleSize(title), lineHeight: 1.05, letterSpacing: "-0.015em", textWrap: "balance" }}>{title}</div>
            <div style={{ display: "flex", flexWrap: "wrap", marginTop: 26, fontFamily: "Castoro", fontSize: said > 120 ? 27 : 33, lineHeight: 1.38 }}>
              {wordsOf(result, facts).map((word, i) => (
                <div key={i} style={{ display: "flex", marginRight: "0.21em" }}>
                  {word.map(({ text, marked }, k) => <div key={k} style={marked ? { background: INKS.marker, borderRadius: 4, padding: "0 4px", margin: "0 -1px" } : {}}>{text}</div>)}
                </div>
              ))}
            </div>
          </div>
          <div style={{ display: "flex", marginTop: 12, marginLeft: "auto" }}><PostChart post={post} /></div>
        </div>
      </div>
      <Imprint room="Findings" />
    </Sheet>
  );
}
