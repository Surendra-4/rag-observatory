"use client";

import * as React from "react";
import { FileName } from "@/components/files/FileName";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { ChevronIcon, ProblemIcon } from "@/components/ui/icons";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Slider } from "@/components/ui/Slider";
import { TermPill } from "@/components/ui/Term";
import type { Setting, Stage } from "@/content/pipelines";
import type { Pipeline } from "@/lib/api/pipelines";
import { useAsk } from "@/lib/ask/AskContext";
import { chosenIn, isTaken, mostHere, mostOverlap, settingOf, uses, valueAt } from "@/lib/pipelines/pipeline";
import { notesAt, problemsAt, room } from "@/lib/pipelines/room";
import { SETTING_WORDS, upTo } from "@/lib/pipelines/words";
import { cn } from "@/lib/utils/cn";
import { plural } from "@/lib/utils/format";
import { useRoom, useWork } from "./useRoom";

/** How the value of the site's own pipeline is marked. Where the site makes no use of the setting, it is only where one starts. */
const marked = (site: Pipeline, id: string): string => (uses(site, id) ? "As the site does it" : "Starts at");
const SMALL = "text-sm text-fg-muted";

/** The settings that say which files are searched at all: they stand together, and closed. */
const ONLY = "searching.only.";

/** The settings of what is chosen at a stage, in the order of the options. */
function settingsHere(stage: Stage, draft: Pipeline): string[] {
  const read = chosenIn(draft, stage).flatMap((option) => option.reads);
  // They choose their option by being filled in, so they are there before it is chosen.
  const written = stage.options.flatMap(({ id, when }) => (["question.abbreviations", "answer.instructions"].includes(id) ? [when!.setting] : []));
  const always = stage.id === "answer" ? ["answer.temperature", "answer.max_tokens"] : [];
  const merged = draft.searching.by === "both";
  return [...new Set([...written, ...read, ...always])].filter((id) => {
    // The weight and what goes with it belong to the merge, and one search alone has none.
    if (["searching.constant", "searching.meaning_weight", "searching.scale"].includes(id)) return merged;
    // An amount of text takes the place of the number.
    return id !== "sent.count" || draft.sent.characters === null;
  });
}

export function Settings({ stage }: { stage: Stage }) {
  const { draft, server } = useWork();
  const ids = settingsHere(stage, draft);
  const { checked } = useRoom();
  const problems = problemsAt(checked, draft, stage.id);
  // What the page says at the setting by itself is not said twice.
  const notes = notesAt(checked, draft, stage.id).filter(({ field, message }) => SETTING_WORDS[field]?.mind?.(valueAt(draft, field) as number) !== message && !(ids.includes(field) && !isTaken(field, server)));
  return (
    <div className="space-y-6">
      {problems.length > 0 && (
        <ul className="space-y-2">
          {problems.map(({ field, message }) => (
            <li key={field + message} className="flex max-w-[50ch] gap-1.5 text-[0.9375rem] font-medium text-danger">
              <ProblemIcon className="mt-1 shrink-0" /><span className="min-w-0"><span className="sr-only">{SETTING_WORDS[field]?.label ?? field}: </span>{message}</span>
            </li>
          ))}
        </ul>
      )}
      {notes.map(({ field, message }) => <p key={field + message} className="max-w-[50ch] text-[0.9375rem]"><span className="sr-only">{SETTING_WORDS[field]?.label ?? field}: </span>{message}</p>)}
      {ids.map((id) => (isTaken(id, server) ? <Control key={id} setting={settingOf(id)} /> : <NotTaken key={id} id={id} />))}
      {stage.id === "searching" && <OnlySome />}
      {!ids.length && stage.id !== "searching" && <p className="text-fg-muted">There is nothing to set for this choice.</p>}
    </div>
  );
}

