"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { CheckIcon, ChevronIcon, CloseIcon } from "@/components/ui/icons";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { ApiError, type IngestionResponse } from "@/lib/api";
import { useBatches, useUploads } from "@/lib/uploads/UploadsContext";
import { heldBack, type Batch } from "@/lib/uploads/manager";
import { cn } from "@/lib/utils/cn";
import { plural } from "@/lib/utils/format";

const active = (b: Batch) => b.status === "waiting" || b.status === "sending" || b.status === "reading";
const troubled = (b: Batch) => b.status === "failed" || (b.status === "done" && !!b.result?.failures.length);

/** "Gas bill.txt", or "Gas bill.txt and 2 more files": the batch, in a line of text. */
const titleOf = ({ names }: Batch) => (names.length > 1 ? `${names[0]} and ${plural(names.length - 1, "more file")}` : names[0]);

/** What was added, in one sentence. */
function outcome(result: IngestionResponse | null): string {
  if (!result?.successes.length) return "Nothing was added.";
  if (result.chunks === 0) return "No new text was found, so nothing changed.";
  return `Added ${plural(result.successes.length, "file")}, ${plural(result.chunks, "passage")}.`;
}

/** What is happening to a batch being sent or read, and which file the part count is about. */
function doing(b: Batch): { verb: string; name: string; count: string } {
  const files = b.current.length ? b.current : b.names;
  const name = files.length === 1 ? files[0] : plural(files.length, "file");
  if (b.status === "reading") return { verb: b.jobMessage ?? "Reading ", name: b.jobMessage ? "" : name, count: "" };
  const count = b.parts && b.parts.total > 0 ? `, part ${b.parts.sent + 1} of ${b.parts.total}` : "";
  return { verb: "Sending ", name, count };
}

/** Where a batch is, as far as anyone needs telling: under way, added, or stopped. */
const phaseOf = (b: Batch) => (active(b) ? "active" : b.status);

/** The line a screen reader hears when a batch starts, ends or fails, naming it: never each part. */
function sentence(b: Batch): string {
  const title = titleOf(b);
  if (active(b)) return `Adding ${title}.`;
  if (b.status === "failed") {
    const message = b.error?.message ?? "";
    return message.includes(b.names[0]) ? message : `${title}: ${message}`;
  }
  const unread = b.result?.failures.length ?? 0;
  return `${title}: ${outcome(b.result)}${unread ? ` ${plural(unread, "file")} couldn’t be read.` : ""}`;
}

let said = 0;

/**
 * Files being added, wherever the person is in the app: each batch, how far it
 * has gone, and how it ended, with "Try again" for what a failure left out.
 * It sits at the foot of the page, so whatever it hides can be scrolled out
 * from under it.
 */
export function UploadsDock() {
  const uploads = useUploads();
  const batches = useBatches(uploads);
  const [open, setOpen] = React.useState(true);
  // Each start, end and failure is added as a line of its own, so none is lost or merged with another.
  const [lines, setLines] = React.useState<Array<{ key: number; text: string }>>([]);
  const phases = React.useRef(new Map<string, string>());
  const dock = React.useRef<HTMLElement>(null);
  const toggle = React.useRef<HTMLButtonElement>(null);
  const focusInside = React.useRef(false);

  React.useEffect(() => {
    const news: string[] = [];
    const here = new Set(batches.map((b) => b.id));
    for (const b of batches) {
      if (phases.current.get(b.id) !== phaseOf(b)) news.push(sentence(b));
      phases.current.set(b.id, phaseOf(b));
    }
    for (const id of phases.current.keys()) if (!here.has(id)) phases.current.delete(id);
    if (news.length) setLines((all) => [...all, ...news.map((text) => ({ key: ++said, text }))].slice(-8));
  }, [batches]);

  // How much of the foot of the screen the dock covers, for toasts to rise above it.
  const shown = batches.length > 0;
  React.useEffect(() => {
    const element = dock.current;
    if (!shown || !element) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty("--uploads-dock", `${element.offsetHeight}px`));
    observer.observe(element);
    return () => { observer.disconnect(); root.style.removeProperty("--uploads-dock"); };
  }, [shown]);

  // The dock going away (its last batch dismissed, or cleared after a while) takes the focus with it:
  // it goes to the page itself rather than to nowhere.
  React.useEffect(() => {
    if (shown || !focusInside.current) return;
    focusInside.current = false;
    document.getElementById("main")?.focus();
  }, [shown]);

  // A button that goes away takes the focus with it; leave it close by while the dock stays.
  const act = (action: () => void) => () => {
    action();
    if (uploads.getSnapshot().length) toggle.current?.focus();
  };

  const heading = batches.some(active) ? "Adding files" : batches.some(troubled) ? "Not everything was added" : "Files added";
  return (
    <>
      <div role="log" aria-live="polite" className="sr-only">{lines.map((line) => <p key={line.key}>{line.text}</p>)}</div>
      {shown && (
        <section
          ref={dock} aria-labelledby="uploads-dock-title"
          onFocus={() => { focusInside.current = true; }}
          onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) focusInside.current = false; }}
          className="pointer-events-none sticky bottom-0 z-40 flex justify-end px-3 pb-3 sm:px-6 sm:pb-6"
        >
          <div className="rise pointer-events-auto w-full overflow-hidden rounded-card border border-border bg-surface shadow-float sm:w-[25rem]">
            <div className="flex items-center justify-between gap-3 py-2 pl-4 pr-2">
              <h2 id="uploads-dock-title" className="font-extrabold">{heading}</h2>
              <button
                ref={toggle} type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="uploads-dock-list"
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-sm font-bold hover:bg-sunken"
              >
                {open ? "Hide" : "Show"}
                <ChevronIcon className={cn("motion-safe:transition-transform", !open && "rotate-180")} />
              </button>
            </div>
            <ul id="uploads-dock-list" hidden={!open} className="max-h-[min(22rem,50vh)] divide-y divide-border overflow-y-auto border-t border-border">
              {batches.map((b, i) => (
                <BatchRow
                  key={b.id} batch={b} onRetry={act(() => uploads.retry(b.id))} onDismiss={act(() => uploads.dismiss(b.id))}
                  // Held behind files that stopped: nothing moves until they are tried again or dismissed.
                  stuck={b.status === "waiting" && heldBack(batches, b) && batches.slice(0, i).some((o) => o.status === "failed")}
                />
              ))}
            </ul>
          </div>
        </section>
      )}
    </>
  );
}

