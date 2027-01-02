"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { IngestForm } from "@/components/ingest/IngestForm";
import { SampleFile } from "@/components/ingest/SampleFile";
import { useStatus } from "@/components/ingest/useStatus";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { LockIcon, PeopleIcon, PlusIcon, RefreshIcon, SearchIcon, TrashIcon } from "@/components/ui/icons";
import { DataTable, RowTitle, useSorted } from "@/components/ui/DataTable";
import { OneRow } from "@/components/ui/OneRow";
import { PageHeader, Panel } from "@/components/ui/Page";
import { Select } from "@/components/ui/Select";
import { Sheet } from "@/components/ui/Sheet";
import { Thread, ThreadStep } from "@/components/ui/Thread";
import { useToast } from "@/components/ui/Toast";
import { WaitingWords } from "@/components/ui/WaitingWords";
import { documentsApi, type DocumentSummary } from "@/lib/api";
import { useAsk } from "@/lib/ask/AskContext";
import { useAuth } from "@/lib/auth/AuthContext";
import { useFocusFollows } from "@/lib/hooks/useFocusFollows";
import { peopleSignIn } from "@/lib/auth/peopleSignIn";
import { FILE_STEPS, STEPS } from "@/lib/learn/steps";
import { termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { formatNumber, formatWhen, plural } from "@/lib/utils/format";
import { notCleaned } from "@/lib/utils/notCleaned";
import { ASK_ROOM } from "@/lib/utils/paths";
import { fileKind, fileTitle } from "./kinds";
import { FileName } from "./FileName";
import { FilesProblem } from "./FilesProblem";
import { LibraryProblem } from "./LibraryProblem";
import { LINE } from "./Sides";
import { useAskAbout } from "./useAskAbout";
import { useInAddress } from "./useInAddress";
import { Helped, Passages } from "@/components/learn/words";

/** Who else can search the files on this page, in one sentence. */
function privacy(files: DocumentSummary[]): string {
  const shared = files.filter((d) => d.shared).length;
  if (!shared) return "Only you can search them.";
  if (shared === files.length) return files.length === 1 ? "It is shared with everyone on this server." : "They are shared with everyone on this server.";
  return `${shared === 1 ? "1 is" : `${formatNumber(shared)} are`} shared with everyone; only you can search the rest.`;
}

const describe = (files: DocumentSummary[]) =>
  <>{plural(files.length, "file")}, <Passages n={files.reduce((n, d) => n + d.chunk_count, 0)} />. {privacy(files)}</>;

/** Every file this person can search, and the ways to add one. `plate`: the engraving beside its title, drawn by the server. */
export function FilesRoom({ plate }: { plate?: React.ReactNode }) {
  const user = useAuth().user;
  const isAdmin = user?.is_admin ?? false;
  const { library: files, libraryError: error, refreshLibrary } = useAsk();
  const [adding, setAdding] = React.useState(false);
  const { status, error: unchecked, retry: check } = useStatus(files);
  /** Every file on the server, other people's included: what "delete all" removes where nobody signs in. Only the admin's count covers them; anyone else's is their own. */
  const onServer = isAdmin && !unchecked && status ? status.documents_ingested : null;

  // Another device may have added some since the app asked for them.
  React.useEffect(() => { void refreshLibrary(); }, [refreshLibrary]);

  const empty = files?.length === 0;
  return (
    <>
      <PageHeader
        title="Files" plate={plate}
        description={empty ? <Helped text="Add a file. You can then watch it being read, cut into passages and turned into vectors." words={["chunk"]} /> : files && describe(files)}
        // With files there, what comes next is to ask about them: that is the main button, and adding more stands beside it.
        actions={!!files?.length && <><AskThem files={files} /><Button variant="secondary" onClick={() => setAdding(true)}><PlusIcon />Add files</Button></>}
      />
      <LibraryProblem problem={status?.library_problem} className="mb-8" />

      <FilesProblem className={cn("max-w-[44rem]", files && "mb-8")} />
      {/* A server that could not open its stored files has an empty list too. One problem is enough: the list has its own. */}
      {files && !error && (
        <ErrorBox
          title="The library could not be checked, so files may be missing here"
          error={unchecked}
          onRetry={() => {
            check();
            document.getElementById("main")?.focus({ preventScroll: true }); // the button goes, and the focus with it
          }}
          className="mb-8 max-w-[44rem]"
        />
      )}
      {!files ? !error && <Opening />
        // Files on their way show in the uploads dock, so once one has arrived the list takes the form's place.
        : empty ? <FirstFile onAdded={refreshLibrary} />
        : <Library files={files} markWordsOnly={!!status && !status.active_index_name} refresh={refreshLibrary} />}
      {/* Everyone who signs in deletes their own. Where nobody signs in, whoever does is the admin, and all of it goes. */}
      {!!files?.length && !!user && <DeleteEverything files={files} onServer={onServer} ownOnly={peopleSignIn(user)} />}

      <Sheet open={adding} onClose={() => setAdding(false)} title="Add files" description={<Helped text="They are read, cut into passages and turned into vectors. Then you can ask about them." words={["chunk"]} />}>
        {/* Files go on in the uploads dock, which says how they ended; pasted text is added here. */}
        <IngestForm onAdded={refreshLibrary} onPartlyAdded={refreshLibrary} onQueued={() => setAdding(false)} />
      </Sheet>
    </>
  );
}

/** The lines of the list, before what stands on them. */
function Opening() {
  return (
    <div role="status">
      <div aria-hidden="true" className="divide-y divide-border border-y border-border">
        {["w-56", "w-72", "w-48", "w-64"].map((width) => (
          <div key={width} className="flex h-[3.125rem] items-center justify-between gap-8">
            <div className={cn("waiting h-5 max-w-[60%]", width)} />
            <div className="waiting h-4 w-20" />
          </div>
        ))}
      </div>
      <div className="mt-3"><WaitingWords label="Loading your files" /></div>
    </div>
  );
}

/** The way on from the list: to Ask, about the one file there is, or about all of them. */
function AskThem({ files }: { files: DocumentSummary[] }) {
  const askAbout = useAskAbout();
  const one = files.length === 1;
  return <Button onClick={() => askAbout(one ? files[0].doc_id : null)}><SearchIcon />{one ? "Ask about this file" : "Ask your files"}</Button>;
}

/** Nothing here yet, so the page is the way to add something. What the server will do with it is under that. */
function FirstFile({ onAdded }: { onAdded: () => void }) {
  return (
    <>
      <IngestForm wide onAdded={onAdded} onPartlyAdded={onAdded} below={<SampleFile />} />
      <Thread title="What happens to a file" large className="mt-16">
        {FILE_STEPS.map((id, i) => (
          <ThreadStep key={id} id={id} n={i + 1} {...termOf(STEPS[id].term)} name={STEPS[id].name} result={STEPS[id].what}><p className={LINE}>{STEPS[id].how}</p></ThreadStep>
        ))}
      </Thread>
    </>
  );
}

/** What the list can be put in order by. */
const ORDERS = {
  name: (d: DocumentSummary) => d.document_name,
  type: (d: DocumentSummary) => fileKind(d.document_name),
  passages: (d: DocumentSummary) => d.chunk_count,
  added: (d: DocumentSummary) => d.added_at,
};

/** The same in words, for a phone, where the list has no headings to press. A minus before one: the largest, or the newest, first. */
const IN_WORDS = [
  { value: "-added", label: "Newest first" }, { value: "added", label: "Oldest first" },
  { value: "name", label: "Title, A to Z" }, { value: "-name", label: "Title, Z to A" },
  { value: "-passages", label: "Most passages first" }, { value: "passages", label: "Fewest passages first" },
  { value: "type", label: "Type, A to Z" }, { value: "-type", label: "Type, Z to A" },
];

/** Which files are shown and in what order, as the address has it. */
const AT_FIRST = { type: "All", sort: "-added" };

/** "-passages" as a table takes it. */
function orderOf(sort: string): { by: keyof typeof ORDERS; down: boolean } {
  const by = sort.replace(/^-/, "");
  return Object.hasOwn(ORDERS, by) ? { by: by as keyof typeof ORDERS, down: sort.startsWith("-") } : orderOf(AT_FIRST.sort);
}

/** On a phone a file is two lines: its title, and under it everything else that is said of it. */
const WIDE = "max-sm:hidden";
const UNDER = "sm:hidden";

/** "today, 7:39 PM" where there is no room for the hour, which is on the page of the file. */
const dayOf = (when: string) => when.split(",")[0];

/** For a file whose vectors another embedding model made. Its own page says why, and what to do. */
const WORDS_ONLY = "Found by words only";

function Library({ files, markWordsOnly, refresh }: { files: DocumentSummary[]; markWordsOnly: boolean; refresh: () => Promise<boolean> }) {
  const [as, showAs] = useInAddress(AT_FIRST);
  if (!as) return null; // before the first paint
  return <List files={files} markWordsOnly={markWordsOnly} refresh={refresh} type={as.type} sort={as.sort} showAs={showAs} />;
}

function List({ files, markWordsOnly, refresh, type, sort: start, showAs }: {
  files: DocumentSummary[];
  markWordsOnly: boolean;
  refresh: () => Promise<boolean>;
  type: string;
  sort: string;
  showAs: (change: Partial<typeof AT_FIRST>) => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const { setLookIn } = useAsk();
  const [refreshing, setRefreshing] = React.useState(false);
  const kinds = [AT_FIRST.type, ...Array.from(new Set(files.map((d) => fileKind(d.document_name))))];
  // The last file of a type can go while it is the one shown.
  const kind = kinds.includes(type) ? type : AT_FIRST.type;
  const shown = kind === AT_FIRST.type ? files : files.filter((d) => fileKind(d.document_name) === kind);
  const { rows, sort, onSort } = useSorted(shown, ORDERS, orderOf(start));
  const order = sort ? `${sort.down ? "-" : ""}${sort.by}` : AT_FIRST.sort;
  const putInOrder = (chosen: { by: string; down: boolean }) => {
    onSort(chosen);
    showAs({ sort: `${chosen.down ? "-" : ""}${chosen.by}` });
  };

  const update = async () => {
    setRefreshing(true);
    if (await refresh()) toast("Up to date");
    setRefreshing(false);
  };
  const ask = (id: string) => {
    setLookIn(id);
    router.push(ASK_ROOM);
  };

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        {kinds.length > 2 && (
          <OneRow chosen={kind} role="group" aria-label="Type of file" className="chips">
            {kinds.map((k) => <button key={k} type="button" className="chip" aria-pressed={k === kind} onClick={() => showAs({ type: k })}>{k}</button>)}
          </OneRow>
        )}
        <div className="flex items-center gap-2 max-sm:w-full max-sm:justify-between sm:ms-auto">
          {files.length > 1 && <div className={cn(UNDER, "min-w-0")}><Select aria-label="Order of the files" options={IN_WORDS} value={order} onChange={(e) => putInOrder(orderOf(e.target.value))} className="!w-auto max-w-full truncate !py-2" /></div>}
          <Button variant="ghost" size="sm" onClick={update} loading={refreshing} className="max-sm:ms-auto"><RefreshIcon />Refresh</Button>
        </div>
      </div>
      <DataTable
        minWidth="44rem" caption="Your files" sort={sort} onSort={putInOrder}
        head={[
          { label: "File", sort: "name" }, { label: "Type", sort: "type", wideOnly: true }, { label: "Passages", right: true, sort: "passages", wideOnly: true },
          { label: "Added", right: true, sort: "added", wideOnly: true }, { label: "Who can search it", wideOnly: true }, { label: "" },
        ]}
      >
        {rows.map((d) => {
          const type = fileKind(d.document_name);
          const added = d.added_at ? formatWhen(d.added_at) : null;
          return (
            <tr key={d.doc_id} className="transition-colors hover:bg-surface-raised">
              <td className="w-full [overflow-wrap:anywhere] sm:min-w-[16rem]">
                {/* A title would break a word only where it stands alone, and in a table the column would grow with it instead. */}
                <RowTitle href={`/files/${encodeURIComponent(d.doc_id)}`} className="![overflow-wrap:anywhere]">
                  <span className="sr-only">Open </span><span title={d.document_name ?? undefined}><FileName name={d.document_name} /></span>
                </RowTitle>
                <span className={cn(UNDER, "mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sm text-fg-muted")}>
                  {[type, plural(d.chunk_count, "passage"), added && dayOf(added)].filter(Boolean).join(" · ")} · <WhoCan shared={d.shared} />
                </span>
                {markWordsOnly && d.words_only && <span className="block text-sm text-fg-muted">{WORDS_ONLY}</span>}
              </td>
              <td className={cn(WIDE, "whitespace-nowrap")}>{type}</td>
              <td className={cn(WIDE, "text-end")}>{formatNumber(d.chunk_count)}</td>
              <td className={cn(WIDE, "whitespace-nowrap text-end text-fg-muted")}>{added ?? "Not known"}</td>
              <td className={cn(WIDE, "whitespace-nowrap text-fg-muted")}><WhoCan shared={d.shared} /></td>
              <td className="text-end">
                <button type="button" onClick={() => ask(d.doc_id)} aria-label={`Ask about ${fileTitle(d.document_name)}`} className="link relative whitespace-nowrap before:absolute before:-end-1 before:-inset-y-3 before:-start-3">Ask</button>
              </td>
            </tr>
          );
        })}
      </DataTable>
    </>
  );
}

/** Who can search a file, as it is said wherever one is shown. */
function WhoCan({ shared }: { shared: boolean | undefined }) {
  return shared
    ? <span className="flex items-center gap-1.5"><PeopleIcon /><span className="sr-only">Shared with </span>Everyone</span>
    : <span className="flex items-center gap-1.5"><LockIcon />Only you</span>;
}

/** What the admin's panel says where nobody signs in: everything on the server goes. */
const ALL_OF_IT = {
  title: "Delete every file", description: "Removes every file on this server, other people’s too. This can’t be undone.",
  confirm: "Delete everything", gone: "Every file was deleted", goneInPart: "Every file was deleted from the library.",
};

/** And where people sign in: only their own files go, which is all the list holds, the admin's as anyone else's. */
const OWN_FILES = {
  title: "Delete all files", description: "Removes every file of yours. Other people’s files stay. This can’t be undone.",
  confirm: "Delete them", gone: "Your files were deleted", goneInPart: "Your files were deleted.",
};

/** The way to delete all of one's files: where nobody signs in the whole server's, or where people sign in (`ownOnly`) their own part of it. */
function DeleteEverything({ files, onServer, ownOnly }: { files: DocumentSummary[]; onServer: number | null; ownOnly: boolean }) {
  const toast = useToast();
  const { refreshLibrary, setLookIn } = useAsk();
  const [confirming, setConfirming] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const start = React.useRef<HTMLButtonElement>(null);
  const keep = React.useRef<HTMLButtonElement>(null);
  const questionId = React.useId();
  const question = React.useRef<HTMLDivElement>(null);
  // To the safe answer when it is asked, and back to the button when the question goes. The question is the name of the group.
  useFocusFollows(confirming, keep, start);
  const words = ownOnly ? OWN_FILES : ALL_OF_IT;
  const others = onServer != null ? Math.max(0, onServer - files.length) : 0;

  const deleteAll = async () => {
    setDeleting(true);
    try {
      const { not_cleaned: left } = await documentsApi.resetIndex();
      setLookIn(null);
      await refreshLibrary();
      if (left > 0) toast(`${words.goneInPart} ${notCleaned(left, "their")}`, "problem");
      else toast(words.gone);
      // With no file left this whole panel goes, and the focus with it. Unless the person has moved on meanwhile.
      const at = document.activeElement;
      if (!at || at === document.body || question.current?.contains(at)) document.getElementById("main")?.focus({ preventScroll: true });
    } catch (e) {
      toast(e instanceof Error ? e.message : "The files could not be deleted", "problem");
    } finally {
      setDeleting(false);
      setConfirming(false);
    }
  };

  return (
    <Panel
      id="delete-all" className="mt-16" title={words.title} description={words.description}
      actions={!confirming && <Button ref={start} variant="warn" size="sm" onClick={() => setConfirming(true)}>Delete all files</Button>}
    >
      {confirming && (
        <div
          ref={question} role="group" aria-labelledby={questionId} className="flex flex-wrap items-center gap-3"
          onKeyDown={(e) => { if (e.key === "Escape" && !deleting) { e.preventDefault(); setConfirming(false); } }}
        >
          {ownOnly ? <p id={questionId} className="w-full font-semibold">Delete your {plural(files.length, "file")}?</p> : (
            <p id={questionId} className="w-full font-semibold">
              Delete {onServer != null ? `all ${plural(onServer, "file")} on this server` : "every file on this server"}?
              {others > 0 && <span className="font-normal text-fg-muted"> {plural(others, "file")} of those {others === 1 ? "belongs" : "belong"} to other people.</span>}
            </p>
          )}
          <Button variant="danger" onClick={deleteAll} loading={deleting}><TrashIcon />{words.confirm}</Button>
          <Button ref={keep} variant="secondary" onClick={() => setConfirming(false)} disabled={deleting}>Keep them</Button>
        </div>
      )}
    </Panel>
  );
}
