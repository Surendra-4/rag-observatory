"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { formatShare, formatTime } from "@/lib/utils/format";
import { itemOf, useChoice, useWidth } from "./hooks";
import { IndexMark } from "./IndexTag";
import { EDGE, KEY, LEAD, LINE, TYPE, plotOf, type Note } from "./plot";
import { Sentence } from "./Sentence";
import { BEST, bestTrade, describeMeasured, exactOf, type Measured } from "./trade";

/** How tall it is, and how tall where it has less room than `NARROW`, as on a phone. */
const HEIGHT = 400;
const LOW = 340;
const NARROW = 480;
/** For the first drawing, before the page has said how much room there is. */
const USUAL = 720;

/** How far from the middle of a mark it can still be pointed at and pressed. */
const NEAR = 22;

/** The page around the letters of a name, so that no line of the grid runs through them. */
const HALO = "[text-shadow:0_0_2px_rgb(var(--bg)),0_0_2px_rgb(var(--bg)),0_0_3px_rgb(var(--bg)),0_0_3px_rgb(var(--bg)),0_0_4px_rgb(var(--bg))]";

const HINT = "Point at a mark, or press it, to read which index it is.";

/**
 * What each index finds against how long it takes: higher finds more, further left is faster. The exact scan is the point
 * the others are measured against. The best trade is the one the chart is about: it is coral and larger, with how many times
 * as fast it is beside it. The others have their names beside them where there is room, those that lie on one another in one
 * stack. Whichever is left without one, as on a phone, is named in a list under the chart, after its mark: nobody can point
 * there. Each is said in words once it is pointed at or pressed.
 */
