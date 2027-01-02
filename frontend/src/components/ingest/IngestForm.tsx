"use client";

import * as React from "react";
import Link from "next/link";
import { ingestApi, type IngestionResponse } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { IconButton } from "@/components/ui/IconButton";
import { ChevronIcon, CloseIcon, FileIcon, LockIcon, PeopleIcon, TrashIcon } from "@/components/ui/icons";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { roomFor } from "@/lib/ask/question";
import { useAuth } from "@/lib/auth/AuthContext";
import { peopleSignIn } from "@/lib/auth/peopleSignIn";
import { useUploads } from "@/lib/uploads/UploadsContext";
import { asError } from "@/lib/utils/asError";
import { cn } from "@/lib/utils/cn";
import { formatBytes } from "@/lib/utils/format";
import { planUpload } from "@/lib/utils/uploads";
import { DropZone } from "./DropZone";
import { IngestSummary } from "./IngestSummary";
import { addFromServer } from "./serverPaths";
import { useStatus } from "./useStatus";

/** The ways to add something. The paths of files that lie on the server are for the admin of a server of one's own. */
type Way = "files" | "text" | "paths";
const TO: Record<Way, string> = { files: "Choose files instead", text: "Paste text instead", paths: "Add files that are on the server" };

/** One path a line, as they were typed. */
const pathsIn = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

/**
 * Add files or pasted text. They are private to whoever adds them. Only where nobody signs in can one be shared with
 * everyone: where people do, every file belongs to the account that adds it, and the server refuses a shared one.
 * Chosen files are handed to the app's uploads, which go on with them wherever the person goes, so the
 * form is free again at once (`onQueued`). Pasted text is added while the form waits.
 * `onAdded`: everything chosen was added. `onPartlyAdded`: some files were added, and the rest wait in
 * the uploads dock with the reason. `wide`: it is what its page is for, and has the width of it.
 * `below`: under the drop zone while nothing is chosen, for another way to have a file.
 * Choosing files adds them. Only where there is something to decide first do they wait for the button: the admin's
 * options, or a file over the server's limit.
 */
