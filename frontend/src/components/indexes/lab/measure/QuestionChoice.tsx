"use client";

import Link from "next/link";
import { nameOf } from "@/components/lab/map/names";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Slider } from "@/components/ui/Slider";
import type { PassageVectors } from "@/lib/api/lab";
import { formatShare, plural } from "@/lib/utils/format";
import { mostPassages, USUALLY, usuallyToFind, type Asked, type Choice } from "./questions";
import { ToFind } from "./ToFind";
import { searchesFor } from "./vectors";

/** Said wherever recall was or will be measured with passages in the place of questions. */
export const FLATTERED = "A passage finds itself first, so recall comes out higher than with real questions.";

/** Where the questions come from, how many of them, and how many passages to find for each. */
export function QuestionChoice({ data, past, asked, onChoose }: {
  data: PassageVectors;
  past: readonly string[];
  /** What the choice so far comes to. */
  asked: Asked;
  onChoose: (choice: Choice) => void;
}) {
  const { count } = data.vectors;
  const most = asked.source === "past" ? past.length : mostPassages(count);
  return (
    <>
      <SegmentedControl
        label="Where the questions come from" value={asked.source} onChange={(source) => onChoose({ source })}
        options={[{ value: "past", label: "Your past questions", disabled: !past.length }, { value: "passages", label: "Your passages" }]}
      />
      <p className="mt-2.5 max-w-[50ch] text-sm text-fg-muted">
        {asked.source === "past" ? costOf(data, asked) : <>{FLATTERED} This uses no searches.</>}
        {!past.length && <> You have not asked anything yet: once you have, you can measure with your own questions. <Link href="/ask" className="link">Ask a question</Link></>}
      </p>
      <div className="mt-5 grid items-start gap-x-10 gap-y-5 [@container(min-width:34rem)]:grid-cols-2">
        <Slider
          label="How many questions" min={1} max={most} value={asked.list.length} suggested={Math.min(USUALLY, most)}
          onChange={(howMany) => onChoose({ howMany })}
        />
        <ToFind k={asked.k} count={count} suggested={usuallyToFind(count)} onChange={(k) => onChoose({ k })} />
      </div>
    </>
  );
}

/** What measuring with past questions costs, before it is begun. */
export function costOf(data: PassageVectors, { list }: Extract<Asked, { source: "past" }>): string {
  const searches = searchesFor(data, list);
  return searches
    ? `They have to become vectors first, which counts as ${plural(searches, "search", "searches")} toward your limit. After that they are free, until you reload the page or your files change.`
    : "They are vectors already, so measuring with them uses no searches.";
}

/** Every question that is asked. Once an index was measured with them: how much it found for each. */
export function SeeQuestions({ data, asked, measured }: { data: PassageVectors; asked: Asked; measured: { name: string; recalls: readonly number[] } | null }) {
  const texts = asked.source === "past" ? asked.list : asked.list.map((id) => nameOf(data.passages, id)).map(({ inline, preview }) => `${inline}: ${preview}`);
  return (
    <Popover title={texts.length === 1 ? "The question" : `The ${plural(texts.length, "question")}`} align="end" className="w-[27rem]" trigger={<Button variant="ghost" size="sm" className="-me-4">See the questions</Button>}>
      {measured && <p className="mb-1 text-sm text-fg-muted">Beside each, the recall of {measured.name}.</p>}
      <ol className="divide-y divide-border">
        {texts.map((text, i) => (
          <li key={i} className="flex items-baseline justify-between gap-5 py-2.5">
            <span dir="auto" className="line-clamp-3 min-w-0 break-words">{text}</span>
            {measured && <span className="shrink-0 font-semibold tabular-nums">{formatShare(measured.recalls[i])}</span>}
          </li>
        ))}
      </ol>
    </Popover>
  );
}
