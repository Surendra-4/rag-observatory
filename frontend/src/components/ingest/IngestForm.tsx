"use client";

import * as React from "react";
import { ingestApi, statusApi, type IngestionResponse } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { CloseIcon, FileIcon, LockIcon, PeopleIcon } from "@/components/ui/icons";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { useAuth } from "@/lib/auth/AuthContext";
import { formatBytes } from "@/lib/utils/format";
import { combineResults, explainFailure, planUpload } from "@/lib/utils/uploads";
import { DropZone } from "./DropZone";
import { IngestSummary } from "./IngestSummary";

/** A big file on its way up: parts sent so far out of how many (0 until the server says). */
interface Sending { name: string; sent: number; total: number }

/** Every part is in: the server is putting the file together and reading it, for as long as that takes. */
const reading = ({ sent, total }: Sending) => total > 0 && sent >= total;
const partCount = ({ sent, total }: Sending) => (total > 0 && sent < total ? `, part ${sent + 1} of ${total}` : "");

/**
 * One line under the file's own row, which already shows the whole name: the
 * name shortened to fit, the part count never split.
 */
function SendingLabel(sending: Sending) {
  return (
    <span className="flex">
      <span className="shrink-0 whitespace-pre">{reading(sending) ? "Reading " : "Sending "}</span>
      <bdi className="min-w-0 truncate">{sending.name}</bdi>
      {partCount(sending) && <span className="shrink-0 whitespace-nowrap">{partCount(sending)}</span>}
    </span>
  );
}

const submitLabel = (replacing: boolean) => (replacing ? "Delete everything and add" : "Add to the library");

/**
 * Add files or pasted text. They are private to whoever adds them, unless the admin shares them with everyone.
 * `onAdded`: everything chosen was added. `onPartlyAdded`: some files were added, and the rest wait here with the reason.
 */
export function IngestForm({ onAdded, onPartlyAdded }: { onAdded?: () => void; onPartlyAdded?: () => void }) {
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
  const [sending, setSending] = React.useState<Sending | null>(null);
  const [result, setResult] = React.useState<IngestionResponse | null>(null);
  const [error, setError] = React.useState<Error | null>(null);

  React.useEffect(() => {
    statusApi.getStatus().then((s) => {
      setHosted(!!s.hosted);
      setMaxUpload(s.max_upload_bytes ?? null);
    }).catch(() => {});
  }, []);

  const plan = planUpload(files, { hosted, maxUploadBytes: maxUpload });
  const ready = mode === "files" ? files.length > 0 && plan.tooBig.length === 0 : !!text.trim();

  const sendInParts = (file: File, reset: boolean, shared: boolean) => {
    setSending({ name: file.name, sent: 0, total: 0 });
    return ingestApi.uploadInParts(file, { reset, share: shared, onProgress: (sent, total) => setSending({ name: file.name, sent, total }) });
  };

  /**
   * One request at a time, in the planned order. If one fails the rest are not
   * sent, the summary still shows what was added, and only the files not yet
   * added stay in the list, so pressing the button again adds none twice.
   */
  const addFiles = async (reset: boolean, shared: boolean) => {
    const added: IngestionResponse[] = [];
    try {
      for (const [i, request] of plan.requests.entries()) {
        // Only the first request may empty the library; a later one would delete what the first just added.
        const first = reset && i === 0;
        const carried = request.kind === "parts" ? [request.file] : request.files;
        try {
          added.push(request.kind === "parts"
            ? await sendInParts(request.file, first, shared)
            : await ingestApi.ingestFiles(request.files, first, shared));
        } catch (e) {
          if (added.length) onPartlyAdded?.();
          // The replace box is still ticked only if this was the request meant to empty the library.
          throw explainFailure(e, carried, submitLabel(first));
        }
        setFiles((prev) => prev.filter((f) => !carried.includes(f)));
        // Emptied once already: trying again after a later failure must not do it a second time.
        if (first) setReplace(false);
      }
    } finally {
      setSending(null);
      setResult(combineResults(added));
    }
  };

  const submit = async () => {
    const reset = isAdmin && replace;
    const shared = isAdmin && share;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      if (mode === "files") {
        await addFiles(reset, shared);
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
          <DropZone
            onFiles={(more) => {
              setFiles((prev) => [...prev, ...more]);
              // A new choice starts afresh, or the last summary would read as if it covered these files too.
              setResult(null);
              setError(null);
            }}
            disabled={busy} className="min-h-[13rem]"
          />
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
          {plan.tooBig.length > 0 && (
            <p role="alert" className="break-words font-semibold text-danger">
              {plan.tooBig.map((f, i) => <React.Fragment key={i}><bdi>{f.name}</bdi> is {formatBytes(f.size)}. </React.Fragment>)}
              This site takes files up to {formatBytes(maxUpload)}.
            </p>
          )}
          {sending && (
            <ProgressBar
              value={sending.total && !reading(sending) ? (sending.sent / sending.total) * 100 : null}
              label={<SendingLabel {...sending} />}
              name={`${reading(sending) ? "Reading" : "Sending"} ${sending.name}${partCount(sending)}`}
            />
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
          {busy ? "Adding" : submitLabel(isAdmin && replace)}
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
