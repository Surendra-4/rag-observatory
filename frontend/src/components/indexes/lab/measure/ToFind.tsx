"use client";

import { Slider } from "@/components/ui/Slider";
import { TermPill } from "@/components/ui/Term";
import { termOf } from "@/lib/learn/terms";
import { mostToFind } from "./questions";

/** How many passages to find for a question, out of `count`. */
export function ToFind({ k, count, suggested, onChange }: { k: number; count: number; suggested: number; onChange: (k: number) => void }) {
  return (
    <Slider
      label="Passages to find" min={1} max={mostToFind(count)} value={k} suggested={suggested} onChange={onChange}
      aside={<TermPill {...termOf("top-k")} />}
    />
  );
}
