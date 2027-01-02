import Link from "next/link";
import type { IngestionResponse } from "@/lib/api/types";
import { Copy, Reason } from "./FileNotes";
import { added, leftBehind, notAdded, notWhole, replaced, saidOf } from "./outcome";

/** What came of adding something, between two rules. */
export function IngestSummary({ result }: { result: IngestionResponse }) {
  const { failures, incomplete = [], already_here: copies = [], chunks } = result;
  const [sum, older, left] = [added(result), replaced(result), leftBehind(result)];
  return (
    <div role="status" className="space-y-4 border-y border-border py-4">
      <div>
        {sum && <p className="font-display text-xl leading-snug">{sum}</p>}
        {copies.length > 0 && <ul className="space-y-1">{copies.map((file, i) => <Copy key={`${i}-${file.path}`} file={file} />)}</ul>}
        {older && <p className="mt-1">{older}</p>}
        {chunks > 0 && <p className="mt-2"><Link href="/ask" className="link py-px">Ask a question</Link></p>}
      </div>
      {failures.length > 0 && <Reasons title={`${notAdded(failures.length)}:`} files={failures.map((file) => ({ ...file, said: saidOf(result, file.path) }))} />}
      {incomplete.length > 0 && <Reasons title={`${notWhole(incomplete.length)}:`} files={incomplete} />}
      {left && <p className="font-semibold text-danger">{left}</p>}
    </div>
  );
}

function Reasons({ title, files }: { title: string; files: Array<React.ComponentProps<typeof Reason>> }) {
  return (
    <div>
      <p className="font-semibold text-danger">{title}</p>
      <ul className="mt-1 space-y-2">
        {files.map((file, i) => <Reason key={`${i}-${file.path}`} {...file} />)}
      </ul>
    </div>
  );
}