/** A setting that the chat model of this server does not take, said as an option is that this server does not have. */
function NotTaken({ id }: { id: string }) {
  const { label, term, without } = SETTING_WORDS[id];
  return (
    <div>
      <p className="mb-1 flex flex-wrap items-center gap-x-2 font-semibold text-fg-muted">{label}{term && <TermPill term={term} />}</p>
      <p className="max-w-[50ch] text-[0.9375rem] font-medium">Not available here. {without}</p>
    </div>
  );
}

/** One setting, by what it holds. */
function Control({ setting }: { setting: Setting }) {
  const { id, kind, choices } = setting;
  if (id === "vectors.model") return <ModelName />;
  if (id === "answer.add") return <Instructions />;
  if (kind === "pairs") return <Pairs setting={setting} />;
  if (kind === "choice") return <OneOf setting={setting} />;
  if (kind === "list" && choices) return <SeveralOf setting={setting} values={choices} />;
  if (setting.least === undefined || setting.most === undefined) return <PlainNumber setting={setting} />;
  return <Slides setting={setting} />;
}

function Slides({ setting }: { setting: Setting }) {
  const { draft, site, server } = useWork();
  const { id } = setting;
  const { label, term, what, says, step, from, mind } = SETTING_WORDS[id];
  const value = valueAt(draft, id) as number;
  const least = from ?? setting.least!;
  // The longest overlap goes by the size. One that is longer already, from a pipeline made elsewhere, stays where it is.
  const most = id === "cutting.overlap" ? Math.max(value, mostOverlap(draft.cutting.size)) : mostHere(setting, draft, server)!;
  const ofTheSite = valueAt(site, id);
  const within = typeof ofTheSite === "number" && ofTheSite >= least && ofTheSite <= most;
  const narrower = id !== "cutting.overlap" && most < setting.most!;
  // By steps from the least one that means something, unless the value lies between two of them.
  const fits = step && Number.isInteger(Number(((value - least) / step).toFixed(6)));
  return (
    <div>
      <Slider
        label={label} aside={term && <TermPill term={term} />} value={value} min={least} max={Math.max(most, value)} step={fits ? step : setting.kind === "whole" ? 1 : 0.01}
        onChange={(n) => room.change(id, n)} suggested={within ? ofTheSite : undefined} suggestedAs={marked(site, id)} format={says} description={what}
      />
      {typeof ofTheSite === "number" && !within && uses(site, id) && says && <p className={cn("mt-1", SMALL)}>The site uses {says(ofTheSite)}, which lies outside what can be chosen here.</p>}
      <Mind said={mind?.(value)} />
      {narrower && says && <p className={cn("mt-1 max-w-[50ch]", SMALL)}>{upTo(says(most))}</p>}
    </div>
  );
}

function OneOf({ setting: { id, choices } }: { setting: Setting }) {
  const { draft, site } = useWork();
  const { label, term, what, choices: named } = SETTING_WORDS[id];
  const ofTheSite = valueAt(site, id) as string | null;
  return (
    <div>
      <p className="mb-1 flex flex-wrap items-center gap-x-2 font-semibold">{label}{term && <TermPill term={term} />}</p>
      <SegmentedControl label={label} value={valueAt(draft, id) as string} onChange={(value) => room.change(id, value)} options={choices!.map((value) => ({ value, label: named![value] }))} />
      {ofTheSite !== null && <p className={cn("mt-2", SMALL)}>{marked(site, id)}: {named![ofTheSite].toLowerCase()}</p>}
      {what && <p className={cn("mt-1 max-w-[50ch]", SMALL)}>{what}</p>}
    </div>
  );
}

