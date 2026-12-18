import Link from "next/link";
import type { IngestionResponse } from "@/lib/api";
import { plural } from "@/lib/utils/format";

export function IngestSummary({ result: { successes, failures, chunks } }: { result: IngestionResponse }) {
  return (
    <div role="status" className="space-y-3 rounded-card border border-border bg-surface-raised p-4">
      <p className="text-lg font-semibold">
        {successes.length === 0 ? "Nothing was added." : chunks === 0 ? "No new text was found, so nothing changed." : <>Added {plural(successes.length, "file")}. <Link href="/ask" className="link">Ask a question</Link></>}
      </p>
      {failures.length > 0 && (
        <div>
          <p className="font-semibold text-danger">{plural(failures.length, "file")} couldn’t be read:</p>
          <ul className="mt-1 space-y-2">
            {failures.map((f, i) => (
              <li key={`${i}-${f.path}`} className="break-words text-sm">
                <span className="font-semibold">{f.path.split(/[\\/]/).pop()}</span>
                <span className="block whitespace-pre-line text-fg-muted">{f.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
