"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import type { Stage } from "@/content/pipelines";
import { budgetApi } from "@/lib/api";
import type { Budget } from "@/lib/api/budget";
import { SharedFetch, useSharedFetch } from "@/lib/hooks/sharedFetch";
import { callsAt, chosenIn, same, samePassages } from "@/lib/pipelines/pipeline";
import { room } from "@/lib/pipelines/room";
import { OPTION_WORDS } from "@/lib/pipelines/words";
import { formatNumber, plural } from "@/lib/utils/format";
import { roughly } from "./times";
import { useRoom, useWork } from "./useRoom";

/** What is left of the chat model and of the passages today, asked for once by all the stages that say it. */
const budget = new SharedFetch<Budget>((signal) => budgetApi.getBudget(signal));

/** It is a help and no more: while it is not there, nothing is said. */
function useBudget(): Budget | null {
  const { making, answer } = useRoom();
  // Asked for again when making passages has begun or ended, and after something was saved.
  return useSharedFetch(budget, `${making?.state ?? "still"} ${answer?.pipelines.length}`).value;
}

/** What the choices of a stage cost: passages made anew, calls to the chat model, or nothing. */
export function Cost({ stage }: { stage: Stage }) {
  const { draft } = useWork();
  const chosen = chosenIn(draft, stage);
  const besides = chosen.flatMap(({ id }) => OPTION_WORDS[id].costs ?? []);
  return (
    <div className="max-w-[50ch] space-y-3 text-pretty">
      {stage.id === "changed_file" || stage.id === "facts" ? <p>Nothing. No passage is made anew, and the chat model is not asked.</p>
        : stage.side === "files" ? <Passages /> : <Calls stage={stage} />}
      {besides.map((said) => <p key={said} className="text-fg-muted">{said}</p>)}
    </div>
  );
}

function Calls({ stage }: { stage: Stage }) {
  const { draft } = useWork();
  const left = useBudget();
  const [least, most] = callsAt(draft, stage);
  if (!most) return <p>Nothing has to be made for it: a change here works with the next question.</p>;
  const calls = most === 1 ? "one more call" : `${formatNumber(most)} more calls`;
  // Restating is the only call that depends on the question and not on what comes back.
  const only = stage.id === "question" && least === 0 ? " that is a follow-up" : "";
  return (
    <>
      <p>{least === most ? calls.charAt(0).toUpperCase() + calls.slice(1) : `Up to ${calls}`} to the chat model for each question{only}.</p>
      {left?.why ? <p className="text-fg-muted">{left.why}</p> : left?.calls && <p className="text-fg-muted">{formatNumber(left.calls.left)} of {plural(left.calls.of, "call")} are left today, for everyone together.</p>}
    </>
  );
}

function Passages() {
  const { opened, draft, site } = useWork();
  const { checked } = useRoom();
  const left = useBudget();
  const entry = room.entry();
  const asked = checked && same(checked.with, draft) ? checked : null;
  if (samePassages(draft, site)) return <p>Nothing. This pipeline searches the passages that your files have already.</p>;
  const kept = opened.id !== null && samePassages(draft, opened.before);
  if (kept && entry?.set.state === "ready") return <p>Nothing more. Its {plural(entry.set.made, "passage")} are made.</p>;
  if (kept && entry?.set.state === "making") return <p>Its passages are being made: {formatNumber(entry.set.made)}{entry.set.of ? ` of ${formatNumber(entry.set.of)}` : ""} are there.</p>;
  const answer = asked?.answer;
  return (
    <>
      <p>
        {answer?.set === "ready" ? "Nothing more. Passages cut like this are made already."
          : answer ? `Your files come to ${plural(answer.passages, "passage")}, which are made anew: ${roughly(answer.seconds)}.`
          : "The passages of your files are made anew, once the pipeline is saved."}
      </p>
      <p className="text-fg-muted">The passages that every question searches stay as they are.</p>
      {answer?.set !== "ready" && left?.passages && <p className="text-fg-muted">{formatNumber(left.passages.left)} of {plural(left.passages.of, "passage")} can still be made today, for everyone together.</p>}
      {asked?.error && <ErrorBox title="This could not be worked out" error={asked.error} />}
      {!answer && <Button size="sm" variant="secondary" className="!whitespace-normal" loading={asked?.going} onClick={() => void room.check()}>How many, and how long?</Button>}
    </>
  );
}
