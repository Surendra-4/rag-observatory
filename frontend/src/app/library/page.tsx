"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FileCard } from "@/components/files/FileCard";
import { fileKind } from "@/components/files/FileCover";
import { IngestForm } from "@/components/ingest/IngestForm";
import { Button } from "@/components/ui/Button";
import { ArrowUpIcon } from "@/components/ui/icons";
import { DataTable, PageHeader, Panel } from "@/components/ui/Page";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { documentsApi } from "@/lib/api";
import { useAsk } from "@/lib/ask/AskContext";
import { useAuth } from "@/lib/auth/AuthContext";
import { formatNumber, plural } from "@/lib/utils/format";
import { APP_HOME } from "@/lib/utils/paths";
import { cn } from "@/lib/utils/cn";

export default function LibraryPage() {
  const router = useRouter();
  const toast = useToast();
  const isAdmin = useAuth().user?.is_admin ?? false;
  const { library, refreshLibrary, setLookIn } = useAsk();
  const [adding, setAdding] = React.useState(false);
  const [kind, setKind] = React.useState("All");
  const [details, setDetails] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);

  React.useEffect(() => { refreshLibrary(); }, [refreshLibrary]);
  React.useEffect(() => { document.title = "Files · VectorFlow"; }, []);

  if (!library) return <><PageHeader title="Files" /><div className="grid grid-cols-2 gap-6 md:grid-cols-5">{Array.from({ length: 5 }, (_, i) => <div key={i} className="waiting aspect-[10/7] rounded-card" />)}</div></>;
  const kinds = ["All", ...Array.from(new Set(library.map((d) => fileKind(d.document_name).label)))];
  const shown = kind === "All" ? library : library.filter((d) => fileKind(d.document_name).label === kind);
  const askAbout = (docId: string) => { setLookIn(docId); router.push(APP_HOME); };

  const deleteAll = async () => {
    setDeleting(true);
    try {
      await documentsApi.resetIndex(true);
      refreshLibrary();
      toast("Every file was deleted");
    } finally {
      setDeleting(false);
      setConfirming(false);
    }
  };

  const where = (path: string | null | undefined) => (!path ? "Pasted text" : /vfr_upload_/.test(path) ? "Uploaded" : path);
  return (
    <>
      <PageHeader
        title="Files"
        description={library.length ? `${plural(library.length, "file")}, ${plural(library.reduce((n, d) => n + d.chunk_count, 0), "passage")}. Everyone with an account can search them.` : "Everyone with an account can search the files here."}
        actions={library.length > 0 && <Button onClick={() => setAdding(true)}><ArrowUpIcon />Add files</Button>}
      />

      {library.length === 0 ? (
        <div className="max-w-[44rem]"><IngestForm onAdded={refreshLibrary} /></div>
      ) : (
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
            <DataTable className="mt-6" head={["File", "Type", "From", { label: "Passages", right: true }, "ID"]} minWidth="44rem">
              {shown.map((d) => (
                <tr key={d.doc_id} className="align-top">
                  <td className="font-semibold"><bdi dir="auto" className="break-words">{d.document_name ?? "Untitled file"}</bdi></td>
                  <td>{fileKind(d.document_name).label}</td>
                  <td className="max-w-[18rem] break-all text-fg-muted" title={d.source_path ?? undefined}>{where(d.source_path)}</td>
                  <td className="text-right">{formatNumber(d.chunk_count)}</td>
                  <td className="break-all font-mono text-sm text-fg-muted">{d.doc_id}</td>
                </tr>
              ))}
            </DataTable>
          ) : (
            <ul className="mt-6 grid grid-cols-2 gap-x-6 gap-y-8 md:grid-cols-3 xl:grid-cols-5">
              {shown.map((d) => (
                <li key={d.doc_id}>
                  <FileCard name={d.document_name} onAsk={() => askAbout(d.doc_id)}>
                    <p className="text-[0.9375rem] text-fg-muted">{plural(d.chunk_count, "passage")}</p>
                  </FileCard>
                </li>
              ))}
            </ul>
          )}
          {isAdmin && (
            <Panel className="mt-14" title="Delete every file" description="Removes the whole library, for everyone. This can’t be undone.">
              {confirming ? (
                <div className="flex flex-wrap items-center gap-3">
                  <p className="w-full font-bold">Delete {library.length === 1 ? "the only file" : `all ${formatNumber(library.length)} files`}?</p>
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
        <IngestForm onAdded={() => { refreshLibrary(); toast("Added to the library"); }} />
      </Sheet>
    </>
  );
}
