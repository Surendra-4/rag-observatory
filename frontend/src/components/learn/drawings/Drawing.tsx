import * as React from "react";
import type { IndexKind } from "@/lib/lab/types";
import { cn } from "@/lib/utils/cn";
import { figureNumber, indexAnchor } from "../anchors";
import { Codes } from "./Codes";
import { Layers } from "./Layers";
import { Clusters, CodesInCells, ExactScan, LinkedCells, Trees, TurnedCells, TwoPart } from "./OnPlane";
import { Captioned, FigureNumber, Picture } from "./Picture";
import { Rounded } from "./Rounded";
import { Signatures } from "./Signatures";
import { Stations } from "./Stations";
import { Turn } from "./Turn";

const DRAWN: Readonly<Record<IndexKind, () => React.ReactNode>> = {
  flat: ExactScan,
  ivf: Clusters,
  trees: Trees,
  imi: TwoPart,
  ivfhnsw: LinkedCells,
  hnsw: () => <Layers kind="hnsw" />,
  sq: Rounded,
  pq: () => <Captioned caption="One vector is scored. The numbers are those of the steps of a search."><Picture kind="pq"><Codes /></Picture></Captioned>,
  opq: Turn,
  lsh: Signatures,
  ivfpq: CodesInCells,
  hnswpq: () => <Layers kind="hnswpq" />,
  opqivfpq: TurnedCells,
  custom: Stations,
};

/** A search in a kind of index, or what is special about the kind, as a figure. In some of them something can be changed. */
export function Drawing({ kind, className }: { kind: IndexKind; className?: string }) {
  const Drawn = DRAWN[kind];
  return <div className={cn("w-full max-w-[24rem]", className)}><FigureNumber.Provider value={figureNumber(indexAnchor(kind))}><Drawn /></FigureNumber.Provider></div>;
}
