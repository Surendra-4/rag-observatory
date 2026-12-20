"use client";

import * as React from "react";
import { ingestApi, statusApi, type IngestionResponse } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { CloseIcon, FileIcon, LockIcon, PeopleIcon } from "@/components/ui/icons";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { useAuth } from "@/lib/auth/AuthContext";
import { useUploads } from "@/lib/uploads/UploadsContext";
import { formatBytes } from "@/lib/utils/format";
import { planUpload } from "@/lib/utils/uploads";
import { DropZone } from "./DropZone";
import { IngestSummary } from "./IngestSummary";

/**
 * Add files or pasted text. They are private to whoever adds them, unless the admin shares them with everyone.
 * Chosen files are handed to the app's uploads, which go on with them wherever the person goes, so the
 * form is free again at once (`onQueued`). Pasted text is added while the form waits.
 * `onAdded`: everything chosen was added. `onPartlyAdded`: some files were added, and the rest wait in
 * the uploads dock with the reason.
 */
export function IngestForm({ onAdded, onPartlyAdded, onQueued }: { onAdded?: () => void; onPartlyAdded?: () => void; onQueued?: () => void }) {
  const uploads = useUploads();
  const isAdmin = useAuth().user?.is_admin ?? false;
  const [mode, setMode] = React.useState<"files" | "text">("files");
  const [files, setFiles] = React.useState<File[]>([]);
  const [title, setTitle] = React.useState("");
  const [text, setText] = React.useState("");
  const [split, setSplit] = React.useState(false);
  const [replace, setReplace] = React.useState(false);
  const [share, setShare] = React.useState(false);
  // Until the server says it is not hosted, plan as if it were: sending in parts works on every server.
  const [hosted, setHosted] = React.useState(true);
  const [maxUpload, setMaxUpload] = React.useState<number | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<IngestionResponse | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const dropZone = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    statusApi.getStatus().then((s) => {
      setHosted(!!s.hosted);
      setMaxUpload(s.max_upload_bytes ?? null);
    }).catch(() => {});
  }, []);

  const plan = planUpload(files, { hosted, maxUploadBytes: maxUpload });
  const ready = mode === "files" ? files.length > 0 && plan.tooBig.length === 0 : !!text.trim();

  /** The choices travel with the files; the form starts afresh for the next ones. */
  const addFiles = (reset: boolean, shared: boolean) => {
    uploads.add(plan.requests, { reset, share: shared, onAdded, onPartlyAdded });
    setFiles([]);
    setReplace(false);
    setShare(false);
    // The button just pressed is gone with the list; the drop zone takes the next files.
    dropZone.current?.focus();
    onQueued?.();
  };

  const addText = async (reset: boolean, shared: boolean) => {
    setBusy(true);
    try {
      const documents = (split ? text.split(/\n\s*\n/) : [text]).map((s) => s.trim()).filter(Boolean);
      const name = title.trim() || documents[0].split("\n")[0].slice(0, 60);
      const metadatas = documents.map((_, i) => ({ document_name: documents.length > 1 ? `${name} (${i + 1})` : name }));
      setResult(await ingestApi.ingestText({ documents, metadatas, reset, share: shared }));
      setText("");
      setTitle("");
      setReplace(false);
      setShare(false);
      onAdded?.();
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    setError(null);
    setResult(null);
    if (mode === "files") addFiles(isAdmin && replace, isAdmin && share);
    else void addText(isAdmin && replace, isAdmin && share);
  };

  const hasSomething = mode === "files" ? files.length > 0 : !!text.trim();
  return (
    <div className="space-y-4">
      {mode === "files" ? (
        <>
          <DropZone
            ref={dropZone}
            onFiles={(more) => {
              setFiles((prev) => [...prev, ...more]);
              // A new choice starts afresh, or the last summary would read as if it covered these files too.
              setResult(null);
              setError(null);
            }}
            className="min-h-[13rem]"
          />
          {files.length > 0 && (
            <ul className="divide-y divide-border rounded-card border border-border px-4">
              {files.map((f, i) => (
                <li key={`${i}-${f.name}`} className="flex items-center gap-3 py-2.5">
                  <FileIcon className="text-fg-muted" />
                  <span className="min-w-0 flex-1 truncate font-semibold" title={f.name}>{f.name}</span>
                  <span className="shrink-0 text-sm text-fg-muted">{formatBytes(f.size)}</span>
                  <button
                    type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((prev) => prev.filter((_, n) => n !== i))}
                    className="grid h-9 w-9 place-items-center rounded-full text-fg-muted hover:bg-sunken hover:text-danger"
                  >
                    <CloseIcon />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {plan.tooBig.length > 0 && (
            <p role="alert" className="break-words font-semibold text-danger">
              {plan.tooBig.map((f, i) => <React.Fragment key={i}><bdi>{f.name}</bdi> is {formatBytes(f.size)}. </React.Fragment>)}
              This site takes files up to {formatBytes(maxUpload)}.
            </p>
          )}
        </>
      ) : (
        <div className="space-y-4">
          <Field label="Title" htmlFor="paste-title"><Input id="paste-title" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} /></Field>
          <Field label="Text" htmlFor="paste-text"><Textarea id="paste-text" rows={8} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} dir="auto" autoFocus /></Field>
          {/\n\s*\n/.test(text.trim()) && <Check checked={split} onChange={setSplit} disabled={busy} label="Save each paragraph as its own file" />}
        </div>
      )}

      {hasSomething && isAdmin && (
        <div className="space-y-2.5">
          <Check checked={share} onChange={setShare} disabled={busy} label="Share with everyone on this server" />
          <Check checked={replace} onChange={setReplace} disabled={busy} label="Delete every file on this server first, other people’s too" />
        </div>
      )}
      <ErrorBox error={error} />
      {result && <IngestSummary result={result} />}

      {hasSomething && (
        <Button size="lg" onClick={submit} loading={busy} disabled={!ready} variant={isAdmin && replace ? "danger" : "primary"} className="w-full">
          {busy ? "Adding" : isAdmin && replace ? "Delete everything and add" : "Add to the library"}
        </Button>
      )}

      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-fg-muted">
        {isAdmin && share
          ? <span className="inline-flex items-center gap-2"><PeopleIcon />Everyone with an account will be able to search these.</span>
          : <span className="inline-flex items-center gap-2"><LockIcon />Only you can search what you add.</span>}
        <button type="button" disabled={busy} onClick={() => setMode(mode === "files" ? "text" : "files")} className="link text-fg">{mode === "files" ? "Paste text instead" : "Choose files instead"}</button>
      </p>
    </div>
  );
}

function Check({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (c: boolean) => void; disabled?: boolean }) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-1 h-4 w-4 shrink-0" />
      {label}
    </label>
  );
}
