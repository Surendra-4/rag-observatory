"use client";

import * as React from "react";
import type { Lab } from "@/lib/lab/client";
import type { Anatomy } from "@/lib/lab/types";
import type { RoomIndex } from "./room";

type Got = { anatomy: Anatomy | null; error: Error | null };
const NOTHING: Got = { anatomy: null, error: null };

/** Of Compressed the inside is its codes, one long list of numbers that nothing on the page shows. The exact scan has none. */
const tellsSomething = ({ kind }: RoomIndex): boolean => kind !== "flat" && kind !== "pq";

/** The inside of an index, once the lab has handed it over, or why it could not. Neither for one whose inside tells nothing, and for none. */
export function useAnatomy(lab: Lab | null, index: RoomIndex | null): Got {
  const [got, setGot] = React.useState<Got & { id: string | null }>({ id: null, ...NOTHING });
  const id = index && tellsSomething(index) ? index.id : null;
  React.useEffect(() => {
    if (!lab || !id) return;
    let wanted = true;
    lab.anatomy(id).then(
      (anatomy) => { if (wanted) setGot({ id, anatomy, error: null }); },
      (error: Error) => { if (wanted) setGot({ id, anatomy: null, error }); },
    );
    return () => { wanted = false; };
  }, [lab, id]);
  return got.id === id ? got : NOTHING;
}
