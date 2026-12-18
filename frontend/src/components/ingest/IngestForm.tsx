"use client";

import * as React from "react";
import { ingestApi, statusApi, type IngestionResponse } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { CloseIcon, FileIcon, LockIcon, PeopleIcon } from "@/components/ui/icons";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { useAuth } from "@/lib/auth/AuthContext";
import { formatBytes } from "@/lib/utils/format";
import { DropZone } from "./DropZone";
import { IngestSummary } from "./IngestSummary";

const HOSTED_LIMIT = 4.5 * 1024 * 1024;

/** Add files or pasted text. They are private to whoever adds them, unless the admin shares them with everyone. */
export function IngestForm({ onAdded }: { onAdded?: () => void }) {
  const isAdmin = useAuth().user?.is_admin ?? false;
  const [mode, setMode] = React.useState<"files" | "text">("files");
  const [files, setFiles] = React.useState<File[]>([]);
  const [title, setTitle] = React.useState("");
  const [text, setText] = React.useState("");
  const [split, setSplit] = React.useState(false);
  const [replace, setReplace] = React.useState(false);
  const [share, setShare] = React.useState(false);
  const [hosted, setHosted] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<IngestionResponse | null>(null);
  const [error, setError] = React.useState<Error | null>(null);

  React.useEffect(() => {
    statusApi.getStatus().then((s) => setHosted(!!s.hosted)).catch(() => {});
  }, []);

  const size = files.reduce((sum, f) => sum + f.size, 0);
  const tooBig = hosted && mode === "files" && size > HOSTED_LIMIT;
  const ready = mode === "files" ? files.length > 0 && !tooBig : !!text.trim();

  const submit = async () => {
    const reset = isAdmin && replace;
    const shared = isAdmin && share;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      if (mode === "files") {
        setResult(await ingestApi.ingestFiles(files, reset, shared));
        setFiles([]);
      } else {
        const documents = (split ? text.split(/\n\s*\n/) : [text]).map((s) => s.trim()).filter(Boolean);
        const name = title.trim() || documents[0].split("\n")[0].slice(0, 60);
        const metadatas = documents.map((_, i) => ({ document_name: documents.length > 1 ? `${name} (${i + 1})` : name }));
        setResult(await ingestApi.ingestText({ documents, metadatas, reset, share: shared }));
        setText("");
        setTitle("");
      }
      setReplace(false);
      setShare(false);
      onAdded?.();
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  };

  const hasSomething = mode === "files" ? files.length > 0 : !!text.trim();
  return (
    <div className="space-y-4">
      {mode === "files" ? (
        <>
          <DropZone onFiles={(added) => setFiles((prev) => [...prev, ...added])} disabled={busy} className="min-h-[13rem]" />
          {files.length > 0 && (
            <ul className="divide-y divide-border rounded-card border border-border px-4">
              {files.map((f, i) => (
                <li key={`${i}-${f.name}`} className="flex items-center gap-3 py-2.5">
                  <FileIcon className="text-fg-muted" />
                  <span className="min-w-0 flex-1 truncate font-semibold" title={f.name}>{f.name}</span>
                  <span className="shrink-0 text-sm text-fg-muted">{formatBytes(f.size)}</span>
                  <button
                    type="button" disabled={busy} aria-label={`Remove ${f.name}`} onClick={() => setFiles((prev) => prev.filter((_, n) => n !== i))}
                    className="grid h-9 w-9 place-items-center rounded-full text-fg-muted hover:bg-sunken hover:text-danger"
                  >
                    <CloseIcon />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {tooBig && <p role="alert" className="font-semibold text-danger">That is {formatBytes(size)}. This site takes 4.5 MB at a time, so remove some or add them in turns.</p>}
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
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-1 h-4 w-4" />
      {label}
    </label>
  );
}
