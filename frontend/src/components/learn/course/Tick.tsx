"use client";

import { Checkbox } from "@/components/ui/Checkbox";
import { tick, useProgress } from "../progress";
import { useVisitor } from "../useVisitor";

/** Marks an experiment as done, in this browser. Someone without an account has nothing to tick yet. */
export function Tick({ id }: { id: string }) {
  const { done } = useProgress();
  return !useVisitor() && <Checkbox className="w-fit font-semibold" label="I have done this" checked={done.includes(id)} onChange={(on) => tick(id, on)} />;
}
