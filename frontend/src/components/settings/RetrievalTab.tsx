"use client";

import * as React from "react";
import { ErrorBox } from "@/components/ui/ErrorBox";
import type { RewordingMethod } from "@/components/learn/ServerFacts";
import { CheckIcon, MinusIcon, ProblemIcon } from "@/components/ui/icons";
import { Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Waiting } from "@/components/ui/Section";
import { Panel } from "@/components/ui/Page";
import { Term, TermPill } from "@/components/ui/Term";
import { Toggle } from "@/components/ui/Toggle";
import { runtimeConfigApi } from "@/lib/api";
import type { SetupStep } from "@/lib/api/study";
import type { RuntimeConfigResponse } from "@/lib/api/types";
import { useSetup } from "@/lib/hooks/useSetup";
import type { GlossaryId } from "@/lib/learn/glossary";
import { termOf } from "@/lib/learn/terms";
import { asError } from "@/lib/utils/asError";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";
import { Line, LINES } from "./Lines";

/*
 * The settings of a search that apply to the running server at once, without a rebuild. Their keys are
 * those of LiveQuerySettings in src/runtime_config.py: the server refuses a change that names any other.
 */

const SWITCHES = [
  { key: "reranker_enabled", step: "second_reading", id: "reranker", hint: "A second model reads the best passages again and puts them in a better order, which takes a little longer." },
  { key: "expansion_enabled", step: "question_rewriting", id: "query-expansion", hint: "The chat model puts the question in other ways, which finds more but makes every search wait for it." },
] as const satisfies readonly { key: string; step: SetupStep; id: GlossaryId; hint: string }[];

/** How the chat model can reword a question. `count` is how many it writes, `most` what the server takes. */
const METHODS = [
  {
    method: "multi_query", id: "multi-query", count: "expansion_multi_query_count", label: "How many other wordings", most: 10,
    hint: "Finds passages that put things in other words than the question, but a wording can stray from what was meant.",
  },
  {
    method: "hyde", id: "hyde", count: "expansion_hyde_count", label: "How many imagined answers", most: 5,
    hint: "Finds passages that are like an answer the chat model makes up, but a wrong guess leads astray.",
  },
] as const satisfies readonly { method: RewordingMethod; id: GlossaryId; count: string; label: string; most: number; hint: string }[];

const NUMBERS = [
  { key: "retrieval_candidates_per_modality", id: "candidates", hint: "How deep the word and meaning searches look.", min: 1, max: 200 },
  { key: "retrieval_rrf_k", id: "rrf-k", hint: "Higher makes first place count for less.", min: 1, max: 1000 },
] as const satisfies readonly { key: string; id: GlossaryId; hint: string; min: number; max: number }[];

type Live = Record<string, unknown>;

/** The last change: which setting, and how it went. It is told on the line of that setting. */
type Change = { key: string; state: "saving" | "saved" } | { key: string; state: "failed"; error: Error; again: () => void };

/** What a line needs to change its setting and to tell how that went. */
interface Saving {
  change: Change | null;
  save: (key: string, value: unknown) => void;
}

