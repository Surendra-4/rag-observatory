import { COLUMNS, READ } from "@/lib/learn/reading";

/** A page in two columns, and the text that two readers get out of it. */
export function ReadingOrder() {
  return (
    <div className="grid max-w-3xl gap-x-12 gap-y-7 sm:grid-cols-[20rem_minmax(0,1fr)]">
      <div className="grid grid-cols-2 gap-x-4 self-start border border-border-strong bg-surface px-4 py-4 text-[0.8125rem] leading-relaxed max-sm:max-w-[20rem]">
        {COLUMNS.map((lines) => <p key={lines[0]}>{lines.map((line) => <span key={line} className="block whitespace-nowrap">{line} </span>)}</p>)}
      </div>
      <ul className="space-y-5">
        {READ.map(({ name, text }) => (
          <li key={name}>
            <p className="font-semibold">{name}</p>
            <p className="mt-1 border-t border-border pt-2 text-[0.9375rem] leading-relaxed">{text}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
