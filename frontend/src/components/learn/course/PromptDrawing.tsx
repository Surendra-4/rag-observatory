import { promptOf } from "./promptOf";

/** A prompt as the chat model gets it, taken apart: the rules, the passages with their numbers, and the question. */
export function PromptDrawing() {
  return (
    <ol className="max-w-3xl divide-y divide-border border-b border-t border-b-border border-t-accent">
      {promptOf().map(({ name, says, lines }, i) => (
        <li key={name} className="grid gap-x-8 gap-y-2 py-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
          <div>
            <p className="flex items-baseline gap-2 font-semibold"><span aria-hidden="true" className="numeral lining-nums">{i + 1}</span>{name}</p>
            <p className="mt-0.5 text-[0.9375rem] leading-normal text-fg-muted">{says}</p>
          </div>
          <div className="min-w-0 space-y-2.5 text-[0.9375rem] leading-relaxed">{lines.map((line) => <p key={line} className="break-words">{line}</p>)}</div>
        </li>
      ))}
    </ol>
  );
}
