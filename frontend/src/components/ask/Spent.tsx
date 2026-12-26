"use client";

import * as React from "react";
import { Popover } from "@/components/ui/Popover";
import { Facts } from "@/components/ui/Section";
import type { AskMetrics, Spent as WhatItTook } from "@/lib/api";
import { formatNumber, formatTime, modelName, plural } from "@/lib/utils/format";

/** What a call to the chat model was for, by the server's word for it. */
const CALLS: Record<string, string> = {
  answer: "Writing the answer",
  follow_up: "Restating the question",
  question: "Rewording the question",
  rereading: "Reading the passages again",
  steps: "Searching in steps",
  judging: "Judging the answer",
  suggesting: "Suggesting questions",
};

const STAGES: Record<string, string> = {
  searching: "Finding the passages",
  waiting: "Waiting for its turn",
  writing: "Writing the answer",
};

/** A small amount of money: "$0.0004", "$0.012", "$1.20". */
export function formatDollars(usd: number): string {
  if (usd < 0.00005) return "less than $0.0001";
  return `$${usd.toFixed(usd < 0.01 ? 4 : usd < 1 ? 3 : 2)}`;
}

const about = (usd: number): string => (usd < 0.00005 ? formatDollars(usd) : `about ${formatDollars(usd)}`);

/** "2026-12-25" → "25 December 2026", the same everywhere: a day has no time zone. */
const day = (date: string): string => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** What an answer took, in one line that opens to all of it: the time by stage, the tokens of each call, and what they cost. */
export function Spent({ spent, metrics }: { spent: WhatItTook; metrics: AskMetrics }) {
  const { calls, cost, stages, left_today, under_way } = spent;
  const [total, tokens] = [formatTime(metrics.total_time_ms), spent.read + spent.wrote];
  const line = [total, tokens > 0 && plural(tokens, "token"), cost && about(cost.usd)].filter(Boolean);
  return (
    <p className="tabular-nums">
      <Popover
        title="What this answer took"
        className="w-96"
        trigger={<button type="button" aria-label={`${line.join(", ")}: what this answer took`} className="link relative text-start text-fg before:absolute before:-inset-x-2 before:-inset-y-3">{line.join(" · ")}</button>}
      >
        <Part title="Time">
          <Facts rows={[...stages.map(({ stage, ms }) => [STAGES[stage] ?? stage, formatTime(ms)] as const), ["In all", total]]} />
        </Part>
        {calls.length > 0 && (
          <Part title="Tokens, the pieces words are counted in">
            <Facts rows={calls.map((call) => [CALLS[call.for] ?? call.for, counted(call)] as const)} />
            {under_way > 0 && <p className="mt-1.5">{under_way === 1 ? "One call was" : `${formatNumber(under_way)} calls were`} still under way. {under_way === 1 ? "It counts, and what it takes is" : "They count, and what they take is"} in none of these numbers.</p>}
          </Part>
        )}
        {calls.length > 0 && (
          <Part title="Cost">
            <p>
              {cost
                ? <>{sentence(about(cost.usd))} at the list prices of {day(cost.prices_of)}, or less.</>
                : under_way > 0 ? "Not known, because of what was still under way." : <>No price known for {models(calls)}.</>}
            </p>
          </Part>
        )}
        {left_today !== null && <p className="mt-4 text-fg-muted">{left_today === 0 ? "You have no calls to the chat model left today." : `You have ${plural(left_today, "call")} to the chat model left today.`}</p>}
      </Popover>
      {` · found ${plural(metrics.num_context_docs, "passage")}`}
    </p>
  );
}

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="mt-4 first:mt-0"><h3 className="text-sm text-fg-muted">{title}</h3>{children}</section>;
}

const counted = ({ read, wrote }: WhatItTook["calls"][number]): string => (read + wrote > 0 ? `${formatNumber(read)} read, ${formatNumber(wrote)} written` : "not counted");

const sentence = (words: string): string => words[0].toUpperCase() + words.slice(1);

/** "gpt-oss-120b", or each of them once. */
const models = (calls: WhatItTook["calls"]): string => [...new Set(calls.map(({ model }) => (model ? modelName(model) : "this model")))].join(" and ");