function BatchRow({ batch: b, onRetry, onDismiss, stuck }: { batch: Batch; onRetry: () => void; onDismiss: () => void; stuck: boolean }) {
  const title = titleOf(b);
  const unread = b.status === "done" ? b.result?.failures ?? [] : [];
  return (
    <li className="flex items-start gap-3 py-3 pl-4 pr-2">
      <Mark batch={b} />
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="flex font-semibold">
          <bdi className="min-w-0 truncate" title={b.names.join("\n")}>{b.names[0]}</bdi>
          {b.names.length > 1 && <span className="shrink-0 whitespace-pre"> and {plural(b.names.length - 1, "more file")}</span>}
        </p>
        {b.status === "waiting" && (
          <p className="text-sm text-fg-muted">{stuck ? "Waiting for the files above: try them again or dismiss them." : "Waiting to start"}</p>
        )}
        {(b.status === "sending" || b.status === "reading") && <Progress batch={b} />}
        {b.status === "done" && <p className="text-sm text-fg-muted">{outcome(b.result)}</p>}
        {unread.length > 0 && (
          <ul className="space-y-1 text-sm">
            {unread.map((f, i) => (
              <li key={`${i}-${f.path}`} className="break-words">
                <span className="font-semibold">{f.path.split(/[\\/]/).pop()}</span> couldn’t be read.
                <span className="block whitespace-pre-line text-fg-muted">{f.reason}</span>
              </li>
            ))}
          </ul>
        )}
        {b.status === "failed" && <Failure batch={b} onRetry={onRetry} />}
      </div>
      {!active(b) && (
        <button type="button" onClick={onDismiss} aria-label={`Dismiss ${title}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-fg-muted hover:bg-sunken hover:text-fg">
          <CloseIcon />
        </button>
      )}
    </li>
  );
}

/** The name shortened to fit, the part count never split. */
function Progress({ batch: b }: { batch: Batch }) {
  const { verb, name, count } = doing(b);
  const sending = b.status === "sending" && b.parts && b.parts.total > 0;
  return (
    <ProgressBar
      value={sending ? (b.parts!.sent / b.parts!.total) * 100 : null}
      name={`${verb}${name}${count}`}
      label={
        <span className="flex text-fg-muted">
          <span className="shrink-0 whitespace-pre">{verb}</span>
          {name && <bdi className="min-w-0 truncate">{name}</bdi>}
          {count && <span className="shrink-0 whitespace-nowrap">{count}</span>}
        </span>
      }
    />
  );
}

function Failure({ batch: b, onRetry }: { batch: Batch; onRetry: () => void }) {
  const reference = b.error instanceof ApiError ? b.error.requestId : null;
  return (
    <div className="space-y-2 text-sm">
      <p className="break-words font-semibold">{b.error?.message}</p>
      {reference && <p className="break-all text-fg-muted">Reference: <span className="font-mono">{reference}</span></p>}
      {b.result && <p className="text-fg-muted">{outcome(b.result)}</p>}
      {b.retryable && b.left.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-0.5">
          <Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button>
          <span className="text-fg-muted">{plural(b.left.length, "file")} not added yet</span>
        </div>
      )}
    </div>
  );
}

function Mark({ batch: b }: { batch: Batch }) {
  if (active(b)) {
    return <span aria-hidden="true" className="mt-0.5 h-6 w-6 shrink-0 rounded-full border-2 border-border border-t-fg motion-safe:animate-spin" />;
  }
  const ok = !troubled(b);
  return (
    <span aria-hidden="true" className={cn("mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full font-bold text-white", ok ? "bg-[#1E9E6A]" : "bg-danger dark:text-bg")}>
      {ok ? <CheckIcon /> : "!"}
    </span>
  );
}
