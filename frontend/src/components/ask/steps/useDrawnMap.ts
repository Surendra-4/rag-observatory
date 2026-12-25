"use client";

import * as React from "react";
import type { PassageMap } from "@/components/lab/PassageMap";
import type { PassageVectors } from "@/lib/api/lab";
import type { Projection } from "@/lib/lab/pca";

/** Where each of a person's passages lies on the map, and what draws it. */
export interface DrawnMap {
  PassageMap: typeof PassageMap;
  projection: Projection;
}

/** One for each set of vectors, so that the map of the next answer is there at once. */
const maps = new WeakMap<PassageVectors, Promise<DrawnMap>>();

function mapOf(data: PassageVectors): Promise<DrawnMap> {
  const kept = maps.get(data);
  if (kept) return kept;
  const map = draw(data);
  maps.set(data, map);
  map.catch(() => maps.delete(data)); // so that it can be tried again
  return map;
}

/** For code that did not load, in words for a person. */
export function notArrived(cause: unknown): never {
  throw new Error("The map did not arrive. Check your connection and try again. If that does not help, load the page again.", { cause });
}

/** The lab and the map come only now, and the work is done in a worker, which is gone when it is over. */
async function draw({ vectors }: PassageVectors): Promise<DrawnMap> {
  const [{ createLab }, { PassageMap }] = await Promise.all([import("@/lib/lab/client"), import("@/components/lab/PassageMap")]).catch(notArrived);
  const lab = createLab();
  try {
    await lab.load(vectors);
    if (lab.onPageThread) throw new Error("It is worked out in the background, and that did not start in this browser.");
    return { PassageMap, projection: await lab.project() };
  } finally {
    lab.close();
  }
}

/** The map of these passages, drawn once they are there. Null `data`: there is nothing to draw yet. */
export function useDrawnMap(data: PassageVectors | null): { map: DrawnMap | null; error: Error | null; retry: () => void } {
  const [over, setOver] = React.useState<{ of: PassageVectors; map: DrawnMap | null; error: Error | null } | null>(null);
  const settled = over !== null && over.of === data;
  React.useEffect(() => {
    if (!data || settled) return;
    let left = false;
    const settle = (map: DrawnMap | null, error: Error | null) => { if (!left) setOver({ of: data, map, error }); };
    mapOf(data).then((map) => settle(map, null), (error: Error) => settle(null, error));
    return () => { left = true; };
  }, [data, settled]);
  const retry = React.useCallback(() => setOver(null), []);
  return { map: settled ? over.map : null, error: settled ? over.error : null, retry };
}
