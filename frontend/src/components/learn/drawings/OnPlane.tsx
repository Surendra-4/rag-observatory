"use client";

import * as React from "react";
import { Slider } from "@/components/ui/Slider";
import type { IndexKind } from "@/lib/lab/types";
import { SETTINGS } from "@/lib/learn/indexes";
import { Center, CORAL, FINE, FIRM, Found, line, LINE, Missed, PALE, PAPER, path, Question, SKIPPED, Stored, Way } from "./marks";
import { Captioned, Picture, type Sign } from "./Picture";
import {
  CELLS, CENTER_LINKS, CENTER_WAY, CENTERS, CENTERS_COMPARED, EVERY_VECTOR, HEIGHT, LINKED_CELLS, LINKED_CENTERS, QUESTION, TREES, TRUE_NEAREST, VECTORS, WIDTH,
  cellsSearched, corners, foundAmong, halvesWith, nearest, outcomeOf, type Area, type Point,
} from "./plane";

const CELL_SIGNS: readonly Sign[] = ["question", "center", "compared", "found", "missed"];

/** The plane, in a picture that shows `viewBox`. Whatever reaches beyond it is cut off. */
function Card({ viewBox = `0 0 ${WIDTH} ${HEIGHT}`, turned, children, around }: {
  viewBox?: string;
  /** How the plane is turned, as a `transform`. */
  turned?: string;
  children: React.ReactNode;
  /** What lies outside the plane. */
  around?: React.ReactNode;
}) {
  const edge = React.useId();
  return (
    <svg viewBox={viewBox} className="block w-full overflow-visible">
      <clipPath id={edge}><rect width={WIDTH} height={HEIGHT} /></clipPath>
      {around}
      <g transform={turned}>
        <g clipPath={`url(#${edge})`}><rect width={WIDTH} height={HEIGHT} fill={PAPER} />{children}</g>
        <rect width={WIDTH} height={HEIGHT} fill="none" stroke={FIRM} strokeWidth={LINE} />
      </g>
    </svg>
  );
}

/** The vectors as they lie, a line from the question to each that is found, and a ring around each that is missed. */
function Library({ kind, areas = [], compared, children }: {
  kind: IndexKind;
  /** What the plane is divided into, and which of that is searched. */
  areas?: ReadonlyArray<Pick<Area, "shape"> & { searched: boolean }>;
  /** The vectors the question is compared with. */
  compared: readonly number[];
  /** What lies above the vectors. */
  children?: React.ReactNode;
}) {
  return (
    <>
      {areas.map(({ shape, searched }, i) => searched && <path key={i} d={`${path(shape)}Z`} fill={PALE} />)}
      <path d={areas.map(({ shape }) => `${path(shape)}Z`).join("")} fill="none" stroke={FINE} strokeWidth={0.75} strokeLinejoin="round" />
      <Found d={foundAmong(compared).map((vector) => line(QUESTION, VECTORS[vector])).join("")} />
      {VECTORS.map((vector, i) => <Stored key={i} at={vector} kind={kind} compared={compared.includes(i)} />)}
      {TRUE_NEAREST.filter((vector) => !compared.includes(vector)).map((vector) => <Missed key={vector} at={VECTORS[vector]} />)}
      {children}
      <Question at={QUESTION} />
    </>
  );
}

const vectorsIn = (cells: readonly Area[], searched: readonly number[]) => searched.flatMap((cell) => cells[cell].vectors);
const marked = (cells: readonly Area[], searched: readonly number[]) => cells.map(({ shape }, cell) => ({ shape, searched: searched.includes(cell) }));

export function ExactScan() {
  return (
    <Captioned caption={outcomeOf(EVERY_VECTOR)}>
      <Picture kind="flat" signs={["question", "compared", "found"]}>
        <Card>
          <path d={VECTORS.map((vector) => line(QUESTION, vector)).join("")} stroke={CORAL} strokeWidth={0.75} strokeOpacity={0.55} />
          <Library kind="flat" compared={EVERY_VECTOR} />
        </Card>
      </Picture>
    </Captioned>
  );
}

/** The five cells of the library, some of them searched. */
function InCells({ kind, searched }: { kind: IndexKind; searched: readonly number[] }) {
  return (
    <Library kind={kind} areas={marked(CELLS, searched)} compared={vectorsIn(CELLS, searched)}>
      {CENTERS.map((center, cell) => <Center key={cell} at={center} searched={searched.includes(cell)} />)}
    </Library>
  );
}

/** More cells find more, and take more comparisons. */
export function Clusters() {
  const [howMany, setHowMany] = React.useState(2);
  const searched = cellsSearched(CENTERS, CELLS, howMany);
  return (
    <Captioned live caption={outcomeOf(vectorsIn(CELLS, searched), { count: CENTERS.length, what: "centers" })}>
      <Picture kind="ivf" signs={CELL_SIGNS}><Card><InCells kind="ivf" searched={searched} /></Card></Picture>
      <Slider label={SETTINGS.nprobe.label} min={1} max={CENTERS.length} value={howMany} onChange={setHowMany} className="mt-3" />
    </Captioned>
  );
}

const TWO_CELLS = cellsSearched(CENTERS, CELLS, 2);

