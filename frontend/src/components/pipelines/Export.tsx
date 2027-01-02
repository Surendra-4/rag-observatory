"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field, Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Sheet } from "@/components/ui/Sheet";
import { pipelinesApi } from "@/lib/api";
import type { ExportedPipeline, Pipeline } from "@/lib/api/pipelines";
import { keepAsFile, nearIn } from "@/lib/pipelines/exporting";
import { fitsInALink, linkTo, typedIn, withoutTyped } from "@/lib/pipelines/link";
import { count } from "@/lib/usage";
import { asError } from "@/lib/utils/asError";
import { TypedWords } from "./TypedWords";

export interface Exported {
  /** Of the pipeline as it is saved. Null: it never was. */
  id: string | null;
  /** As it is on the page now. */
  pipeline: Pipeline;
  /** Whether that is what is saved. */
  saved: boolean;
  /** The names of the person's files, by their ids. */
  names?: Readonly<Record<string, string>>;
}

/** The two buttons beside the title of Build: take the pipeline elsewhere, and share it. */
export function ExportButtons(exported: Exported) {
  const [open, setOpen] = React.useState<"elsewhere" | "link" | null>(null);
  const close = () => setOpen(null);
  // Each opening begins anew: what was ticked for one pipeline is not ticked for the next.
  const [times, setTimes] = React.useState(0);
  const show = (what: "elsewhere" | "link") => { setTimes((n) => n + 1); setOpen(what); };
  return (
    <>
      <Button variant="secondary" onClick={() => show("elsewhere")}>Take it elsewhere</Button>
      <Button variant="secondary" onClick={() => show("link")}>Share a link</Button>
      <Elsewhere key={`elsewhere-${times}`} open={open === "elsewhere"} onClose={close} {...exported} />
      <Sheet open={open === "link"} onClose={close} title="Share a link" description="Whoever opens it sees what the pipeline does, and can take a copy of it.">
        {open === "link" && <ALink key={times} {...exported} />}
      </Sheet>
    </>
  );
}

// ---- What a person typed ------------------------------------------------- //

/** What was typed, listed before it leaves, with the box that lets it. Nothing where there is none. */
function Typed({ title, typed, names, note, tick }: {
  title: string; typed: ReturnType<typeof typedIn>; names?: Exported["names"]; note: string;
  tick?: { label: string; on: boolean; change: (on: boolean) => void };
}) {
  const id = React.useId();
  if (!typed.length) return null;
  return (
    <section aria-labelledby={id} className="border-t border-border pt-5">
      <h3 id={id} className="font-display text-[1.375rem] leading-tight">{title}</h3>
      <p className="mb-4 mt-1.5 text-fg-muted">{note}</p>
      <TypedWords typed={typed} names={names} />
      {tick && <Checkbox checked={tick.on} onChange={tick.change} label={tick.label} className="mt-5" />}
    </section>
  );
}

// ---- As a file or as code ------------------------------------------------ //

const FORMS = [
  { as: "file", name: "A file", what: "Every setting, as JSON. This site reads it back, and so does a copy of it on your own computer." },
  { as: "langchain", name: "LangChain", what: "One file of Python that cuts, searches and answers as this pipeline does, with LangChain." },
  { as: "llamaindex", name: "LlamaIndex", what: "The same with LlamaIndex." },
] as const;
type Form = (typeof FORMS)[number]["as"];