/** `onChanged` is called once a setting has been saved. */
export function RetrievalTab({ onChanged }: { onChanged?: () => void }) {
  /** With `problem`, some of what was saved before is not in use. A change writes over that. */
  const [saved, setSaved] = React.useState<Pick<RuntimeConfigResponse, "live" | "problem"> | null>(null);
  const live = saved?.live;
  /** Why the settings are not here, if they are not. */
  const [unread, setUnread] = React.useState<Error | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [change, setChange] = React.useState<Change | null>(null);
  const { setup, loading: asking, error: unknown, reload } = useSetup();

  const load = React.useCallback(async () => {
    setLoading(true);
    setUnread(null);
    try {
      setSaved(await runtimeConfigApi.getRuntimeConfig());
    } catch (e) {
      setUnread(asError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const save = async (key: string, value: unknown) => {
    setChange({ key, state: "saving" });
    try {
      setSaved(await runtimeConfigApi.patchLive({ [key]: value }));
      setChange({ key, state: "saved" });
      onChanged?.();
    } catch (e) {
      setChange({ key, state: "failed", error: asError(e), again: () => void save(key, value) });
    }
  };

  // Until the server has said what it leaves out, a switch that it would refuse looks like any other.
  if ((loading && !live) || (asking && !setup)) return <Waiting label="Loading search settings" />;
  const saving: Saving = { change, save: (key, value) => void save(key, value) };

  return (
    <div className="space-y-6">
      <ErrorBox title="The search settings did not load" error={unread} onRetry={load} />
      {/* Without it nothing here says why the server would refuse a switch. */}
      <ErrorBox title="What this server leaves out could not be loaded, so it may refuse a switch here." error={unknown} onRetry={reload} />
      {saved?.problem && <Note tone="warning">{saved.problem}</Note>}
      {live && (
        <>
          <Panel title="How files are searched" description="A change counts from the next search on. Nothing needs rebuilding.">
            <ul className={LINES}>
              {SWITCHES.map(({ key, step, id, hint }) => {
                const left = setup?.left_out.find((one) => one.step === step);
                // Without a model for it the server refuses to turn the second reading on. Rewording it lets you turn on whatever is missing.
                if (step === "second_reading" && left?.reason === "not_installed") {
                  return <Line key={key} as="li" name={<Name id={id} hint={hint} />}><LeftOut>{left.why}</LeftOut></Line>;
                }
                return (
                  <SwitchLine key={key} of={key} id={id} hint={hint} on={!!live[key]} saving={saving} onChange={(on) => saving.save(key, on)}>
                    {/* The switch itself says that something is turned off. While the server is asked again, what it said before may no longer hold. */}
                    {left && left.reason !== "switched_off" && !asking && <LeftOut>{left.why}</LeftOut>}
                  </SwitchLine>
                );
              })}
            </ul>
          </Panel>
          {/* Off, there is nothing for these to steer. */}
          {!!live.expansion_enabled && <Rewording live={live} saving={saving} />}
          <Panel title="Shortlist and merging" description="A number is saved when you leave its field.">
            <ul className={LINES}>
              {NUMBERS.map(({ key, id, hint, min, max }) => (
                <NumberLine key={key} of={key} id={id} label={termOf(id).name} term={<TermPill {...explained(id, hint)} />} min={min} max={max} value={Number(live[key])} saving={saving} />
              ))}
            </ul>
          </Panel>
          {/* For screen readers, in one place that is always there. To the eye it is told on the line that was changed. */}
          <p role="status" className="sr-only">{change?.state === "saving" ? "Saving" : change?.state === "saved" ? "Saved" : ""}</p>
        </>
      )}
    </div>
  );
}

/** The ways to reword a question. One of them stays on: with none, rewording would be on and do nothing. */
function Rewording({ live, saving }: { live: Live; saving: Saving }) {
  const used = live.expansion_strategies as string[];
  /** Both ways are one setting on the server. What is told of it is told on the line that was pressed. */
  const [pressed, setPressed] = React.useState<string | null>(null);
  const use = (method: string, on: boolean) => {
    setPressed(method);
    saving.save("expansion_strategies", METHODS.map((one) => one.method).filter((one) => (one === method ? on : used.includes(one))));
  };
  return (
    <Panel title="How a question is reworded" description="A number is saved when you leave its field.">
      <ul className={LINES}>
        {METHODS.map(({ method, id, count, label, most, hint }) => {
          const on = used.includes(method);
          const last = on && used.length === 1;
          return (
            <React.Fragment key={method}>
              <SwitchLine of={pressed === method ? "expansion_strategies" : method} id={id} hint={hint} on={on} locked={last} saving={saving} onChange={(next) => use(method, next)}>
                {last && <p className="pb-2 text-sm text-fg-muted">It stays on while the other one is off.</p>}
              </SwitchLine>
              <NumberLine of={count} id={id} label={label} min={1} max={most} value={Number(live[count])} disabled={!on} saving={saving} className="ps-6" />
            </React.Fragment>
          );
        })}
      </ul>
    </Panel>
  );
}

/** A setting's entry in the glossary, with what the setting trades before what the word means. */
function explained(id: GlossaryId, hint: string) {
  const { explanation, ...entry } = termOf(id);
  return { ...entry, explanation: { ...explanation, text: <><p>{hint}</p><p className="mt-2 text-fg-muted">{explanation.text}</p></> } };
}

/** The plain name of a setting and its usual term, which explains it when it is pressed. */
function Name({ id, hint }: { id: GlossaryId; hint: string }) {
  return <Term {...explained(id, hint)} className="font-semibold" />;
}

/** A setting that is on or off. One that is `locked` cannot be changed now, and is as much on as any other. */
function SwitchLine({ of, id, hint, on, locked, saving, onChange, children }: {
  /** Its key on the server, by which a change is known as its own. */
  of: string; id: GlossaryId; hint: string; on: boolean; locked?: boolean; saving: Saving; onChange: (on: boolean) => void; children?: React.ReactNode;
}) {
  const toggle = <Toggle checked={on} disabled={saving.change?.state === "saving" || locked} label={termOf(id).name} onChange={onChange} />;
  return (
    <Line
      as="li" name={<Name id={id} hint={hint} />}
      value={<><Told change={saving.change} of={of} /><span aria-hidden="true" className="w-7 text-end text-fg-muted">{on ? "On" : "Off"}</span></>}
      control={locked ? <span className="shrink-0 [&>button]:!opacity-100">{toggle}</span> : toggle}
    >
      {children}
      <Failed change={saving.change} of={of} />
    </Line>
  );
}

/** A setting that is a whole number, saved when its field is left. `term` goes beside its name. */
function NumberLine({ of, id, label, term, value, min, max, disabled, saving, className }: {
  of: string; id: string; label: string; term?: React.ReactNode; value: number; min: number; max: number; disabled?: boolean; saving: Saving; className?: string;
}) {
  const [typed, setTyped] = React.useState(String(value));
  const [refused, setRefused] = React.useState(false);
  React.useEffect(() => setTyped(String(value)), [value]);

  const commit = () => {
    const n = Number(typed);
    const fits = Number.isInteger(n) && n >= min && n <= max;
    setRefused(!fits);
    if (fits && n !== value) saving.save(of, n);
  };

  return (
    <Line
      as="li" className={className}
      name={<span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1"><label htmlFor={id} className={cn(!!term && "font-semibold")}>{label}</label>{term}</span>}
      value={<><Told change={saving.change} of={of} /><span id={`${id}-range`} className={cn("text-sm tabular-nums text-fg-muted", saving.change?.key === of && "max-sm:sr-only")}>{min}{"\u00a0to\u00a0"}{formatNumber(max)}</span></>}
      control={
        <span className="block w-24 shrink-0">
          <Input
            id={id} type="number" min={min} max={max} value={typed} disabled={saving.change?.state === "saving" || disabled} className="text-end tabular-nums"
            aria-invalid={refused || undefined} aria-describedby={cn(refused && `${id}-error`, `${id}-range`)}
            onChange={(e) => setTyped(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          />
        </span>
      }
    >
      {refused && (
        <p id={`${id}-error`} role="alert" className="flex items-start justify-end gap-1.5 pb-2 text-sm font-semibold text-danger">
          <ProblemIcon className="mt-0.5 shrink-0" />Not saved. Type a whole number from {min} to {formatNumber(max)}.
        </p>
      )}
      <Failed change={saving.change} of={of} />
    </Line>
  );
}

/** Beside the control that was used: that its change is on its way, or saved. */
function Told({ change, of }: { change: Change | null; of: string }) {
  if (change?.key !== of || change.state === "failed") return null;
  return (
    <span aria-hidden="true" className={cn("inline-flex items-center gap-1.5 text-sm font-semibold", change.state === "saved" ? "text-success" : "text-fg-muted")}>
      {change.state === "saved" ? <><CheckIcon />Saved</> : "Saving…"}
    </span>
  );
}

/** Under the setting that could not be changed: why, and the same change again. */
function Failed({ change, of }: { change: Change | null; of: string }) {
  if (change?.key !== of || change.state !== "failed") return null;
  return <ErrorBox title="Saving it did not finish" error={change.error} onRetry={change.again} className="mb-2 mt-1" />;
}

function LeftOut({ children }: { children: React.ReactNode }) {
  return (
    <p className="max-w-[62ch] pb-2 text-sm text-fg-muted">
      <span className="me-2 inline-flex items-center gap-1.5 font-semibold text-fg"><MinusIcon />Left out</span>
      {children}
    </p>
  );
}