export function CodesInCells() {
  return (
    <Captioned caption="The cells of Clusters, with a short code in place of each vector.">
      <Picture kind="ivfpq" signs={CELL_SIGNS}><Card><InCells kind="ivfpq" searched={TWO_CELLS} /></Card></Picture>
    </Captioned>
  );
}

/** The whole library at an angle, and around it a dashed line where it was. */
export function TurnedCells() {
  return (
    <Captioned caption="All is turned together, the question too. So everything is still as near to everything else.">
      <Picture kind="opqivfpq" signs={CELL_SIGNS}>
        <Card
          viewBox="-14 -23 268 206" turned={`rotate(-12 ${WIDTH / 2} ${HEIGHT / 2})`}
          around={<path d={`${path(corners())}Z`} fill="none" stroke={SKIPPED} strokeWidth={1} strokeDasharray="4 4" />}
        >
          <InCells kind="opqivfpq" searched={TWO_CELLS} />
        </Card>
      </Picture>
    </Captioned>
  );
}

/** Each tree is cut in other places, so its leaf holds other vectors. The planes drawn are those of the last one. */
export function Trees() {
  const [howMany, setHowMany] = React.useState(1);
  const trees = TREES.slice(0, howMany);
  const opened = trees.flatMap((leaves) => leaves.filter((leaf) => leaf.opened));
  const compared = [...new Set(opened.flatMap(({ vectors }) => vectors))];
  return (
    <Captioned live caption={outcomeOf(compared, { count: opened.reduce((sum, { depth }) => sum + depth, 0), what: "planes" })}>
      <Picture kind="trees" signs={["question", "plane", "compared", "found", "missed"]}>
        <Card>
          <Library
            kind="trees" compared={compared}
            areas={[...opened.slice(0, -1), ...trees[howMany - 1]].map(({ shape, opened: searched }) => ({ shape, searched }))}
          />
        </Card>
      </Picture>
      <Slider label={SETTINGS.n_trees.label} min={1} max={TREES.length} value={howMany} onChange={setHowMany} className="mt-3" />
    </Captioned>
  );
}

/** The library with 2, 4 and 8 centers for each half. */
const HALVES = [1, 2, 3].map(halvesWith);
const HALF_CELLS_SEARCHED = 2;
/** Outside the plane, where the centers of the halves are. */
const MARGIN = 14;

/** Every pair of a center above and a center on the left is a cell. */
export function TwoPart() {
  const [bits, setBits] = React.useState(2);
  const { across, down, pairs, cells } = HALVES[bits - 1];
  const searched = cellsSearched(pairs, cells, HALF_CELLS_SEARCHED);
  const picked = searched.map((cell) => pairs[cell]);
  const [right, below] = QUESTION;
  return (
    <Captioned live caption={`${across.length + down.length} centers make ${pairs.length} cells, and ${HALF_CELLS_SEARCHED} of them are searched. ${outcomeOf(vectorsIn(cells, searched), { count: across.length + down.length, what: "centers" })}`}>
      <Picture kind="imi" signs={CELL_SIGNS}>
        <Card
          viewBox={`${-MARGIN} ${-MARGIN} ${WIDTH + MARGIN} ${HEIGHT + MARGIN}`}
          around={(
            <>
              {across.map((x) => <Center key={x} at={[x, -MARGIN / 2]} size={4.5} searched={picked.some((pair) => pair[0] === x)} />)}
              {down.map((y) => <Center key={y} at={[-MARGIN / 2, y]} size={4.5} searched={picked.some((pair) => pair[1] === y)} />)}
            </>
          )}
        >
          <Library kind="imi" areas={marked(cells, searched)} compared={vectorsIn(cells, searched)}>
            <path d={path([[right, 0], QUESTION, [0, below]])} fill="none" stroke={CORAL} strokeWidth={LINE} strokeDasharray="2 3" />
          </Library>
        </Card>
      </Picture>
      <Slider label={SETTINGS.imi_bits.label} min={1} max={HALVES.length} value={bits} onChange={setBits} className="mt-3" />
    </Captioned>
  );
}

/** The nearest three cells of those whose centers the search met. */
const MET_NEAREST = nearest(LINKED_CENTERS, QUESTION).filter((cell) => CENTERS_COMPARED.includes(cell)).slice(0, 3);
const centersOf = (cells: readonly number[]): Point[] => cells.map((cell) => LINKED_CENTERS[cell]);

export function LinkedCells() {
  return (
    <Captioned caption={`Meets ${CENTERS_COMPARED.length} of the ${LINKED_CENTERS.length} centers. ${outcomeOf(vectorsIn(LINKED_CELLS, MET_NEAREST), { count: CENTERS_COMPARED.length, what: "centers" })}`}>
      <Picture kind="ivfhnsw" signs={["question", "center", "way", "compared", "found"]}>
        <Card>
          <Library kind="ivfhnsw" areas={marked(LINKED_CELLS, MET_NEAREST)} compared={vectorsIn(LINKED_CELLS, MET_NEAREST)}>
            <path d={CENTER_LINKS.map((link) => path(centersOf(link))).join("")} stroke={SKIPPED} strokeWidth={1} />
            <Way through={centersOf(CENTER_WAY)} />
            {LINKED_CENTERS.map((center, cell) => <Center key={cell} at={center} searched={MET_NEAREST.includes(cell)} compared={CENTERS_COMPARED.includes(cell)} />)}
          </Library>
        </Card>
      </Picture>
    </Captioned>
  );
}
