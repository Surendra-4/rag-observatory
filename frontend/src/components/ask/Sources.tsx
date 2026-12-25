import { FileName } from "@/components/files/FileName";
import { Reference, References } from "@/components/ui/Reference";
import { isGone, readable } from "@/lib/utils/evidence";
import { citedIn, placeOf, type Exchange } from "./exchange";

/**
 * The sources of an answer, set under it as references; pressing one shows its passage in the panel. Those of an answer are
 * the passages it cites. One that cites nothing may rest on any of them, and a search is after all of them: there each
 * begins to say what it says.
 */
export function Sources({ exchange, open, onOpen }: { exchange: Exchange; /** The one on show. */ open: number | null; onOpen: (passage: number) => void }) {
  const { sources, mode } = exchange;
  const cited = citedIn(exchange);
  const search = mode === "passages";
  return (
    <div className="mt-4">
      <References layout={search ? "list" : "row"} className={search ? "border-y border-border py-1.5" : undefined}>
        {(cited.length ? cited : sources.map((_, i) => i + 1)).map((n) => {
          const source = sources[n - 1];
          const gone = isGone(source);
          return (
            <Reference
              key={n} n={n} title={gone ? "No longer in your files" : <FileName name={source.document_name} oneLine={!search} />} place={gone ? undefined : placeOf(source)}
              after={search && !gone ? <span className="line-clamp-2">{readable(source).text.slice(0, 240)}</span> : undefined} lit={open === n} onOpen={() => onOpen(n)}
            />
          );
        })}
      </References>
    </div>
  );
}
