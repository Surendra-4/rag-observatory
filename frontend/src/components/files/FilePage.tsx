"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { intoView } from "@/components/citations/intoView";
import { TabTitle } from "@/components/layout/TabTitle";
import { Button, buttonClass } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Note } from "@/components/ui/Note";
import { LockIcon, PeopleIcon, SearchIcon } from "@/components/ui/icons";
import { PageHeader, Panel } from "@/components/ui/Page";
import { useSay, useToast } from "@/components/ui/Toast";
import { WaitingWords } from "@/components/ui/WaitingWords";
import { ApiError, documentsApi, statusApi, studyApi } from "@/lib/api";
import type { DocumentInNumbers } from "@/lib/api/study";
import { useAsk } from "@/lib/ask/AskContext";
import { useAuth } from "@/lib/auth/AuthContext";
import { useDocumentPassages } from "@/lib/hooks/useDocumentPassages";
import { useLatest } from "@/lib/hooks/useLatest";
import { asError } from "@/lib/utils/asError";
import { formatWhen, plural } from "@/lib/utils/format";
import { notCleaned } from "@/lib/utils/notCleaned";
import { ASK_ROOM } from "@/lib/utils/paths";
import { fileKind, fileTitle } from "./kinds";
import { FileName } from "./FileName";
import { FileSteps } from "./FileSteps";
import { useInAddress } from "./useInAddress";
import { HowItWasCut } from "./HowItWasCut";
import { Passages } from "@/components/learn/words";

/** What the top of the page says of a file. The library knows it at once, the server a moment later. */
interface Known {
  name: string | null | undefined;
  shared: boolean;
  passages: number;
  addedAt: number | null | undefined;
  canDelete: boolean;
}

