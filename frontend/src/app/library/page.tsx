"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FileCard } from "@/components/files/FileCard";
import { fileKind } from "@/components/files/FileCover";
import { FileSheet, fileOrigin } from "@/components/files/FileSheet";
import { LibraryProblem } from "@/components/files/LibraryProblem";
import { IngestForm } from "@/components/ingest/IngestForm";
import { Button } from "@/components/ui/Button";
import { ArrowUpIcon, LockIcon, PeopleIcon } from "@/components/ui/icons";
import { DataTable, PageHeader, Panel } from "@/components/ui/Page";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { documentsApi, statusApi, type DocumentSummary } from "@/lib/api";
import { useAsk } from "@/lib/ask/AskContext";
import { useAuth } from "@/lib/auth/AuthContext";
import { formatNumber, formatWhen, plural } from "@/lib/utils/format";
import { APP_HOME } from "@/lib/utils/paths";
import { cn } from "@/lib/utils/cn";

/** Who else can search the files on this page, in one sentence. */
function privacy(files: DocumentSummary[]): string {
  const shared = files.filter((d) => d.shared).length;
  if (!files.length || !shared) return "Only you can search them.";
  if (shared === files.length) return files.length === 1 ? "It is shared with everyone on this server." : "They are shared with everyone on this server.";
  return `${shared === 1 ? "1 is" : `${formatNumber(shared)} are`} shared with everyone; only you can search the rest.`;
}

