"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { LockIcon, PeopleIcon, SearchIcon, TrashIcon } from "@/components/ui/icons";
import { Sheet } from "@/components/ui/Sheet";
import { documentsApi, type DocumentSummary } from "@/lib/api";
import { formatNumber, formatWhen, plural } from "@/lib/utils/format";
import { FileCover, fileKind, fileTitle } from "./FileCover";

/** Where a file came from, without the server's temporary upload folder. */
export function fileOrigin(path: string | null | undefined): string {
  return !path ? "Pasted text" : /vfr_upload_/.test(path) ? "Uploaded" : path;
}

/** One file up close: what it is, who can search it, and the two things to do with it. */
export function FileSheet({ file, onClose, onAsk, onDeleted }: {
  file: DocumentSummary | null;
  onClose: () => void;
  onAsk: (file: DocumentSummary) => void;
  onDeleted: (file: DocumentSummary) => void;
}) {
  // The sheet is still on screen for a moment after `file` is cleared, so keep showing the last one.
  const last = React.useRef<DocumentSummary | null>(file);
  if (file) last.current = file;
  const shown = file ?? last.current;
  const [confirming, setConfirming] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [error, setError] = React.useState<Error | null>(null);
  React.useEffect(() => {
    setConfirming(false);
    setError(null);
  }, [file]);

  const remove = async () => {
    if (!shown) return;
    setDeleting(true);
    setError(null);
    try {
      await documentsApi.deleteDocument(shown.doc_id);
      onDeleted(shown);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setDeleting(false);
    }
  };

  const title = fileTitle(shown?.document_name);
  const facts: Array<[string, React.ReactNode]> = shown ? [
    ["Type", fileKind(shown.document_name).label],
    ["Passages", formatNumber(shown.chunk_count)],
    ...(shown.added_at ? [["Added", formatWhen(shown.added_at)] as [string, React.ReactNode]] : []),
    ["From", <span key="from" className="break-all">{fileOrigin(shown.source_path)}</span>],
    ["Who can search it", shown.shared
      ? <span key="who" className="inline-flex items-center gap-1.5"><PeopleIcon />Everyone on this server</span>
      : <span key="who" className="inline-flex items-center gap-1.5"><LockIcon />Only you</span>],
  ] : [];

  return (
    <Sheet open={!!file} onClose={onClose} title={title} description={shown ? `${fileKind(shown.document_name).label} · ${plural(shown.chunk_count, "passage")}` : undefined}>
      {shown && (
        <div className="space-y-6">
          <div className="overflow-hidden rounded-card"><FileCover name={shown.document_name} wide /></div>
          <Button size="lg" className="w-full" onClick={() => onAsk(shown)}><SearchIcon />Ask about this file</Button>
          <dl>
            {facts.map(([label, value]) => (
              <div key={label} className="flex justify-between gap-6 border-b border-border py-3">
                <dt className="shrink-0 text-fg-muted">{label}</dt>
                <dd className="min-w-0 text-right font-bold">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="break-all font-mono text-sm text-fg-muted">{shown.doc_id}</p>
          <ErrorBox error={error} />
          {!shown.can_delete ? (
            <p className="text-fg-muted">Only the admin can delete a file that is shared with everyone.</p>
          ) : confirming ? (
            <div ref={(box) => box?.scrollIntoView?.({ block: "nearest" })} className="space-y-3 rounded-card bg-surface-raised p-5">
              <p className="font-bold">Delete “{title}”?</p>
              <p className="text-fg-muted">Its {plural(shown.chunk_count, "passage")} {shown.chunk_count === 1 ? "goes" : "go"} with it{shown.shared ? ", for everyone" : ""}. This can’t be undone.</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="danger" onClick={remove} loading={deleting}>Delete file</Button>
                <Button variant="secondary" onClick={() => setConfirming(false)} disabled={deleting}>Keep it</Button>
              </div>
            </div>
          ) : (
            <Button variant="warn" size="sm" onClick={() => setConfirming(true)}><TrashIcon />Delete this file</Button>
          )}
        </div>
      )}
    </Sheet>
  );
}
