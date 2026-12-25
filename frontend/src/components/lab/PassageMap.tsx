"use client";

import * as React from "react";
import { indexName } from "@/components/charts/indexKinds";
import { fileTitle } from "@/components/files/kinds";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { cn } from "@/lib/utils/cn";
import { formatPlace } from "@/lib/utils/format";
import { EmptyMap, LoadingMap } from "./map/Blank";
import { cellsOf, openedCells } from "./map/cells";
import { describe } from "./map/describe";
import { FoundList } from "./map/FoundList";
import { brokenPart, linksOf, neighbours, walkOf } from "./map/graph";
import { insideOf, kindOf, termOf, type MapIndex, type Tree } from "./map/inside";
import { leafSearch } from "./map/leaves";
import { FileLegend, Key, Swatch, type KeyItem } from "./map/Legend";
import { MapSurface, type Pointed } from "./map/MapSurface";
import { MarkChip } from "./map/MarkChip";
import { marksOf, type MapHit, type Mark } from "./map/marks";
import { filesOf, nameOf, type Files, type MapPassage } from "./map/names";
import type { MapQuestion } from "./map/Overlay";
import { cellsPicture, filesPicture, graphPicture } from "./map/picture";
import { Player } from "./map/Player";
import { readCells, readGraph, readTree } from "./map/reading";
import { looksFor } from "./map/tints";
import { TreeChoice } from "./map/TreeChoice";
import type { Palette } from "./map/usePalette";
import { usePlayback } from "./map/usePlayback";
import { mixed, nearestTo, pileAt, sampleIds } from "./map/view";

export type { MapHit, MapIndex, MapPassage, MapQuestion };

export type PassageMapProps = {
  /** x and y of every passage, as `project2d` returns them. Keep the same array between renders. */
  points: Float32Array;
  /** What the dots stand for, in the same order. Leave out for made-up vectors. */
  passages?: readonly MapPassage[];
  /** The question, placed by the same projection. */
  question?: MapQuestion | null;
  /** What the sentence and the key call it. "your question", or "the question" over made-up vectors; for one that nobody asked, "the example question". */
  questionName?: string;
  /** What was found, in the order the answer numbers it: the first is number 1. */
  found?: readonly MapHit[];
  /** What the exact scan found for the same question. With it, passages the index missed are marked. */
  exact?: readonly MapHit[] | null;
  /** An index, to show its cells, its trees or its graph. One that has none of these leaves the map as it is. */
  index?: MapIndex | null;
  /**
   * For what one search found, without an index: the map starts with the question and the nearest five of what was found filling
   * it, and everything else is one press away.
   */
  closeUp?: boolean;
  /** Files (`doc_id`) to leave in full ink at first, the others faded, such as the one a person came from. The legend changes it. */
  startWith?: readonly string[];
  /** The chosen passage. Leave out to let the map keep it. */
  selected?: number | null;
  onSelect?: (id: number | null) => void;
  /** Whether to list what was found. Only leave it out if the page has a list of its own beside the map. */
  list?: boolean;
  /** The map's name for screen readers. */
  label?: string;
  loading?: boolean;
  /** Shown when there are no passages: the button that adds some. */
  emptyAction?: React.ReactNode;
};

const NOTHING: readonly MapHit[] = [];
/** Upright on a phone, wide where there is room. Measured against the map's own width, not the window's. */
const FRAME = "aspect-[4/5] max-h-[min(44rem,78vh)] min-h-[20rem] [@container(min-width:34rem)]:aspect-[16/10]";
/** Of more dots than this, a sample is drawn: they could not be told apart. */
const MOST = 6000;

/** Passages as dots on a plane, in the shape of their file; a question among them; and how an index searches them. */
export function PassageMap(props: PassageMapProps) {
  const { points, loading, emptyAction } = props;
  return (
    <div className="[container-type:inline-size]">
      {loading ? <LoadingMap words="Placing your passages on the map" className={FRAME} />
        : points.length < 2 ? <EmptyMap action={emptyAction} className={FRAME} />
          : <DrawnMap {...props} />}
    </div>
  );
}

