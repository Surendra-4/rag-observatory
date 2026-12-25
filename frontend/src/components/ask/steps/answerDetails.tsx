import * as React from "react";
import { ScoreBar } from "@/components/charts/ScoreBar";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { Facts } from "@/components/ui/Section";
import { Term, TermPill } from "@/components/ui/Term";
import { StepPart } from "@/components/ui/Thread";
import type { AskMetrics } from "@/lib/api";
import type { AnswerStep, Message, PromptStep, SearchSteps } from "@/lib/api/steps";
import type { GlossaryId } from "@/lib/learn/glossary";
import { termOf } from "@/lib/learn/terms";
import { formatNumber, plural } from "@/lib/utils/format";
import { endingOf } from "./making";
import { isLimit, passagesIn, roomIn, settingsIn } from "./prompt";
import { Known } from "./words";

const ROLES: Record<Message["role"], string> = { system: "System message", user: "User message", assistant: "Assistant message" };

/** Where the glossary explains a setting that a provider was sent. The limit has many names, so it is not in here. */
const SETTINGS: Partial<Record<string, GlossaryId>> = {
  temperature: "temperature",
  stream: "stream",
  reasoning_effort: "reasoning-effort",
  effort: "reasoning-effort",
  include_usage: "include-usage",
  fallbacks: "fallbacks",
};

/** A setting by its plain name, with the provider's own beside it. One that is not known here has only that. */
function SettingName({ name }: { name: string }) {
  const id = isLimit(name) ? "max-tokens" : SETTINGS[name];
  return id ? <Term {...termOf(id)} term={name} /> : <code className="font-mono text-sm">{name}</code>;
}

function settingValue(name: string, value: unknown): React.ReactNode {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return `${formatNumber(value)}${isLimit(name) ? "\u00a0tokens" : ""}`;
  return typeof value === "string" ? value : <code className="font-mono text-sm">{JSON.stringify(value)}</code>;
}

export function PromptDetail({ prompt, steps }: { prompt: PromptStep; steps: SearchSteps }) {
  const marks = prompt.messages.map((message) => passagesIn(message.content, steps));
  const [marked, all] = [marks.flat().length, steps.sent_on.passages.length];
  return (
    <>
      <StepPart title="What the chat model was given" aside={marked === all ? "The passages are marked" : marked > 0 ? `${marked} of the ${all} passages are marked` : "The passages could not be marked"}>
        <div className="space-y-3">
          {prompt.messages.map((message, i) => (
            <React.Fragment key={i}>
              <CodeBlock label={ROLES[message.role]} text={message.content} marks={marks[i]} />
              {message.chars !== undefined && <p className="text-sm text-fg-muted">This is the beginning of what was sent: {plural(message.chars, "character")} in all.</p>}
            </React.Fragment>
          ))}
        </div>
      </StepPart>
      <StepPart title="Where it went">
        <Facts
          rows={[
            ["Provider", prompt.provider_label ?? prompt.provider], ["Model", prompt.model],
            ...settingsIn(prompt.settings).map(([name, value]): [React.ReactNode, React.ReactNode] => [<SettingName key={name} name={name} />, settingValue(name, value)]),
          ]}
        />
      </StepPart>
    </>
  );
}

export function AnswerDetail({ answer, prompt, metrics }: { answer: AnswerStep; prompt?: PromptStep; metrics: AskMetrics | null }) {
  const { tokens } = answer;
  const room = prompt ? roomIn(prompt.settings) : null;
  const wrote = answer.ended === "complete" || answer.ended === "cut_short";
  const times = metrics && [["Finding the passages", metrics.retrieval_time_ms], [wrote ? "Writing the answer" : "Waiting for the model", metrics.generation_time_ms], ["In all", metrics.total_time_ms]] as const;
  return (
    <>
      <Known
        rows={[
          ["How it ended", wrote ? endingOf(answer) : null], // else the line of the step has said why
          ["In the provider’s own word", answer.stop_reason && <code className="font-mono text-sm">{answer.stop_reason}</code>],
          ["Written by", answer.model],
        ]}
      />
      {tokens && (
        <StepPart title="Word pieces" aside={<TermPill {...termOf("token")} />}>
          <Known
            rows={[
              ["It read", tokens.prompt && formatNumber(tokens.prompt)],
              ["It wrote", tokens.answer && <React.Fragment key="wrote">{formatNumber(tokens.answer)}{room !== null && <span className="font-normal text-fg-muted"> of at most {formatNumber(room)}</span>}</React.Fragment>],
              ["Of those, thinking first", tokens.thinking && formatNumber(tokens.thinking)],
            ]}
          />
        </StepPart>
      )}
      {times && (
        <StepPart title="Time">
          <dl className="space-y-2">
            {times.map(([name, ms]) => (
              <div key={name} className="grid grid-cols-[9.5rem_minmax(0,1fr)] items-center gap-x-4">
                <dt className="text-fg-muted">{name}</dt>
                <dd><ScoreBar label="time" ms={ms} max={metrics.total_time_ms} /></dd>
              </div>
            ))}
          </dl>
        </StepPart>
      )}
    </>
  );
}