export default function LibraryPage() {
  const router = useRouter();
  const toast = useToast();
  const isAdmin = useAuth().user?.is_admin ?? false;
  const { library, refreshLibrary, setLookIn, lookIn } = useAsk();
  const [adding, setAdding] = React.useState(false);
  const [opened, setOpened] = React.useState<DocumentSummary | null>(null);
  const [kind, setKind] = React.useState("All");
  const [details, setDetails] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  /** Every file on the server, other people's included: what "delete all" removes. */
  const [onServer, setOnServer] = React.useState<number | null>(null);
  /** Why the server started without its stored files, if it did. */
  const [problem, setProblem] = React.useState<string | null>(null);
  /** Some files went in and others wait in the form with the reason: keep the form where it is until that is dealt with. */
  const [unfinished, setUnfinished] = React.useState(false);

  React.useEffect(() => { refreshLibrary(); }, [refreshLibrary]);
  React.useEffect(() => { document.title = "Files · VectorFlow"; }, []);
  React.useEffect(() => {
    statusApi.getStatus().then((s) => {
      // Only the admin's count covers the whole server; anyone else's is their own.
      setOnServer(isAdmin ? s.documents_ingested : null);
      setProblem(s.library_problem ?? null);
    }).catch(() => setOnServer(null));
  }, [isAdmin, library]);

  if (!library) return <><PageHeader title="Files" /><div className="grid grid-cols-2 gap-6 md:grid-cols-5">{Array.from({ length: 5 }, (_, i) => <div key={i} className="waiting aspect-[10/7] rounded-card" />)}</div></>;
  const kinds = ["All", ...Array.from(new Set(library.map((d) => fileKind(d.document_name).label)))];
  const shown = kind === "All" ? library : library.filter((d) => fileKind(d.document_name).label === kind);
  const askAbout = (docId: string) => { setLookIn(docId); router.push(APP_HOME); };

  const deleteAll = async () => {
    setDeleting(true);
    try {
      await documentsApi.resetIndex(true);
      setLookIn(null);
      refreshLibrary();
      toast("Every file was deleted");
    } catch (e) {
      toast(e instanceof Error ? e.message : "The files could not be deleted", "problem");
    } finally {
      setDeleting(false);
      setConfirming(false);
    }
  };

  const others = onServer != null ? Math.max(0, onServer - library.length) : 0;
  // In one place in the tree, so the form keeps what it holds when the first files arrive and the gallery appears below it.
  const showForm = library.length === 0 || unfinished;
  return (
    <>
      <PageHeader
        title="Files"
        description={library.length ? `${plural(library.length, "file")}, ${plural(library.reduce((n, d) => n + d.chunk_count, 0), "passage")}. ${privacy(library)}` : "Files you add are yours: only you can search them."}
        actions={!showForm && <Button onClick={() => setAdding(true)}><ArrowUpIcon />Add files</Button>}
      />
      <LibraryProblem problem={problem} className="mb-8" />

      {showForm && (
        <div className={cn("max-w-[44rem]", library.length > 0 && "mb-14")}>
          <IngestForm
            onAdded={() => { setUnfinished(false); refreshLibrary(); }}
            onPartlyAdded={() => { setUnfinished(true); refreshLibrary(); }}
          />
        </div>
      )}
      {library.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {kinds.length > 2 && kinds.map((k) => <button key={k} type="button" className="chip" aria-pressed={k === kind} onClick={() => setKind(k)}>{k}</button>)}
            <span className="ml-auto flex gap-2">
              <span role="radiogroup" aria-label="View" className="inline-flex rounded-full bg-sunken p-1">
                {([[false, "Cards"], [true, "Details"]] as const).map(([d, label]) => (
                  <button key={label} type="button" role="radio" aria-checked={details === d} onClick={() => setDetails(d)} className={cn("rounded-full px-4 py-1.5 text-sm font-bold", details === d ? "bg-surface shadow-card" : "text-fg-muted")}>{label}</button>
                ))}
              </span>
              <button type="button" className="chip" onClick={() => { refreshLibrary(); toast("Up to date"); }}>Refresh</button>
            </span>
          </div>
          {details ? (
            <DataTable className="mt-6" head={["File", "Type", "From", { label: "Passages", right: true }, "Added", "Who can search it", "ID"]} minWidth="60rem">
              {shown.map((d) => (
                <tr key={d.doc_id} className="align-top">
                  <td className="font-semibold">
                    <button type="button" onClick={() => setOpened(d)} className="rounded text-left underline decoration-border-strong decoration-1 underline-offset-4 hover:decoration-fg">
                      <bdi dir="auto" className="break-words">{d.document_name ?? "Untitled file"}</bdi>
                    </button>
                  </td>
                  <td>{fileKind(d.document_name).label}</td>
                  <td className="max-w-[16rem] break-all text-fg-muted" title={d.source_path ?? undefined}>{fileOrigin(d.source_path)}</td>
                  <td className="text-right">{formatNumber(d.chunk_count)}</td>
                  <td className="whitespace-nowrap text-fg-muted">{formatWhen(d.added_at)}</td>
                  <td className="whitespace-nowrap">{d.shared ? "Everyone" : "Only you"}</td>
                  <td className="break-all font-mono text-sm text-fg-muted">{d.doc_id}</td>
                </tr>
              ))}
            </DataTable>
          ) : (
            <ul className="mt-6 grid grid-cols-2 gap-x-6 gap-y-8 md:grid-cols-3 xl:grid-cols-5">
              {shown.map((d) => (
                <li key={d.doc_id}>
                  <FileCard name={d.document_name} onAsk={() => askAbout(d.doc_id)} onOpen={() => setOpened(d)}>
                    <p className="flex flex-wrap items-center gap-x-2 text-[0.9375rem] text-fg-muted">
                      {plural(d.chunk_count, "passage")}
                      {d.shared
                        ? <span className="inline-flex items-center gap-1"><PeopleIcon /><span className="sr-only">Shared with </span>Everyone</span>
                        : <span className="inline-flex items-center gap-1"><LockIcon />Only you</span>}
                    </p>
                  </FileCard>
                </li>
              ))}
            </ul>
          )}
          {isAdmin && (
            <Panel className="mt-14" title="Delete every file" description="Removes every file on this server, other people’s too. This can’t be undone.">
              {confirming ? (
                <div className="flex flex-wrap items-center gap-3">
                  <p className="w-full font-bold">
                    Delete {onServer != null ? `all ${plural(onServer, "file")} on this server` : "every file on this server"}?
                    {others > 0 && <span className="font-normal text-fg-muted"> {plural(others, "file")} of those {others === 1 ? "belongs" : "belong"} to other people.</span>}
                  </p>
                  <Button variant="danger" onClick={deleteAll} loading={deleting}>Delete everything</Button>
                  <Button variant="secondary" onClick={() => setConfirming(false)} disabled={deleting}>Keep them</Button>
                </div>
              ) : (
                <Button variant="warn" size="sm" onClick={() => setConfirming(true)}>Delete all files</Button>
              )}
            </Panel>
          )}
        </>
      )}

      <Sheet open={adding} onClose={() => setAdding(false)} title="Add files" description="They are read, split into passages and ready to ask about in a few seconds.">
        <IngestForm onAdded={() => { refreshLibrary(); toast("Added to your files"); }} onPartlyAdded={refreshLibrary} />
      </Sheet>
      <FileSheet
        file={opened} onClose={() => setOpened(null)}
        onAsk={(file) => askAbout(file.doc_id)}
        onDeleted={(file) => {
          setOpened(null);
          if (lookIn === file.doc_id) setLookIn(null);
          refreshLibrary();
          toast("File deleted");
        }}
      />
    </>
  );
}
