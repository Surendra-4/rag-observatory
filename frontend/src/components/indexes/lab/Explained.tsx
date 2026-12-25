/** Explanations that both the Indexes room and the lab on the home page show, in the words of `lib/learn`. */

import type { IndexKind } from "@/lib/lab/types";
import { GLOSSARY } from "@/lib/learn/glossary";
import { ASPECTS, INDEXES, settingText, type Aspect, type MeasureKey } from "@/lib/learn/indexes";

/** How an index searches, as numbered steps. */
export const HowItSearches = ({ kind }: { kind: IndexKind }) => (
  <ol className="mt-1.5 max-w-[50ch] list-outside list-decimal space-y-1 ps-5 marker:font-semibold marker:text-fg-muted">
    {INDEXES[kind].search.map((step) => <li key={step} className="ps-1">{step}</li>)}
  </ol>
);

/** What raising a setting does to each thing that an index is judged by. `setting` is its key. */
export const RaisingIt = ({ setting }: { setting: string }) => (
  <>
    <p className="font-semibold">Raising it</p>
    <dl className="mt-1 space-y-1.5">
      {(Object.keys(ASPECTS) as Aspect[]).map((aspect) => (
        <div key={aspect}><dt className="inline font-semibold">{ASPECTS[aspect]}: </dt><dd className="inline">{settingText(setting).raising[aspect].text}</dd></div>
      ))}
    </dl>
  </>
);

/** What each of these numbers says, with its usual name. */
export const WhatIsMeasured = ({ measures }: { measures: readonly (MeasureKey | "p95")[] }) => (
  <dl className="space-y-3">
    {measures.map((id) => (
      <div key={id}>
        <dt className="font-semibold">{GLOSSARY[id].name} <span className="font-normal text-fg-muted">{GLOSSARY[id].term}</span></dt>
        <dd>{GLOSSARY[id].definition}</dd>
      </div>
    ))}
  </dl>
);
