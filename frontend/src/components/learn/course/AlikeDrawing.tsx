import { alike } from "@/lib/learn/course";

/** What a similarity is: the words of a question, and those of three passages with how alike each is to it, as a bar and as a number. */
export function AlikeDrawing() {
  const { question, passages } = alike();
  return (
    <div className="max-w-3xl border-t border-accent pt-5">
      <p className="font-display text-[1.25rem] italic leading-snug">{question}</p>
      <ol className="mt-4 divide-y divide-border border-y border-border">
        {passages.map(({ place, similarity, quote }) => (
          <li key={place} className="grid gap-x-6 gap-y-2 py-3.5 sm:grid-cols-[minmax(0,1fr)_11rem] sm:items-center">
            <p className="leading-relaxed">“{quote}”</p>
            <div>
              <p className="text-[0.9375rem] tabular-nums"><strong className="font-semibold">{similarity.toFixed(2)}</strong> <span className="text-fg-muted">in place {place}</span></p>
              <svg aria-hidden="true" viewBox="0 0 100 4" preserveAspectRatio="none" className="mt-1.5 block h-1.5 w-full">
                <rect width={100} height={4} fill="rgb(var(--sunken))" /><rect width={similarity * 100} height={4} fill={`rgb(var(--${place === 1 ? "accent" : "ink"}))`} />
              </svg>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
