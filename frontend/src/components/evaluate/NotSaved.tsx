"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Note } from "@/components/ui/Note";
import { room } from "@/lib/evaluate/room";
import { useRoom } from "./useRoom";

/** What stood in the way of saving, for the foot of a sheet. */
export function NotSaved({ onSaved }: { onSaved: () => void }) {
  const { problem, elsewhere, saving } = useRoom();
  if (elsewhere) return (
    <Note tone="warning" title="This test set was changed somewhere else" className="mb-4" action={<Button size="sm" variant="secondary" loading={saving} onClick={() => void room.bringTogether().then((saved) => { if (saved) onSaved(); })}>Save mine into the newer copy</Button>}>
      Another tab or device saved it since you opened it here. Nothing of yours is lost.
    </Note>
  );
  return problem ? <ErrorBox title="It was not saved" error={problem} className="mb-4" /> : null;
}