/** A file's own page: what it is, how it was cut and what its passages say, and every step from the file to what a question can find. */
export function FilePage({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const isAdmin = useAuth().user?.is_admin ?? false;
  const { library, refreshLibrary, lookIn, setLookIn } = useAsk();
  const { answer: doc, error, retry } = useLatest({ key: id, ask: (signal) => studyApi.getDocument(id, signal) });
  const listed = library?.find((d) => d.doc_id === id);
  // An index of the server finds the file by its meaning all the same, so nothing is said before it is known that none is used.
  const { answer: status, error: unchecked, retry: check } = useLatest(doc?.words_only ? { key: "status", ask: statusApi.getStatus } : null);
  // If the server will not say, nothing may promise that its meaning is searched.
  const byWordsOnly = !!doc?.words_only && (status ? !status.active_index_name : unchecked !== null);
  /** The file on screen. The person can go somewhere else while it is being deleted. */
  const here = React.useRef<string | null>(null);
  React.useEffect(() => {
    here.current = id;
    return () => { here.current = null; };
  }, [id]);

  const file: Known | null = listed
    ? { name: listed.document_name, shared: !!listed.shared, passages: listed.chunk_count, addedAt: listed.added_at, canDelete: !!listed.can_delete }
    : doc && {
      name: doc.document_name, shared: doc.visibility === "shared", passages: doc.passages, addedAt: doc.added_at,
      canDelete: doc.visibility === "private" || isAdmin,
    };

  useNameOnceKnown(file?.name);

  if (error instanceof ApiError && error.status === 404) {
    return <Unopened title="File not found" description="It may have been deleted, or it belongs to someone else." />;
  }
  if (!file) {
    return error
      ? <Unopened title="This file could not be opened"><ErrorBox error={error} onRetry={retry} className="mb-6 max-w-[44rem]" /></Unopened>
      : <FileOpening />;
  }

  const ask = () => {
    setLookIn(id);
    router.push(ASK_ROOM);
  };
  const deleted = async (left: number) => {
    if (lookIn === id) setLookIn(null);
    await refreshLibrary(); // or the room would still show the file for a moment
    if (here.current === id) {
      router.replace("/files");
      // The button that was pressed goes with this page: the keyboard carries on from the page that takes its place.
      document.getElementById("main")?.focus({ preventScroll: true });
    }
    if (left > 0) toast(`Deleted from the library. ${notCleaned(left, "its")}`, "problem");
    else toast("File deleted");
  };
  return (
    <>
      <TabTitle name={fileTitle(file.name)} />
      <PageHeader
        title={<FileName name={file.name} className="italic" />}
        description={
          <>
            {fileKind(file.name)}{fileKind(file.name) && " · "}<Passages n={file.passages} />{file.addedAt && ` · added ${formatWhen(file.addedAt)}`}
            <span className="mt-0.5 flex items-start gap-2 text-base">
              <span className="grid h-6 shrink-0 place-items-center">{file.shared ? <PeopleIcon /> : <LockIcon />}</span>
              {file.shared ? `Everyone on this server can search it.${file.canDelete ? "" : " Only the admin can delete it."}` : "Only you can search it."}
            </span>
          </>
        }
        actions={<Button onClick={ask}><SearchIcon />Ask about this file</Button>}
      />
      <ErrorBox
        title="This file was added with another embedding model, so a search may find it by its words only. This could not be checked"
        error={unchecked} onRetry={check} className="mb-8 max-w-[44rem]"
      />
      {byWordsOnly && !unchecked && (
        <Note tone="warning" className="mb-8 max-w-[44rem]">
          This file was added with another embedding model, so a search finds it by its words only. Add it again to have its meaning searched too.
        </Note>
      )}
      {doc ? <Contents key={doc.doc_id} doc={doc} source={listed?.source_path} byWordsOnly={byWordsOnly} onAsk={ask} />
        : error ? <ErrorBox title="What happened to this file could not be loaded" error={error} onRetry={retry} className="max-w-[44rem]" />
        // As high as most of a window, so that what stands under it is not in sight and pushed away a moment later.
        : <div className="min-h-[80dvh]"><ContentsOpening label="Loading what happened to this file" /></div>}
      {file.canDelete && <DeleteFile key={`delete ${id}`} id={id} file={file} onDeleted={deleted} />}
    </>
  );
}

/** What the address says is wanted of the page: "?cut=try" opens the trial of another cut. */
const NOTHING_WANTED = { cut: "" };

/** What the server has of the file: its passages, and the steps that made them. */
function Contents({ doc, ...rest }: { doc: DocumentInNumbers; source: string | null | undefined; byWordsOnly: boolean; onAsk: () => void }) {
  const read = useDocumentPassages(doc.doc_id);
  const [address] = useInAddress(NOTHING_WANTED);
  // Counted, so that the button opens it again after it was closed.
  const [tries, setTries] = React.useState(0);
  React.useEffect(() => { if (address?.cut === "try") setTries((n) => n || 1); }, [address]);
  // The trial is inside the second step below, which is closed until somebody opens it.
  React.useEffect(() => {
    if (!tries) return;
    const step = document.getElementById("step-cut");
    const toggle = step?.querySelector<HTMLButtonElement>(".thread-toggle");
    if (toggle?.getAttribute("aria-expanded") === "false") toggle.click();
    toggle?.focus({ preventScroll: true });
    // The trial itself, not the heading of its step, and only once it has its height.
    const timer = window.setTimeout(() => intoView(step?.querySelector("[data-trial]") ?? step, "start"), 300);
    return () => window.clearTimeout(timer);
  }, [tries]);
  return (
    <div className="space-y-16">
      <HowItWasCut doc={doc} read={read} actions={<Button variant="secondary" onClick={() => setTries((n) => n + 1)}>Cut it another way</Button>} />
      <FileSteps doc={doc} read={read} tryCut={tries} {...rest} />
    </div>
  );
}

/** Takes two presses, and says before them what goes with the file. */
function DeleteFile({ id, file: { name, passages, shared }, onDeleted }: { id: string; file: Known; /** `left`: how many places on the server may still hold its text. */ onDeleted: (left: number) => void }) {
  const toast = useToast();
  const inSight = React.useRef(false);
  React.useEffect(() => {
    inSight.current = true;
    return () => { inSight.current = false; };
  }, []);
  const [deleting, setDeleting] = React.useState(false);
  const [error, setError] = React.useState<Error | null>(null);
  const remove = async () => {
    setDeleting(true);
    setError(null);
    try {
      onDeleted((await documentsApi.deleteDocument(id)).not_cleaned);
    } catch (e) {
      const problem = asError(e);
      // The page may have been left meanwhile.
      if (inSight.current) setError(problem);
      else toast(`“${fileTitle(name)}” was not deleted. ${problem.message}`, "problem");
      setDeleting(false);
    }
  };
  return (
    <Panel
      id="delete" className="mt-16" title="Delete this file" description={`Its ${plural(passages, "passage")} ${passages === 1 ? "goes" : "go"} with it${shared ? ", for everyone" : ""}. This can’t be undone.`}
      actions={<ConfirmButton confirm="Delete file" onConfirm={remove} loading={deleting}>Delete</ConfirmButton>}
    >
      {error && <ErrorBox title="Deleting the file did not finish" error={error} className="max-w-[44rem]" />}
    </Panel>
  );
}

/** Whether a page was shown before it was known which file it is. A screen reader announced that one as "File". */
let unnamed = false;

/** Says what the page turned out to be, once it is known, where it was announced without it. */
function useNameOnceKnown(name: string | null | undefined): void {
  const say = useSay();
  React.useEffect(() => {
    if (!name || !unnamed) return;
    unnamed = false;
    say(name);
  }, [name, say]);
}

function Unopened({ title, description, children }: { title: string; description?: string; children?: React.ReactNode }) {
  useNameOnceKnown(title);
  return (
    <>
      <TabTitle name={title} />
      <PageHeader title={title} description={description} className="!pb-6" />
      {children}
      <Link href="/files" className={buttonClass()}>See your files</Link>
    </>
  );
}

/** The shape of the page while nothing of the file is known. */
export function FileOpening() {
  React.useEffect(() => { unnamed = true; }, []);
  return (
    <>
      <TabTitle name="File" />
      <div className="space-y-4 pb-12 pt-10">
        <div className="waiting h-11 w-full max-w-[26rem]" />
        <div className="waiting h-5 w-2/3 max-w-[18rem]" />
      </div>
      <ContentsOpening label="Opening the file" />
    </>
  );
}

/** The strip and the first lines under it, still empty. */
function ContentsOpening({ label }: { label: string }) {
  return (
    <div role="status">
      <div className="waiting h-7 w-48" />
      <div className="mb-8 mt-10 h-11 animate-pulse border border-border-strong bg-surface" />
      <div className="max-w-[42rem] space-y-3 border-t border-border pt-6">
        {["w-32", "w-full", "w-11/12", "w-3/4"].map((width) => <div key={width} className={`waiting h-4 ${width}`} />)}
        <WaitingWords label={label} />
      </div>
    </div>
  );
}
