"use client";

import * as React from "react";
import type { Box } from "@/components/charts/labels";
import { CloseIcon, MinusIcon, PlusIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/cn";
import { useGrowth, useHint, useSeen, useSize } from "./hooks";
import { TargetIcon, WholeIcon } from "./icons";
import type { Mark } from "./marks";
import { Overlay, type MapQuestion, type MarkedDot, type Way } from "./Overlay";
import type { Picture } from "./paint";
import { useGestures } from "./useGestures";
import { SPARE, usePainting } from "./usePainting";
import { usePalette, type Palette } from "./usePalette";
import { useView } from "./useView";
import { boundsOf, cardBeside, centreSize, CLEAR, dotAt, dotRadius, dotTowards, frameFor, MAX_ZOOM, NUMBER, pileAt, placeMarks, toMap, toScreen, transformOf, WIDE, type Direction, type Point } from "./view";

/** The dot being looked at, and what brought it up. */
export type Pointed = { id: number; by: "pointer" | "keys" | "list" };

const ARROWS: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
/** A map that starts close up shows the question and this many of what was found, the first ones. One far away would leave the others on a heap. */
const NEAREST = 5;
/** No centre of a cell further from a dot than this can be in its way, nor in that of its number. */
const NEAR = 60;

/** The map itself: draws, moves, and says what is being pointed at. */
export function MapSurface({ points, reachable, question, marks, closeUp, way, ties, makePicture, shape, pointed, selected, onPoint, onSelect, card, label, describedBy, children, className }: {
  points: Float32Array;
  /** The dots that can be pointed at: a filter takes the others out. */
  reachable: Int32Array;
  question: MapQuestion | null;
  marks: Mark[];
  /** Start with the question and the nearest of the marks filling the map. */
  closeUp: boolean;
  way: Way | null;
  /** Nodes the one being pointed at is linked to. */
  ties: number[] | null;
  makePicture: (palette: Palette) => Picture;
  /** What kind of thing is drawn: the files, or an index of some kind. When it changes, its lines grow in. */
  shape: string;
  pointed: Pointed | null;
  selected: number | null;
  onPoint: (pointed: Pointed | null) => void;
  onSelect: (id: number | null) => void;
  card: (id: number) => React.ReactNode;
  label: string;
  describedBy: string;
  /** One more control, in the top left corner. */
  children?: React.ReactNode;
  className?: string;
}) {
  const element = React.useRef<HTMLDivElement>(null);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const { size, density } = useSize(element);
  const seen = useSeen(element);
  const palette = usePalette(element);
  const [hint, say] = useHint();
  const [helped, setHelped] = React.useState(false); // the keys are shown until one of them is used
  const helpId = React.useId();

  const [askedX, askedY] = [question?.x, question?.y]; // the question may be a new object each time, at the same place
  const bounds = React.useMemo(() => boundsOf(points, askedX === undefined || askedY === undefined ? null : { x: askedX, y: askedY }), [points, askedX, askedY]);
  const narrow = size.width < WIDE;
  const frame = React.useMemo(() => frameFor(size, bounds, { x: 30, y: narrow ? CLEAR : 30 }), [size, bounds, narrow]);
  const around = React.useMemo(
    () => (closeUp && askedX !== undefined && askedY !== undefined ? [{ x: askedX, y: askedY }, ...marks.slice(0, NEAREST).map(({ id }) => ({ x: points[2 * id], y: points[2 * id + 1] }))] : null),
    [closeUp, askedX, askedY, marks, points],
  );
  const { view, atHome, move, zoom, step, reset, begin, close, bring } = useView(frame, around);
  const transform = transformOf(view, frame);
  const grown = useGrowth(shape);
  const lifted = React.useMemo(() => new Set(marks.map(({ id }) => id)), [marks]);
  const picture = React.useMemo((): Picture | null => palette && { ...makePicture(palette), lifted }, [palette, makePicture, lifted]);
  const undrawn = usePainting(canvas, picture, { size, transform, zoom: view.zoom, density, grown });

  const spot = (id: number): Point => ({ x: points[2 * id], y: points[2 * id + 1] });
  const place = (id: number): Point => toScreen(transform, spot(id));
  const asked = question && toScreen(transform, question);
  const dotsIn = ({ x, y, width, height }: Box) => {
    const [low, high] = [toMap(transform, { x, y: y + height }), toMap(transform, { x: x + width, y })];
    let inside = 0;
    for (const id of reachable) if (points[2 * id] > low.x && points[2 * id] < high.x && points[2 * id + 1] > low.y && points[2 * id + 1] < high.y) inside++;
    return inside;
  };
  /** How the dot of each mark is drawn in this picture. */
  const looks = React.useMemo(() => marks.map(({ id }) => (picture ? picture.styles[picture.styleOf[picture.ids.indexOf(id)]] ?? null : null)), [picture, marks]);
  const marked = ((): MarkedDot[] => {
    const usual = dotRadius(picture?.ids.length ?? 1, size, view.zoom);
    const spots = marks.map(({ id }, i) => ({ ...place(id), radius: usual * (looks[i]?.size ?? 1) }));
    const all = picture?.centres ?? [];
    // The largest there are: the centre of a cell grows once a search opens it, and the dots beside it should stay where they are.
    const reach = centreSize(all.reduce((sum, { at }) => sum + at.length / 2, 0), size, view.zoom) * Math.max(...all.map((centre) => centre.size));
    const centres = all.flatMap(({ at }) => Array.from({ length: at.length / 2 }, (_, i) => ({ ...toScreen(transform, { x: at[2 * i], y: at[2 * i + 1] }), reach })))
      .filter((centre) => spots.some((spot) => Math.hypot(spot.x - centre.x, spot.y - centre.y) < NEAR));
    const { dots, numbers } = placeMarks(spots, asked, centres, narrow ? { top: CLEAR, bottom: size.height - CLEAR } : undefined);
    return marks.map((mark, i) => ({ mark, spot: spots[i], at: dots[i], number: numbers[i], radius: spots[i].radius, look: looks[i] }));
  })();
  /** Where a dot is seen: beside its place if it had to step aside. */
  const seenAt = (id: number): Point => marked.find(({ mark }) => mark.id === id)?.at ?? place(id);
  const inTheWay = [...marked.flatMap(({ at, number }) => [at, number]), ...(asked ? [asked] : [])];

  const pick = (at: Point, reach: number): number | null => {
    const away = (point: Point) => Math.hypot(point.x - at.x, point.y - at.y);
    const numbered = marked.find(({ number }) => away(number) <= NUMBER / 2);
    if (numbered) return numbered.mark.id;
    const id = dotAt(points, reachable, transform, at, reach);
    // Of the marked dots, one is pressed where it is seen.
    const [closest] = marked.map((one) => ({ id: one.mark.id, far: away(one.at) })).sort((a, b) => a.far - b.far);
    if (closest && closest.far <= reach && (id < 0 || closest.far <= away(seenAt(id)))) return closest.id;
    return id < 0 ? null : id;
  };

  useGestures(element, {
    move,
    zoom,
    hover: (at, reach) => {
      const id = at && pick(at, reach);
      if (id !== (pointed?.by === "pointer" ? pointed.id : null)) onPoint(id === null ? null : { id, by: "pointer" });
    },
    tap: (at, reach) => {
      const id = pick(at, reach);
      if (id === null || selected === null) return onSelect(id);
      // Another press on the chosen dot goes on to the next one on the same spot, or lets go of it.
      const pile = pileAt(points, reachable, id, lifted);
      onSelect(pile.includes(selected) ? pile[pile.indexOf(selected) + 1] ?? null : id);
    },
    passedOn: (gesture) => {
      if (gesture === "wheel") say("Press the map to zoom with the wheel");
      else if (view.zoom > 1) say("Move the map with two fingers");
    },
  });

  // What was chosen or looked at from outside the map has to be in view.
  React.useEffect(() => {
    if (pointed && pointed.by !== "pointer") bring({ x: points[2 * pointed.id], y: points[2 * pointed.id + 1] });
  }, [pointed, points, bring]);
  React.useEffect(() => {
    if (selected !== null) bring({ x: points[2 * selected], y: points[2 * selected + 1] });
  }, [selected, points, bring]);
  React.useEffect(() => {
    if (askedX !== undefined) begin();
  }, [askedX, askedY, begin]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
    const from = pointed?.id ?? selected;
    const direction = ARROWS[event.key];
    if (direction && event.shiftKey) {
      const [dx, dy] = { left: [1, 0], right: [-1, 0], up: [0, 1], down: [0, -1] }[direction];
      move((dx * size.width) / 6, (dy * size.height) / 6);
    } else if (direction) {
      const start = from ?? dotAt(points, reachable, transform, asked ?? { x: size.width / 2, y: size.height / 2 }, Infinity);
      if (start >= 0) onPoint({ id: from === null ? start : dotTowards(points, reachable, start, direction), by: "keys" });
    } else if (event.key === "PageDown" || event.key === "PageUp") {
      const inOrder = reachable.slice().sort();
      const at = from === null ? -1 : inOrder.indexOf(from);
      const next = event.key === "PageDown" ? at + 1 : Math.max(at, 0) - 1;
      if (inOrder.length) onPoint({ id: inOrder[(next + inOrder.length) % inOrder.length], by: "keys" });
    } else if (event.key === "+" || event.key === "=") step(1.6);
    else if (event.key === "-" || event.key === "_") step(1 / 1.6);
    else if (event.key === "0") reset();
    else if ((event.key === "Enter" || event.key === " ") && pointed) onSelect(pointed.id === selected ? null : pointed.id);
    else if (event.key === "Escape" && (selected !== null || pointed)) {
      onSelect(null);
      onPoint(null);
    } else return;
    setHelped(true);
    event.preventDefault();
  };

  // The list says all there is to say about a passage, so looking at one there brings up no card until it is pressed.
  const shown = pointed?.by === "list" && pointed.id !== selected ? null : pointed?.id ?? selected;
  const kept = shown !== null && shown === selected;
  const measured = size.width > 0;
  return (
    <div className="relative">
      {children && <div className="absolute left-3 top-3 z-10 max-w-[calc(100%-1.5rem)]">{children}</div>}
      <div
        ref={element} role="application" aria-roledescription="map" aria-label={label} aria-describedby={`${describedBy} ${helpId}`}
        tabIndex={0} onKeyDown={onKeyDown}
        onFocus={(event) => { if (event.target === event.currentTarget) setHelped(false); }}
        onBlur={(event) => { if (event.target === event.currentTarget && pointed?.by === "keys") onPoint(null); }}
        className={cn(
          "group relative w-full touch-pan-y select-none overflow-hidden rounded border border-border bg-bg active:cursor-grabbing",
          pointed?.by === "pointer" ? "cursor-pointer" : "cursor-grab", className,
        )}
      >
        <canvas
          ref={canvas} aria-hidden="true" className="absolute max-w-none origin-top-left will-change-transform"
          style={{ left: -SPARE, top: -SPARE, width: size.width + 2 * SPARE, height: size.height + 2 * SPARE }}
        />
        {measured && (
          <Overlay
            frame={frame} place={place} dotsIn={dotsIn} question={question} asked={asked} marked={marked} way={way} waits={!seen}
            ties={ties && pointed && { from: pointed.id, to: ties }}
            rings={[...(selected === null ? [] : [{ id: selected, at: seenAt(selected), chosen: true }]), ...(pointed && pointed.id !== selected ? [{ id: pointed.id, at: seenAt(pointed.id), chosen: false }] : [])]}
          />
        )}
        {undrawn && <p className="pointer-events-none absolute inset-x-4 top-1/2 mx-auto w-fit max-w-[24rem] -translate-y-1/2 rounded border border-border bg-bg p-4 text-center">This browser cannot draw the dots of this map. What they show is said in words below it.</p>}
        {measured && shown !== null && (
          <div
            data-card style={cardBeside(seenAt(shown), size, inTheWay)}
            className={cn("absolute z-10 flex cursor-auto select-text flex-col rounded-card border border-border bg-surface shadow-float", !kept && "pointer-events-none")}
          >
            <div className={cn("overflow-y-auto p-4", kept && "pr-11")}>{card(shown)}</div>
            {kept && (
              <button
                type="button" aria-label="Close" className="absolute right-1 top-1 grid h-11 w-11 place-items-center rounded hover:bg-sunken"
                onClick={() => { onSelect(null); element.current?.focus({ preventScroll: true }); }}
              >
                <CloseIcon />
              </button>
            )}
          </div>
        )}
        <p id={helpId} className={cn("pointer-events-none absolute bottom-[4.25rem] left-3 right-3 hidden w-fit rounded bg-ink px-3 py-1.5 text-sm text-ink-fg [@container(min-width:34rem)]:bottom-3 [@container(min-width:34rem)]:right-16", !helped && "group-focus-visible:block")}>
          Arrows: next dot. Shift and arrows: move. Plus and minus: zoom. 0: everything. Page Down: next passage. Enter: keep the card.
        </p>
        <p role="status" className={cn("pointer-events-none absolute bottom-[4.25rem] left-3 w-fit rounded bg-ink px-3 py-1.5 text-sm font-semibold text-ink-fg transition-opacity duration-200 [@container(min-width:34rem)]:bottom-3", hint ? "opacity-100" : "opacity-0")}>{hint}</p>
      </div>
      <div role="group" aria-label="Zoom" className="absolute bottom-3 right-3 flex rounded border border-border bg-bg [@container(min-width:34rem)]:flex-col">
        <ZoomButton label="Zoom in" onClick={() => step(1.7)} disabled={view.zoom >= MAX_ZOOM}><PlusIcon /></ZoomButton>
        <ZoomButton label="Zoom out" onClick={() => step(1 / 1.7)} disabled={atHome}><MinusIcon /></ZoomButton>
        {question && <ZoomButton label="Go to the question" onClick={() => close([question, ...marks.map((mark) => spot(mark.id))])}><TargetIcon /></ZoomButton>}
        <ZoomButton label="Show everything" onClick={reset} disabled={atHome}><WholeIcon /></ZoomButton>
      </div>
    </div>
  );
}

function ZoomButton({ label, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} className="grid h-11 w-11 place-items-center rounded hover:bg-surface-raised focus-visible:-outline-offset-2 disabled:text-fg-muted/60 disabled:hover:bg-transparent [@container(min-width:34rem)]:h-10 [@container(min-width:34rem)]:w-10" {...rest}>
      {children}
    </button>
  );
}

