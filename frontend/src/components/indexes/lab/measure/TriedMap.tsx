"use client";

import * as React from "react";
import { PassageMap } from "@/components/lab/PassageMap";
import { Figure } from "@/components/ui/Figure";
import type { PassageVectors } from "@/lib/api/lab";
import { placeOnMap } from "@/lib/lab/pca";
import { plural } from "@/lib/utils/format";
import { useLabRoom } from "../room";
import { useAnatomy } from "../useAnatomy";
import type { Tried } from "./useTried";

/** A question among the passages: where it lies, what was found and missed, and the cells or links of the index that was asked. */
export function TriedMap({ data, tried: { question, own, exact: { hits: truth } } }: { data: PassageVectors; tried: Tried }) {
  const { lab, projection } = useLabRoom();
  // Where its inside cannot be had, the map shows the rest, and the map of the room says why.
  const { anatomy } = useAnatomy(lab, own?.index ?? null);
  const at = React.useMemo(() => projection && placeOnMap(projection, question.vector), [projection, question]);
  if (!projection || !at) return null;
  return (
    <Figure caption={<>Your question among your {plural(data.vectors.count, "passage")}, and what {own ? own.index.name : "the exact scan"} found for it.</>}>
      <PassageMap
        label="Map of your question" points={projection.points} passages={data.passages} list={false}
        question={{ ...at, text: question.text }} found={own ? own.result.hits : truth} exact={truth}
        index={own && anatomy && { kind: own.index.kind, name: own.index.kind === "custom" ? own.index.name : undefined, anatomy, steps: own.result.steps }}
      />
    </Figure>
  );
}
