import * as React from "react";
import { SETTING_WORDS } from "@/lib/pipelines/words";

const LABELS: Readonly<Record<string, string>> = { ...Object.fromEntries(Object.entries(SETTING_WORDS).map(([id, { label }]) => [id, label])), "answer.add": "Added instructions" };

const QUOTED = "whitespace-pre-wrap border-s-2 border-border-strong ps-4 [overflow-wrap:anywhere]";

/** What a person typed into a pipeline, word for word: as text, whatever is in it, and in its own direction. */
export function TypedWords({ typed, names = {} }: {
  typed: ReadonlyArray<{ id: string; value: unknown }>;
  /** The names of files, by their ids. */
  names?: Readonly<Record<string, string>>;
}) {
  return (
    <dl className="max-w-[44rem] space-y-5">
      {typed.map(({ id, value }) => (
        <div key={id}>
          <dt className="font-semibold">{LABELS[id] ?? id}</dt>
          <dd className="mt-1.5">{shown(id, value, names)}</dd>
        </div>
      ))}
    </dl>
  );
}

function shown(id: string, value: unknown, names: Readonly<Record<string, string>>): React.ReactNode {
  if (id === "searching.only.added_after" && typeof value === "number") return <p>{new Date(value * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}</p>;
  if (Array.isArray(value)) {
    return <ul className="space-y-1">{value.map((one, n) => <li key={n} dir="auto" className={QUOTED}>{id === "searching.only.documents" ? names[String(one)] ?? "A file that is not here any more" : String(one)}</li>)}</ul>;
  }
  if (typeof value === "object" && value !== null) {
    return <ul className="space-y-1">{Object.entries(value).map(([short, long]) => <li key={short} className={QUOTED}><bdi>{short}</bdi> = <bdi>{String(long)}</bdi></li>)}</ul>;
  }
  return <blockquote dir="auto" className={QUOTED}>{String(value)}</blockquote>;
}
