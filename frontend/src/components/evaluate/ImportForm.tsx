"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Field, Textarea } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Sheet } from "@/components/ui/Sheet";
import { room, type Imported } from "@/lib/evaluate/room";
import { formatNumber, plural } from "@/lib/utils/format";
import { NotSaved } from "./NotSaved";
import { useRoom } from "./useRoom";

/** The most characters of one import: IMPORT_CHARS in src/api/routes/test_sets.py. */
const MOST = 2_000_000;
/** How many lines are shown of what was chosen. */
const LINES = 5;

/** By its name, or by how it begins: JSON Lines has an object on every line. */
const formOf = (name: string | null, text: string): "csv" | "jsonl" => (/\.(jsonl|ndjson|json)$/i.test(name ?? "") || (!/\.(csv|tsv|txt)$/i.test(name ?? "") && /^\s*\{/.test(text)) ? "jsonl" : "csv");

/** A table of test questions from a file or from the clipboard. The server reads it, and names every line that does not fit with its reason. */
export function ImportForm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { saving } = useRoom();
  const id = React.useId();
  const input = React.useRef<HTMLInputElement>(null);
  const outcome = React.useRef<HTMLDivElement>(null);
  const [text, setText] = React.useState("");
  const [name, setName] = React.useState<string | null>(null);
  const [refusal, setRefusal] = React.useState<string | null>(null);
  const [came, setCame] = React.useState<Imported | null>(null);
  React.useEffect(() => { if (came) outcome.current?.focus(); }, [came]);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setCame(null);
    // Before it is read: four bytes are the most that a character takes.
    if (file.size > 4 * MOST) return setRefusal(`“${file.name}” is too long. One import takes up to ${formatNumber(MOST)} characters.`);
    try {
      const read = await file.text();
      setText(read);
      setName(file.name);
      setRefusal(null);
    } catch {
      setRefusal(`“${file.name}” could not be read.`);
    }
  };
  const send = async () => {
    if (text.length > MOST) return setRefusal(`This has ${formatNumber(text.length)} characters. One import takes up to ${formatNumber(MOST)}.`);
    setRefusal(null);
    const what = await room.importTable(formOf(name, text), text);
    if (!what) return;
    setCame(what);
    setText("");
    setName(null);
  };
  const close = () => { setCame(null); onClose(); };
  const lines = text.split(/\r?\n/, LINES + 1);
  return (
    <Sheet
      open={open} onClose={close} title="Import a table" description="One question a line: the question, the right answer, the file and the quoted words."
      footer={!open ? null : came ? <Button onClick={close}>Done</Button> : <><NotSaved onSaved={() => {}} />{refusal && <div className="mb-4"><FormError id="import-refusal">{refusal}</FormError></div>}<Button loading={saving} disabled={!text.trim()} onClick={() => void send()}>Import</Button></>}
    >
      {came ? <div ref={outcome} tabIndex={-1} className="focus:outline-none"><Outcome came={came} onAgain={() => setCame(null)} /></div> : (
        <div className="space-y-6">
          <div>
            <Button variant="secondary" onClick={() => input.current?.click()}>{name ? "Choose another file" : "Choose a file"}</Button>
            <input ref={input} type="file" accept=".csv,.tsv,.jsonl,.ndjson,.json,.txt" className="hidden" aria-label="A CSV or JSON Lines file" tabIndex={-1} onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
            {name && <p className="mt-2 text-[0.9375rem]">Chosen: <bdi className="font-medium">{name}</bdi></p>}
          </div>
          {name ? (
            <div>
              <p className="mb-1.5 font-semibold">How it begins</p>
              {/* As it is written: a cell that looks like a formula is only text here, and on the server too. */}
              <pre dir="auto" className="overflow-x-auto rounded border border-border bg-surface px-3.5 py-3 font-mono text-sm leading-relaxed">{lines.slice(0, LINES).join("\n")}{lines.length > LINES && "\n…"}</pre>
              <p className="mt-1.5 text-sm text-fg-muted">Read as {formOf(name, text) === "csv" ? "CSV" : "JSON Lines"}. Nothing in it is worked out: a cell that begins with =, +, - or @ stays the text it is.</p>
            </div>
          ) : (
            <Field label="Or paste the lines" htmlFor={id} wrongAs={!!refusal && !!text && "import-refusal"}>
              <Textarea id={id} rows={6} value={text} className="font-mono text-sm" onChange={(e) => { setText(e.target.value); setRefusal(null); }} />
            </Field>
          )}
          <Shape />
        </div>
      )}
    </Sheet>
  );
}

/** How the lines should look. */
function Shape() {
  return (
    <div className="space-y-3 text-[0.9375rem] text-fg-muted">
      <p className="font-semibold text-fg">What a line looks like</p>
      <pre className="overflow-x-auto rounded border border-border bg-surface px-3.5 py-3 font-mono text-sm leading-relaxed text-fg">{"question,right answer,file,quoted words\nWho wrote it?,Ada,report.pdf,Ada wrote it"}</pre>
      <p className="max-w-[56ch] text-pretty">Only the question has to be there. Two lines with the same question are one question with two quotes. The file is one of yours, by its whole name.</p>
      <p className="max-w-[56ch] text-pretty">JSON Lines has the same names: “question”, “answer”, “file” and “quote”. A test set of RAGAS works too: “user_input” and “reference”.</p>
    </div>
  );
}

function Outcome({ came: { added, problems }, onAgain }: { came: Imported; onAgain: () => void }) {
  return (
    <>
      <Note tone={added ? "success" : "warning"} title={added ? `${plural(added, "question")} added` : "No question was added"}>{problems.length ? `${plural(problems.length, "line")} did not fit and ${problems.length === 1 ? "was" : "were"} left out.` : "Every line fitted."}</Note>
      {problems.length > 0 && (
        <table className="mt-6 w-full text-[0.9375rem]">
          <caption className="sr-only">The lines that did not fit, with the reason</caption>
          <thead><tr className="border-b border-accent text-start text-sm text-fg-muted"><th scope="col" className="w-16 py-2 text-start font-medium">Line</th><th scope="col" className="py-2 text-start font-medium">Why it was left out</th></tr></thead>
          <tbody>{problems.map(({ line, message }, i) => <tr key={i} className="border-b border-border align-top"><td className="py-2 pe-3">{formatNumber(line)}</td><td className="break-words py-2">{message}</td></tr>)}</tbody>
        </table>
      )}
      <Button variant="secondary" size="sm" className="mt-6" onClick={onAgain}>Import another table</Button>
    </>
  );
}