/** Any of several, each ticked by itself. */
function SeveralOf({ setting: { id }, values, name }: { setting: Setting; values: readonly string[]; name?: (value: string) => React.ReactNode }) {
  const { draft } = useWork();
  const { label, choices } = SETTING_WORDS[id];
  const now = valueAt(draft, id) as string[];
  const own = React.useId();
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 font-semibold">{label}</legend>
      <div className={cn(values.length > 6 && "max-h-64 overflow-y-auto overscroll-contain border-y border-border px-1")}>
        {values.map((value) => (
          <label key={value} htmlFor={`${own}-${value}`} className="flex min-h-11 cursor-pointer items-center gap-3 sm:min-h-9">
            <input
              id={`${own}-${value}`} type="checkbox" className="checkbox" checked={now.includes(value)}
              onChange={(e) => room.change(id, e.target.checked ? values.filter((one) => one === value || now.includes(one)) : now.filter((one) => one !== value))}
            />
            <span className="min-w-0 break-words">{name?.(value) ?? choices?.[value] ?? value}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A number that has no ends. What is typed is taken once it is one. */
function PlainNumber({ setting: { id, kind } }: { setting: Setting }) {
  const { draft, site } = useWork();
  const own = React.useId();
  const { label, term, what, mind } = SETTING_WORDS[id];
  const value = valueAt(draft, id) as number;
  const [typed, setTyped] = React.useState(String(value));
  const number = typed.trim() === "" ? NaN : Number(typed);
  const wrong = !Number.isFinite(number);
  return (
    <div>
      <Field label={label} term={term && <TermPill term={term} />} htmlFor={own} hint={<>{what} {marked(site, id)}: {String(valueAt(site, id))}.</>} error={wrong && "Write a number, such as 0.5."}>
        <Input
          id={own} type="text" inputMode="decimal" value={wrong || number === value ? typed : String(value)} className="max-w-40"
          onChange={(e) => {
            setTyped(e.target.value);
            const next = e.target.value.trim() === "" ? NaN : Number(e.target.value);
            if (Number.isFinite(next)) room.change(id, kind === "whole" ? Math.round(next) : next);
          }}
        />
      </Field>
      <Mind said={mind?.(value)} />
    </div>
  );
}

/** What has to be known of the value that a setting stands at. */
const Mind = ({ said }: { said: string | null | undefined }) => said && <p aria-live="polite" className="mt-1 max-w-[50ch] text-sm">{said}</p>;

function ModelName() {
  const { draft } = useWork();
  const id = React.useId();
  const { label, term } = SETTING_WORDS["vectors.model"];
  return (
    <Field label={label} term={term && <TermPill term={term} />} htmlFor={id} hint="As it is written on Hugging Face, with whose it is in front.">
      <Input id={id} value={draft.vectors.model} maxLength={settingOf("vectors.model").longest} spellCheck={false} autoComplete="off" onChange={(e) => room.change("vectors.model", e.target.value)} />
    </Field>
  );
}

function Instructions() {
  const { draft } = useWork();
  const id = React.useId();
  const { label, term, what } = SETTING_WORDS["answer.add"];
  const most = settingOf("answer.add").longest!;
  return (
    <Field label={label} term={term && <TermPill term={term} />} htmlFor={id} hint={<>{what} {plural(most - draft.answer.add.length, "character")} left.</>}>
      <Textarea id={id} rows={4} dir="auto" value={draft.answer.add} maxLength={most} onChange={(e) => room.change("answer.add", e.target.value)} />
    </Field>
  );
}

/** "PTO = paid time off", one on each line. A line that says nothing yet is no pair, and is said to be none. */
export function readPairs(text: string): { pairs: Record<string, string>; unread: string[] } {
  const pairs: Record<string, string> = {};
  const unread: string[] = [];
  for (const line of text.split("\n").map((one) => one.trim()).filter(Boolean)) {
    const [, short, long] = /^(.+?)\s*=\s*(.+)$/.exec(line) ?? [];
    if (short && long && short.length <= 100 && long.length <= 100) pairs[short] = long;
    else unread.push(line);
  }
  return { pairs, unread };
}

function Pairs({ setting }: { setting: Setting }) {
  const { draft } = useWork();
  const id = React.useId();
  const { label, what } = SETTING_WORDS[setting.id];
  const now = valueAt(draft, setting.id) as Record<string, string>;
  const written = (all: Record<string, string>) => Object.entries(all).map(([short, long]) => `${short} = ${long}`).join("\n");
  const [typed, setTyped] = React.useState(() => written(now));
  const { pairs, unread } = readPairs(typed);
  // Taken back, or another pipeline was opened: what is typed no longer stands for it.
  const text = written(pairs) === written(now) ? typed : written(now);
  const tooMany = Object.keys(pairs).length > setting.longest!;
  return (
    <Field
      label={label} htmlFor={id} hint={what}
      error={tooMany ? `That is more than ${setting.longest}. The first ${setting.longest} are kept.` : text === typed && unread.length > 0 && `This line has no equals sign, or a side of it is missing: “${unread[0]}”.`}
    >
      <Textarea
        id={id} rows={4} dir="auto" spellCheck={false} value={text}
        onChange={(e) => {
          setTyped(e.target.value);
          room.change(setting.id, Object.fromEntries(Object.entries(readPairs(e.target.value).pairs).slice(0, setting.longest)));
        }}
      />
    </Field>
  );
}

// ---- Only some files --------------------------------------------------- //

/** 1766620800 → "2025-12-25", in the person's own time, as a date field has it. */
export const dayOf = (seconds: number): string => {
  const date = new Date(seconds * 1000);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};
/** The last second of that day: what was added on it is not after it. */
const endOf = (day: string): number => Math.floor(new Date(`${day}T23:59:59`).getTime() / 1000);

/** A search can be kept to some files. Closed until it is wanted, because most pipelines search them all. */
function OnlySome() {
  const { draft } = useWork();
  const { library } = useAsk();
  const { only } = draft.searching;
  const inUse = [only.documents.length > 0, only.kinds.length > 0, only.labels.length > 0, only.added_after !== null, only.names_year !== null].filter(Boolean).length;
  // Closed at first, unless it does something. After that it is as the person leaves it.
  const [open] = React.useState(inUse > 0);
  const [day, year] = [React.useId(), React.useId()];
  const names = new Map(library?.map((file) => [file.doc_id, file.document_name ?? null]));
  // One that was deleted since stays in the list, or it could not be taken out.
  const documents = [...names.keys(), ...only.documents.filter((id) => !names.has(id))];
  return (
    <details open={open} className="border-y border-border py-1.5">
      <summary className="min-h-11 font-semibold">Only some files<ChevronIcon className="text-fg-muted" /><span className="font-normal text-fg-muted">{inUse ? `${inUse} in use` : "off"}</span></summary>
      <div className="space-y-6 pb-2 pt-4">
        <p className={cn("max-w-[50ch]", SMALL)}>What is left out is not searched at all. Leave everything empty to search all of your files.</p>
        {documents.length > 0 && (
          <SeveralOf setting={settingOf(`${ONLY}documents`)} values={documents} name={(id) => (names.has(id) ? <FileName name={names.get(id)} /> : "A file that is gone")} />
        )}
        <SeveralOf setting={settingOf(`${ONLY}kinds`)} values={Object.keys(SETTING_WORDS[`${ONLY}kinds`].choices!)} />
        <Field label={SETTING_WORDS[`${ONLY}added_after`].label} htmlFor={day}>
          <Input id={day} type="date" className="max-w-52" value={only.added_after === null ? "" : dayOf(only.added_after)} onChange={(e) => room.change(`${ONLY}added_after`, e.target.value ? endOf(e.target.value) : null)} />
        </Field>
        <Field label={SETTING_WORDS[`${ONLY}names_year`].label} htmlFor={year} hint="Such as 2024. Only passages with that number in their text are searched.">
          <Input
            id={year} inputMode="numeric" className="max-w-32" value={only.names_year ?? ""} maxLength={4}
            onChange={(e) => { const digits = e.target.value.replace(/\D/g, ""); room.change(`${ONLY}names_year`, Number(digits) || null); }}
          />
        </Field>
        <p className={cn("max-w-[50ch]", SMALL)}><span className="font-semibold">Labels.</span> A search can also be kept to files with a label, but there is no way yet to give a file one.</p>
      </div>
    </details>
  );
}