function DrawnMap({ points, passages, question = null, questionName, found = NOTHING, exact = null, index = null, closeUp = false, startWith, selected: given, onSelect, list = true, label }: PassageMapProps) {
  const sentenceId = React.useId();
  const count = points.length >> 1;
  const files = React.useMemo(() => (passages?.length ? filesOf(passages) : null), [passages]);
  const looks = React.useMemo(() => looksFor(files?.names ?? []), [files]);
  const things = files ? "passages" : "vectors";
  const asked = questionName ?? (files ? "your question" : "the question");
  const name = (id: number) => nameOf(passages, id);

  const [filter, setFilter] = React.useState<{ files: Files; picked: ReadonlySet<number> } | null>(null);
  const first = startWith?.join("\n") ?? "";
  const picked = React.useMemo<ReadonlySet<number>>(
    () => (filter && filter.files === files ? filter.picked : new Set(files?.ids.flatMap((id, file) => (first.split("\n").includes(id) ? [file] : [])))),
    [filter, files, first],
  );
  const [byIndex, setByIndex] = React.useState(true);
  const [pointed, setPointed] = React.useState<Pointed | null>(null);
  const [chosen, setChosen] = React.useState<number | null>(null);
  const selected = given === undefined ? chosen : given;

  const anatomy = index?.anatomy;
  const steps = index?.steps;
  const { inside, broken } = React.useMemo(() => {
    const inside = anatomy ? insideOf(anatomy) : null;
    const broken = inside?.kind === "graph" ? brokenPart(inside.graph) : null;
    return broken ? { inside: null, broken } : { inside, broken };
  }, [anatomy]);
  React.useEffect(() => { if (broken) console.error(`The graph of an index is not drawn on the map: ${broken} is missing or wrong.`); }, [broken]);
  const graph = inside?.kind === "graph" ? inside.graph : null;
  const trees = inside?.kind === "trees" ? inside.trees : null;
  const [turned, setTurned] = React.useState<{ of: Tree[] | null; to: number }>({ of: null, to: 0 });
  const tree = turned.of === trees ? turned.to : 0;
  /** Whether the index is on the map now, and not the files. */
  const indexed = byIndex && inside !== null;

  const marks = React.useMemo(() => marksOf(found, exact), [found, exact]);
  const walk = React.useMemo(() => (graph ? walkOf(graph, steps) : null), [graph, steps]);
  const inTree = React.useMemo(() => (trees ? leafSearch(steps, tree) : null), [trees, steps, tree]);
  const opened = inTree ? inTree.opened : openedCells(steps);
  /** Those of the index, or the leaves of the tree that is looked at. */
  const cells = React.useMemo(() => {
    if (inside?.kind === "cells") return cellsOf(points, inside.cellOf, inside.nlist);
    return trees && cellsOf(points, trees[tree].leafOf, trees[tree].leafSizes.length);
  }, [points, inside, trees, tree]);
  const reading = inside?.kind === "graph" ? readGraph(things, inside, walk, (id) => name(id).inline)
    : inside?.kind === "cells" && cells ? readCells(things, inside, cells, opened)
      : trees && cells ? readTree(things, trees.length, tree, cells, inTree)
        : null;

  // Only a sample has to be told what to keep. As a string it stays the same value from one render to the next.
  const keep = count > MOST ? [...marks.map((mark) => mark.id), ...(walk?.nodes ?? []), selected ?? -1].join() : "";
  const ids = React.useMemo(() => mixed(sampleIds(count, MOST, keep.split(",").map(Number))), [count, keep]);
  const reachable = React.useMemo(() => (files && picked.size && !indexed ? ids.filter((id) => picked.has(files.groupOf[id])) : ids), [ids, files, picked, indexed]);

  // One search, step by step: a cell or a leaf opened, or a passage compared on the way through the graph.
  const length = reading?.length ?? 0;
  const playback = usePlayback(length, (step) => reading?.pace(step) ?? 0, [anatomy, steps, tree, question?.x, question?.y]);
  const { at } = playback;
  const layer = walk?.layers.find(({ end }) => at < end)?.level ?? 0;

  const bottom = React.useMemo(() => (indexed && graph ? linksOf(graph, 0, points, ids) : null), [indexed, graph, points, ids]);
  const upper = React.useMemo(() => (indexed && graph && layer > 0 ? linksOf(graph, layer, points, ids) : null), [indexed, graph, layer, points, ids]);
  const makePicture = React.useCallback((palette: Palette) => {
    const ground = { points, ids, palette };
    if (indexed && cells) return cellsPicture(ground, cells, opened && opened.slice(0, at));
    if (graph && bottom) return graphPicture(ground, graph, upper ?? bottom, walk, at, layer);
    return filesPicture(ground, files?.groupOf ?? null, looks, picked, marks.length > 0);
  }, [points, ids, indexed, cells, opened, at, graph, bottom, upper, walk, layer, files, looks, picked, marks]);
  const way = React.useMemo(() => (indexed && walk ? {
    paths: walk.layers.filter(({ end }) => end <= at).map(({ path }) => path),
    gaps: walk.layers.flatMap(({ end, gap }) => (gap && end <= at ? [gap] : [])),
    start: walk.layers[0].entered,
    at: at > 0 && at < length ? walk.nodes[at - 1] : null,
  } : null), [indexed, walk, at, length]);
  const ties = indexed && graph && pointed ? neighbours(graph, layer, pointed.id) : null;

  const select = (id: number | null) => {
    if (id === selected) return;
    setChosen(id);
    onSelect?.(id);
  };

  const closest = exact?.[0]?.id ?? found[0]?.id ?? (question ? nearestTo(points, ids, question) : -1);
  const sentence = describe({
    count, drawn: ids.length, files: files?.names.length ?? 0, picked: [...picked].map((file) => fileTitle(files?.names[file])),
    question: asked, nearest: question && closest >= 0 ? name(closest).inline : null, marks, checked: exact !== null,
    index: indexed ? reading?.summary : null,
  });

  /** What was found out about a passage: by the search, and by the index if that is on the map. */
  const facts = (id: number): string[] => {
    const mark = marks.find((candidate) => candidate.id === id);
    return [...(mark ? [whatItIs(mark)] : []), ...(indexed && reading ? reading.facts(id) : [])];
  };

  const card = (id: number) => {
    const { title, detail, preview } = name(id);
    const mark = marks.find((candidate) => candidate.id === id);
    const pile = pileAt(points, ids, id, new Set(marks.map((one) => one.id)));
    return (
      <>
        <p className="flex items-center gap-2">
          {files && <Swatch look={looks[files.groupOf[id]]} />}
          <bdi dir="auto" className="truncate font-display text-[1.125rem] italic">{title}</bdi>
          {mark && <MarkChip mark={mark} className="ml-auto" />}
        </p>
        <p className="mt-0.5 text-sm text-fg-muted">{detail}</p>
        {preview && <p dir="auto" className="mt-2 line-clamp-3 text-[0.9375rem] leading-snug">{preview}</p>}
        {facts(id).map((fact) => <p key={fact} className="mt-1.5 text-sm font-medium">{fact}</p>)}
        {pile.length > 1 && <p className="mt-1.5 text-sm text-fg-muted">{pile.indexOf(id) + 1} of {pile.length} on this spot. Press again for the next.</p>}
      </>
    );
  };

  const key: KeyItem[] = [];
  if (question) key.push({ sign: "question", words: `${asked.charAt(0).toUpperCase()}${asked.slice(1)}` });
  for (const kind of ["found", "missed", "instead"] as const) if (marks.some((mark) => mark.kind === kind)) key.push({ sign: kind, words: KEY_WORDS[kind] });
  if (indexed && reading) key.push(...reading.key);

  const kind = index && kindOf(index);
  return (
    <div className="grid items-start gap-6 [@container(min-width:58rem)]:grid-cols-[minmax(0,1fr)_20rem]">
      <div className={cn("min-w-0 space-y-4", !(list && marks.length) && "[@container(min-width:58rem)]:col-span-2")}>
        <MapSurface
          points={points} reachable={reachable} question={question} marks={marks} closeUp={closeUp} way={way} ties={ties} makePicture={makePicture}
          shape={indexed ? `${kind} ${tree}` : "files"} pointed={pointed} selected={selected} onPoint={setPointed} onSelect={select} card={card}
          label={label ?? (files ? "Map of your passages" : "Map of made-up vectors")} describedBy={sentenceId} className={FRAME}
        >
          {inside && kind && (
            <SegmentedControl
              label="What the map shows" value={byIndex ? "index" : "dots"} onChange={(shown) => setByIndex(shown === "index")}
              options={[
                { value: "dots", label: files ? "Files" : "Dots" },
                { value: "index", ...(index.name ? { label: index.name, long: true } : { label: indexName(kind), term: termOf(index) }) },
              ]}
            />
          )}
        </MapSurface>
        {indexed && reading && (
          <div className="flex min-h-11 flex-wrap items-center gap-x-6 gap-y-1 empty:hidden">
            {trees && trees.length > 1 && <TreeChoice tree={tree} trees={trees.length} onTurn={(to) => setTurned({ of: trees, to })} />}
            {length > 0 ? <Player playback={playback} length={length} words={reading.progress} /> : inTree && <p>The search ended before it opened a leaf of this tree.</p>}
          </div>
        )}
        {broken && <p className="max-w-[50ch] font-semibold">The graph of this index cannot be drawn, because part of it is missing: {broken}. The map shows the {things} without it.</p>}
        <p id={sentenceId} className="max-w-[50ch] text-fg-muted">{sentence}</p>
        {!indexed && files && files.names.length > 1 && <FileLegend files={files} looks={looks} picked={picked} onPick={(next) => setFilter({ files, picked: next })} />}
        {key.length > 0 && <Key items={key} />}
        <p role="status" className="sr-only">{pointed?.by === "keys" ? `${[name(pointed.id).inline, ...facts(pointed.id)].join(". ")}. ${name(pointed.id).preview}` : ""}</p>
      </div>
      {list && marks.length > 0 && (
        <FoundList
          label={files ? "Passages found" : "Vectors found"} marks={marks} nameOf={name} selected={selected}
          onPoint={(id) => setPointed(id === null ? null : { id, by: "list" })} onSelect={select}
        />
      )}
    </div>
  );
}

const KEY_WORDS: Record<Mark["kind"], string> = { found: "Found, in order", missed: "Missed by the index", instead: "Returned instead of a closer one" };

const whatItIs = ({ kind, place }: Mark) =>
  kind === "found" ? `Found ${formatPlace(place)}` : kind === "missed" ? `Missed: ${formatPlace(place)} nearest by the exact scan` : `Returned ${formatPlace(place)}, though others are closer`;
