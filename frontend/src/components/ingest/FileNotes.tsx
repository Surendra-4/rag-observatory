import Link from "next/link";
import { ChevronIcon } from "@/components/ui/icons";
import type { AlreadyHere } from "@/lib/api/types";
import { fileAt } from "./outcome";

const Name = ({ path }: { path: string }) => <bdi className="font-display text-base italic">{fileAt(path)}</bdi>;

/** Why a file was not added, or not all of it, and what the program that read it `said`, for the admin to open. */
export function Reason({ path, what, reason, said }: { path: string; what?: string; reason: string; said?: string }) {
  return (
    <li className="break-words text-sm">
      <Name path={path} />{what && ` ${what}.`}
      <span className="block whitespace-pre-line text-fg-muted">{reason}</span>
      {said && (
        <details className="text-fg-muted">
          <summary className="min-h-8 hover:text-fg">What the program said<ChevronIcon /></summary>
          <p className="font-mono text-xs">{said}</p>
        </details>
      )}
    </li>
  );
}

/** A file whose text was in the library already, with the one that holds it. `named`: its own name stands above. */
export function Copy({ file: { path, doc_id, document_name: name }, named }: { file: AlreadyHere; named?: boolean }) {
  const same = !name || name === fileAt(path);
  return (
    <li className="break-words text-sm">
      {named ? (same ? "It is" : "Its text is") : <><Name path={path} />{same ? " is" : ": its text is"}</>} in the library already{same ? "" : ", as "}
      {!same && <Link href={`/files/${encodeURIComponent(doc_id)}`} className="link"><bdi>{name}</bdi></Link>}.
    </li>
  );
}