export function IngestForm({ onAdded, onPartlyAdded, onQueued, wide, below }: { onAdded?: () => void; onPartlyAdded?: () => void; onQueued?: () => void; wide?: boolean; below?: React.ReactNode }) {
  const uploads = useUploads();
  const user = useAuth().user;
  const isAdmin = user?.is_admin ?? false;
  /** Where people sign in, the admin empties only their own files and shares nothing. */
  const ownOnly = peopleSignIn(user);
  const mayShare = isAdmin && !ownOnly;
  const [way, setWay] = React.useState<Way>("files");
  const [files, setFiles] = React.useState<File[]>([]);
  const [title, setTitle] = React.useState("");
  const [text, setText] = React.useState("");
  const [paths, setPaths] = React.useState("");
  const [split, setSplit] = React.useState(false);
  const [replace, setReplace] = React.useState(false);
  const [share, setShare] = React.useState(false);
  const { status, error: noStatus, retry: askForStatus } = useStatus();
  // Until the server says it is not hosted, plan as if it were: sending in parts works on every server.
  const hosted = !status || !!status.hosted;
  const maxUpload = status?.max_upload_bytes ?? null;
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<IngestionResponse | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const dropZone = React.useRef<HTMLDivElement>(null);

  const plan = planUpload(files, { hosted, maxUploadBytes: maxUpload });
  const hasSomething = way === "files" ? files.length > 0 : way === "text" ? !!text.trim() : pathsIn(paths).length > 0;
  const titleRoom = roomFor("title", title);
  const ready = hasSomething && (way !== "files" || plan.tooBig.length === 0) && (way !== "text" || !titleRoom.refusal);

  /** The choices travel with the files; the form starts afresh for the next ones. */
  const addFiles = (reset: boolean, shared: boolean, requests = plan.requests) => {
    uploads.add(requests, { reset, share: shared, onAdded, onPartlyAdded });
    setFiles([]);
    setReplace(false);
    setShare(false);
    // The button just pressed is gone with the list; the drop zone takes the next files.
    dropZone.current?.focus();
    onQueued?.();
  };

  /** Adds what the form waits for, and says what came of it. `asked`: the request, and `after`: what to empty once it is in. */
  const addHere = async (asked: () => Promise<IngestionResponse>, reset: boolean, after: () => void) => {
    setBusy(true);
    try {
      const answer = await asked();
      // An emptied library counts as replaced too, but that was asked for.
      setResult(reset ? { ...answer, chunks_replaced: 0 } : answer);
      after();
      setReplace(false);
      setShare(false);
      onAdded?.();
    } catch (e) {
      setError(asError(e));
    } finally {
      setBusy(false);
    }
  };

  const addText = (reset: boolean, shared: boolean) => addHere(() => {
    const documents = (split ? text.split(/\n\s*\n/) : [text]).map((s) => s.trim()).filter(Boolean);
    // By whole characters: half an emoji is not text, and the server refuses it.
    const name = title.trim() || Array.from(documents[0].split("\n")[0]).slice(0, 60).join("");
    const metadatas = documents.map((_, i) => ({ document_name: documents.length > 1 ? `${name} (${i + 1})` : name }));
    return ingestApi.ingestText({ documents, metadatas, reset, share: shared }).then((answer) => ({
      ...answer,
      // The server names a text by its place among them.
      already_here: answer.already_here?.map((text) => ({ ...text, path: metadatas[Number(text.path.split(":")[1])]?.document_name ?? text.path })),
    }));
  }, reset, () => { setText(""); setTitle(""); });

  const addPaths = (reset: boolean, shared: boolean) => addHere(() => addFromServer(pathsIn(paths), { reset, share: shared }), reset, () => setPaths(""));

  const submit = () => {
    setError(null);
    setResult(null);
    const add = { files: addFiles, text: addText, paths: addPaths }[way];
    void add(isAdmin && replace, mayShare && share);
  };

  const ways: Way[] = isAdmin && !hosted ? ["files", "text", "paths"] : ["files", "text"];
  return (
    <div className="space-y-5">
      {way === "files" ? (
        <>
          <DropZone
            ref={dropZone} quiet={files.length > 0}
            onFiles={(more) => {
              // A new choice starts afresh, or the last summary would read as if it covered these files too.
              setResult(null);
              setError(null);
              const now = planUpload(more, { hosted, maxUploadBytes: maxUpload });
              if (!isAdmin && !files.length && !now.tooBig.length) addFiles(false, false, now.requests);
              else setFiles((prev) => [...prev, ...more]);
            }}
            className={files.length > 0 ? undefined : wide ? "min-h-[11rem] sm:min-h-[17rem]" : "min-h-[11rem]"}
          />
          {!files.length && below}
          {files.length > 0 && (
            <ul className="divide-y divide-border border-y border-border">
              {files.map((f, i) => (
                <li key={`${i}-${f.name}`} className="flex items-center gap-3 py-1.5">
                  <FileIcon className="text-fg-muted" />
                  <span className="min-w-0 flex-1 truncate font-display text-lg italic" title={f.name}>{f.name}</span>
                  <span className="shrink-0 text-sm tabular-nums text-fg-muted">{formatBytes(f.size)}</span>
                  <IconButton label={`Remove ${f.name}`} onClick={() => setFiles((prev) => prev.filter((_, n) => n !== i))} className="-me-2 text-fg-muted hover:text-fg"><CloseIcon /></IconButton>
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
          {/* Only with files chosen: before that there is nothing the limit could be about. */}
          {files.length > 0 && !status && (
            <ErrorBox
              title="The size limit could not be loaded, so a file that is too large is refused only after it was sent"
              error={noStatus}
              onRetry={() => {
                askForStatus();
                dropZone.current?.focus({ preventScroll: true }); // the button goes, and the focus with it
              }}
            />
          )}
        </>
      ) : way === "text" ? (
        <div className={cn("space-y-4", wide && "max-w-[44rem]")}>
          <Field label="Title" htmlFor="paste-title" hint={titleRoom.count} error={titleRoom.refusal}><Input id="paste-title" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} /></Field>
          <Field label="Text" htmlFor="paste-text"><Textarea id="paste-text" rows={8} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} dir="auto" autoFocus /></Field>
          {/\n\s*\n/.test(text.trim()) && <Checkbox checked={split} onChange={setSplit} disabled={busy} label="Save each paragraph as its own file" />}
        </div>
      ) : (
        <Field label="Paths on the server" htmlFor="server-paths" hint="One on each line. The server reads the files where they are." className={wide ? "max-w-[44rem]" : undefined}>
          <Textarea id="server-paths" rows={5} value={paths} onChange={(e) => setPaths(e.target.value)} disabled={busy} spellCheck={false} autoCapitalize="none" autoFocus className="font-mono text-sm" />
        </Field>
      )}

      {hasSomething && isAdmin && (
        <div className="space-y-3">
          {mayShare && <Checkbox checked={share} onChange={setShare} disabled={busy} label="Share with everyone on this server" />}
          <details>
            <summary className="min-h-8 font-semibold text-fg-muted hover:text-fg">More options<ChevronIcon /></summary>
            <Checkbox checked={replace} onChange={setReplace} disabled={busy} label={ownOnly ? "Delete your files first" : "Delete every file on this server first, other people’s too"} className="mt-2" />
          </details>
        </div>
      )}
      <ErrorBox title="Adding it did not finish" error={error} />
      {result && <IngestSummary result={result} />}

      {hasSomething && (
        <Button size="lg" onClick={submit} loading={busy} disabled={!ready} variant={isAdmin && replace ? "danger" : "primary"} className={wide ? "max-sm:w-full" : "w-full"}>
          {isAdmin && replace && <TrashIcon />}
          {busy ? "Adding" : isAdmin && replace ? (ownOnly ? "Delete your files and add" : "Delete everything and add") : "Add to the library"}
        </Button>
      )}

      <div className="space-y-2 text-fg-muted">
        <p className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {mayShare && share
            ? <span className="inline-flex items-center gap-2"><PeopleIcon />Everyone with an account will be able to search these.</span>
            : <span className="inline-flex items-center gap-2"><LockIcon />Only you can search what you add.</span>}
          {ways.filter((other) => other !== way).map((other) => (
            <button key={other} type="button" disabled={busy} onClick={() => setWay(other)} className="link relative before:absolute before:-inset-y-2.5 before:inset-x-0">{TO[other]}</button>
          ))}
        </p>
        {way !== "text" && (
          <p className="text-sm">PDF, Word, Excel, CSV, JSON, SQLite, Markdown, plain text and more{way === "files" && maxUpload ? <>, up to <span className="whitespace-nowrap">{formatBytes(maxUpload)}</span> a file</> : ""}.{way === "files" && !isAdmin && " A file is added as soon as you choose it."}</p>
        )}
        <p className="text-sm">When you ask about a file, the passages that fit go to the chat model. <Link href="/privacy" className="link">What is kept and sent</Link></p>
      </div>
    </div>
  );
}