export function Scatter({ label, indexes }: {
  /** What the chart is, for people who cannot see it: "Recall against time per question". */
  label: string;
  indexes: readonly Measured[];
}) {
  const [chosen, press] = useChoice();
  const [pointed, setPointed] = React.useState<string | null>(null);
  const [ref, measured] = useWidth();
  const hatch = React.useId();
  const width = measured || USUAL;
  const height = width < NARROW ? LOW : HEIGHT;
  const plot = React.useMemo(() => (indexes.length ? plotOf(indexes, width, height) : null), [indexes, width, height]);
  if (!plot) return <p className="text-fg-muted">Nothing has been measured yet.</p>;

  const { times, recalls, corner, same, lead, points, rest } = plot;
  const [best, exact] = [bestTrade(indexes), exactOf(indexes)];
  const said = (index: Measured) => describeMeasured(index, exact);
  const active = indexes.find((index) => index.id === (pointed ?? chosen));
  const floor = height - EDGE.bottom;
  /** The mark nearest to the pointer. Marks can stand closer together than a finger is wide, so none may have a place of its own that covers its neighbour. */
  const nearest = (event: React.MouseEvent): string | null => {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    const away = ({ x, y }: (typeof points)[number]) => Math.hypot(left + x - event.clientX, top + y - event.clientY);
    const near = points.reduce((a, b) => (away(b) < away(a) ? b : a));
    return away(near) <= NEAR ? near.index.id : null;
  };
  return (
    <figure aria-label={label} className="max-w-3xl">
      <p aria-hidden="true" className="text-[0.8125rem] font-medium text-fg-muted">Recall, the share of the true nearest it finds</p>
      <div
        ref={ref} className={cn("relative", !measured && "overflow-hidden", pointed && "cursor-pointer")} style={{ height }}
        onPointerMove={(event) => setPointed(nearest(event))} onPointerLeave={() => setPointed(null)} onFocus={(event) => setPointed(itemOf(event))} onBlur={() => setPointed(null)}
        // The keyboard presses the button of a mark, and that says itself which one it is.
        onClick={(event) => { const id = itemOf(event) ?? nearest(event); if (id) press(id); }}
      >
        <svg aria-hidden="true" width={width} height={height} fontSize={TYPE} fill="rgb(var(--fg-muted))" className="absolute inset-0 tabular-nums">
          {same && (
            <>
              <Hatch id={hatch} />
              <rect data-same x={same.x} y={EDGE.top} width={same.width} height={floor - EDGE.top} fill={`url(#${hatch})`} />
            </>
          )}
          {recalls.map(({ value, at }) => (
            <React.Fragment key={value}>
              {at < floor && <path d={`M${EDGE.left} ${at}H${width - EDGE.right}`} stroke="rgb(var(--border))" />}
              <text x={EDGE.left - 16} y={at} textAnchor="end" dominantBaseline="central">{formatShare(value)}</text>
            </React.Fragment>
          ))}
          <path d={`M${EDGE.left} ${floor}H${width - EDGE.right}${times.map(({ at }) => `M${at} ${floor}v5`).join("")}`} stroke="rgb(var(--border-strong))" />
          {times.map(({ value, at }) => <text key={value} x={at} y={height - 6} textAnchor="middle">{formatTime(value)}</text>)}
          {corner && (
            <>
              <path d={`M${corner.area.x} ${corner.area.y + corner.area.height}h${corner.area.width}V${corner.area.y}`} fill="none" stroke="rgb(var(--border-strong))" strokeDasharray="2 3" />
              {corner.at && (
                <text x={corner.at.x} y={corner.at.y + LINE / 2} dominantBaseline="central" fontSize={TYPE + 1.5} stroke="rgb(var(--bg))" strokeWidth={4} strokeLinejoin="round" paintOrder="stroke" className="font-display italic">
                  {corner.words.map((line, i) => <tspan key={line} x={corner.at?.x} dy={i && LINE}>{line}</tspan>)}
                </text>
              )}
            </>
          )}
          {points.map(({ index, name }) => name?.tie && <path key={index.id} d={`M${name.tie[0].x} ${name.tie[0].y}L${name.tie[1].x} ${name.tie[1].y}`} stroke="rgb(var(--border-strong))" />)}
        </svg>
        {/* The names are drawn beside the buttons and not inside them. A button is its mark, and says the whole of it by itself:
            the names written at it, which in a stack are those of other marks too, are for the eye. */}
        {points.map(({ index, x, y, name, note }) => (
          <React.Fragment key={index.id}>
            <button
              type="button" aria-label={`${said(index)}${index === best ? ` ${BEST}.` : ""}`} aria-pressed={index.id === chosen} data-item={index.id}
              className={cn("group pointer-events-none absolute -ml-4 -mt-4 grid h-8 w-8 place-items-center rounded-full focus-visible:outline-none", index.id === active?.id && "z-10")} style={{ left: x, top: y }}
            >
              <span className={cn("absolute rounded-full border-[1.5px] transition-colors duration-150 group-focus-visible:border-2 group-focus-visible:border-accent", index === best ? "-inset-0.5" : "inset-0.5", index.id === chosen ? "border-fg" : index.id === pointed ? "border-border-strong" : "border-transparent")} />
              <IndexMark kind={index.kind} focus={index === best} ring className={index === best ? "text-[25px]" : "text-[19px]"} />
            </button>
            {name && (
              <span
                aria-hidden="true" data-name
                className={cn("pointer-events-none absolute font-semibold", HALO, name.stack.length || name.x >= x ? "text-left" : name.x + name.width <= x ? "text-right" : "text-center", index.id === active?.id && "z-10")}
                style={{ left: name.x, top: name.y, width: name.width, paddingLeft: name.stack.length ? KEY : undefined, fontSize: TYPE, lineHeight: `${LINE}px` }}
              >
                {index === best && lead && <Lead times={lead} />}
                <span className="relative block">
                  {name.stack.length > 0 && <Key index={index} focus={index === best} />}
                  <bdi className={name.lines === 1 ? "block truncate" : "line-clamp-2 break-words text-balance"}>{name.text}</bdi>
                </span>
                {index === best && <span className="block whitespace-nowrap text-accent-text">{BEST}</span>}
                {name.stack.map((other) => (
                  <span key={other.index.id} className={cn("relative block whitespace-nowrap font-medium", other.index.id === active?.id ? "text-fg" : "text-fg-muted")}>
                    <Key index={other.index} /><bdi>{other.text}</bdi>
                  </span>
                ))}
              </span>
            )}
            {note && (
              <span
                aria-hidden="true"
                className={cn("pointer-events-none absolute truncate font-medium", HALO, SIDE[note.side], index.id === active?.id ? "z-10 text-fg" : "text-fg-muted")}
                style={{ left: note.x, top: note.y, width: note.width, fontSize: TYPE, lineHeight: `${LINE}px` }}
              >
                {note.text}
              </span>
            )}
          </React.Fragment>
        ))}
      </div>
      <p aria-hidden="true" className="mt-1 text-right text-[0.8125rem] font-medium text-fg-muted">Time per question{plot.log && ", on a logarithmic scale"}</p>
      <div aria-hidden="true" className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-1 text-[0.8125rem] font-medium text-fg-muted empty:hidden">
        {corner && !corner.at && (
          <p className="flex items-center gap-2"><span className="h-3 w-5 shrink-0 border-b border-r border-dashed border-border-strong" />{corner.words}</p>
        )}
        {same && (
          <p className="flex items-center gap-2">
            <svg width={20} height={12} className="shrink-0"><rect x={0.5} y={0.5} width={19} height={11} fill={`url(#${hatch})`} stroke="rgb(var(--border))" /></svg>About as fast as the exact scan
          </p>
        )}
      </div>
      {rest.length > 0 && (
        <div aria-hidden="true" className="mt-3 text-[0.8125rem] font-medium leading-5 text-fg-muted">
          <p>{rest.length > 1 ? "The other marks, from left to right:" : "The other mark:"}</p>
          <ul className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
            {rest.map(({ index, text }) => (
              <li key={index.id} className={cn("flex min-w-0 items-start gap-2", index.id === active?.id && "text-fg")}>
                <IndexMark kind={index.kind} focus={false} className="mt-1 text-[12px]" /><bdi className="min-w-0 break-words">{text}</bdi>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Sentence all={indexes.map(said)}>{active ? said(active) : HINT}</Sentence>
    </figure>
  );
}

const SIDE: Readonly<Record<Note["side"], string>> = { right: "text-left", left: "text-right", under: "text-center", over: "text-center" };

/** The mark of a name in a stack: of marks that lie on one another, it says which is which. */
const Key = ({ index, focus = false }: { index: Measured; focus?: boolean }) => (
  <span data-key className="absolute top-0 flex h-[1lh] items-center text-[12px]" style={{ left: -KEY, lineHeight: `${LINE}px` }}><IndexMark kind={index.kind} focus={focus} /></span>
);

/** The one number that matters. It is also in the words of the mark, so it is not read out twice. */
const Lead = ({ times }: { times: string }) => (
  <span className="block whitespace-nowrap text-accent-text" style={{ lineHeight: `${LEAD.line}px` }}>
    <span className="font-display font-normal tracking-[-0.01em]" style={{ fontSize: LEAD.size }}>{times}</span> {LEAD.words}
  </span>
);

/** Fine slanting lines, as an engraver shades a ground. */
const Hatch = ({ id }: { id: string }) => (
  <defs>
    <pattern id={id} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V6" stroke="rgb(var(--border-strong) / 0.4)" /></pattern>
  </defs>
);