function Elsewhere({ open, onClose, id, pipeline, saved, names }: Exported & { open: boolean; onClose: () => void }) {
  const [as, setAs] = React.useState<Form>("file");
  const [withTyped, setWithTyped] = React.useState(false);
  const [made, setMade] = React.useState<ExportedPipeline | null>(null);
  const [making, setMaking] = React.useState(false);
  const [error, setError] = React.useState<Error | null>(null);
  const group = React.useId();
  // What is shown is always what is chosen above it. An answer to an earlier choice is dropped.
  const asked = React.useRef(0);
  const change = (does: () => void) => { asked.current += 1; does(); setMade(null); setMaking(false); setError(null); };

  const make = async () => {
    const now = ++asked.current;
    setMaking(true);
    setError(null);
    try {
      const got = await pipelinesApi.exportPipeline(id!, as, withTyped ? "with" : "without");
      if (asked.current !== now) return;
      if (got.text === null || got.file_name === null) throw new Error("There is more in this pipeline that you typed than this page shows. Load it again, and look through it first.");
      setMade(got);
      count("pipeline_exported", { kind: as });
    } catch (problem) {
      if (asked.current === now) setError(asError(problem));
    }
    if (asked.current === now) setMaking(false);
  };

  const text = made?.text;
  const near = text && as !== "file" ? nearIn(text) : [];
  return (
    <Sheet
      open={open} onClose={onClose} title="Take it elsewhere" description="As a file for this site, or as Python that does the same on your own computer."
      // One and the same button all the way, so that the keyboard keeps its place.
      footer={(
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button loading={making} disabled={!saved || id === null} onClick={() => (made ? keepAsFile(made.file_name!, made.text!, as) : void make())}>{made ? "Download" : "Make it"}</Button>
          <p role="status" className="min-w-0 break-words text-sm font-medium">{made ? `${made.file_name} is ready.${near.length ? " What only comes close there is said above." : ""}` : ""}</p>
        </div>
      )}
    >
      <div className="space-y-6">
        <fieldset>
          <legend className="mb-2 font-semibold">What should it become?</legend>
          <div className="divide-y divide-border border-t border-border">
            {FORMS.map((form) => (
              <label key={form.as} className="flex cursor-pointer items-start gap-3 py-3.5">
                <input type="radio" name={group} checked={as === form.as} onChange={() => change(() => setAs(form.as))} className="relative mt-1 h-4 w-4 shrink-0" />
                <span className="min-w-0"><span className="font-semibold">{form.name}</span><span className="block text-pretty text-sm text-fg-muted">{form.what}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
        {as !== "file" && <p className="text-pretty text-fg-muted">The file says at its top what does the same there, what goes along as a function of ours, and what is only close. It reads the key of the chat model from your environment and holds none. Parts of it are from this project and stay under its license, as its first lines say.</p>}
        {near.length > 0 && (
          <Note title={near.length === 1 ? "One choice only comes close there" : `${near.length} choices only come close there`}>
            <dl className="mt-1.5 space-y-3">
              {near.map(({ name, says }) => <div key={name}><dt className="font-semibold">{name}</dt><dd className="text-pretty">{says}</dd></div>)}
            </dl>
          </Note>
        )}
        <Typed
          title="What you typed" typed={typedIn(pipeline)} names={names} note="Your own words, and what names your files. It is left out unless you tick the box."
          tick={{ label: "Put these into it", on: withTyped, change: (on) => change(() => setWithTyped(on)) }}
        />
        {!saved && <Note tone="warning" title="Save your changes first">What leaves is the pipeline as it is saved.</Note>}
        <ErrorBox error={error} title="It could not be made" />
        {typeof text === "string" && <CodeBlock label={made!.file_name ?? ""} text={text} lines={18} />}
      </div>
    </Sheet>
  );
}

// ---- As a link ----------------------------------------------------------- //

/** All of a field that is only read. Safari empties what was marked once the press that gave it the focus is over, and an iPhone marks nothing by `select()`. */
const markAll = (field: HTMLInputElement) => field.setSelectionRange(0, field.value.length);

function ALink({ pipeline, names }: Exported) {
  const [withTyped, setWithTyped] = React.useState(false);
  const [state, setState] = React.useState<"" | "copied" | "failed">("");
  const id = React.useId();
  const field = React.useRef<HTMLInputElement>(null);
  const typed = typedIn(pipeline);
  const link = linkTo(withTyped ? pipeline : withoutTyped(pipeline));

  const copy = async () => {
    // Without permission, or without https, there is no clipboard.
    const worked = await Promise.resolve().then(() => navigator.clipboard.writeText(link)).then(() => true, () => false);
    setState(worked ? "copied" : "failed");
    if (worked) count("pipeline_exported", { kind: "link" });
    else if (field.current) { field.current.focus(); markAll(field.current); }
  };

  return (
    <div className="space-y-6">
      <Field label="The link" htmlFor={id} hint="The settings stand in the link itself, and the site is not told. So it cannot be taken back, and later changes of yours do not reach it.">
        <Input ref={field} id={id} readOnly value={link} spellCheck={false} className="font-mono text-sm" onFocus={(e) => markAll(e.currentTarget)} onClick={(e) => { const pressed = e.currentTarget; window.setTimeout(() => markAll(pressed)); }} />
      </Field>
      <div>
        <Button onClick={() => void copy()}>Copy the link</Button>
        <p role="status" className="mt-2 text-sm font-medium">{{ "": "", copied: "The link is copied.", failed: "It could not be copied. It is selected above, so you can copy it yourself." }[state]}</p>
      </div>
      <Typed
        title="What you typed" typed={typed.filter((one) => fitsInALink(one.id))} note="Your own words. They are left out unless you tick the box, and then anyone who has the link can read them."
        tick={{ label: "Put these words into the link", on: withTyped, change: (on) => { setWithTyped(on); setState(""); } }}
      />
      <Typed title="What stays here" typed={typed.filter((one) => !fitsInALink(one.id))} names={names} note="A link never holds your files, a day, or the name of the pipeline." />
    </div>
  );
}
