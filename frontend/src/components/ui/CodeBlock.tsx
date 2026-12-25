"use client";

import * as React from "react";
import { plural } from "@/lib/utils/format";
import { Button } from "./Button";
import { AlertIcon, CheckIcon, CopyIcon } from "./icons";
import { Swap } from "./Swap";

/** Copies `text` and says whether that worked. */
export function CopyButton({ text }: { text: string }) {
  const [state, setState] = React.useState<"ready" | "copied" | "failed">("ready");
  const timer = React.useRef<number>(undefined);
  React.useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    // Without permission, or without https, there is no clipboard.
    const worked = await Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => true, () => false);
    setState(worked ? "copied" : "failed");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("ready"), 2500);
  };
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => void copy()}>
        <Swap show={state} labels={{ ready: <><CopyIcon />Copy</>, copied: <><CheckIcon className="text-success" />Copied</>, failed: <><AlertIcon className="text-danger" />Not copied</> }} />
      </Button>
      <span role="status" className="sr-only">{state === "copied" ? "Copied." : state === "failed" ? "It could not be copied. Select the text and copy it yourself." : ""}</span>
    </>
  );
}

/** A stretch of the text, as places in the string: from `start` up to but not including `end`. */
export interface TextRange {
  start: number;
  end: number;
}

/** Blank lines, with the breaks around them. A mark there would be a sliver beside nothing. */
const BLANK = /(^\s*\n|\n\s*\n|\n\s*$)/;

/** The text cut at the ranges. Ranges that overlap are one, and what lies outside the text is left out. */
function pieces(text: string, ranges: readonly TextRange[]): Array<{ text: string; marked: boolean }> {
  const out: Array<{ text: string; marked: boolean }> = [];
  let at = 0;
  for (const { start, end } of [...ranges].sort((a, b) => a.start - b.start)) {
    const from = Math.max(at, start);
    const to = Math.min(text.length, end);
    if (to <= from) continue;
    const joins = from === at && out.at(-1)?.marked;
    if (from > at) out.push({ text: text.slice(at, from), marked: false });
    if (joins) out[out.length - 1].text += text.slice(from, to);
    else out.push({ text: text.slice(from, to), marked: true });
    at = to;
  }
  if (at < text.length) out.push({ text: text.slice(at), marked: false });
  // Split like this, every second part is what lay between two others.
  return out.flatMap((piece) => (piece.marked ? piece.text.split(BLANK).map((part, i) => ({ text: part, marked: i % 2 === 0 })) : [piece])).filter((piece) => piece.text);
}

/**
 * Text exactly as a machine reads or writes it: a prompt, a reply, settings. It wraps, and shows its first
 * `lines` until someone asks for all of it. `marks` are stretches of evidence, on their tint: the passages in a prompt.
 */
export function CodeBlock({ label, text, marks = [], lines = 14 }: {
  /** What it is: "The prompt". */
  label: string;
  text: string;
  marks?: readonly TextRange[];
  /** Lines in sight at first. */
  lines?: number;
}) {
  const id = React.useId();
  const box = React.useRef<HTMLPreElement>(null);
  const [whole, setWhole] = React.useState(false);
  const [long, setLong] = React.useState(false);
  React.useLayoutEffect(() => {
    const pre = box.current;
    if (!pre || whole) return;
    const measure = () => setLong(pre.scrollHeight > pre.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pre);
    return () => observer.disconnect();
  }, [text, lines, whole]);
  const toggle = () => {
    setWhole(!whole);
    // Folded away again, a long text would leave the reader far below it.
    if (whole) window.requestAnimationFrame(() => box.current?.scrollIntoView?.({ block: "nearest" }));
  };
  return (
    <div className="overflow-hidden rounded border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pb-2 pt-4 sm:px-6">
        <p className="text-sm"><span className="font-semibold">{label}</span> <span className="ms-1 text-fg-muted">{plural(text.length, "character")}</span></p>
        <CopyButton text={text} />
      </div>
      {/* Each line runs in its own direction: a prompt may hold passages in several languages. */}
      <pre
        ref={box} id={id} style={{ maxHeight: whole ? undefined : `${lines * 1.5}rem` }}
        className="overflow-hidden whitespace-pre-wrap break-words px-4 font-mono sm:px-6 text-sm leading-6 [unicode-bidi:plaintext]"
      >
        {pieces(text, marks).map((piece, i) => piece.marked ? <mark key={i} className="marked">{piece.text}</mark> : <React.Fragment key={i}>{piece.text}</React.Fragment>)}
      </pre>
      {long
        // As "Show more" under a source: both unfold a text.
        ? <button type="button" aria-expanded={whole} aria-controls={id} onClick={toggle} className="link relative mx-4 my-4 rounded text-sm before:absolute before:-inset-x-3 before:-inset-y-3 sm:mx-6">{whole ? "Show less" : "Show all"}</button>
        : <div className="h-4" />}
    </div>
  );
}
