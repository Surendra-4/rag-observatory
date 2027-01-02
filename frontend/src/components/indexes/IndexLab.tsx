"use client";

import * as React from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { PlusIcon } from "@/components/ui/icons";
import { Note } from "@/components/ui/Note";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Facts, Waiting } from "@/components/ui/Section";
import { TermPill } from "@/components/ui/Term";
import { useToast } from "@/components/ui/Toast";
import { ApiError, indexesApi, statusApi } from "@/lib/api";
import type { CompatibilityReport, IndexListResponse, IndexProfile, StatusResponse } from "@/lib/api/types";
import { termOf } from "@/lib/learn/terms";
import { asError } from "@/lib/utils/asError";
import { cn } from "@/lib/utils/cn";
import { formatNumber, formatShare, formatWhen, plural } from "@/lib/utils/format";
import { CompareRecipes } from "./CompareRecipes";
import { RoomSection } from "./lab/RoomSection";
import { NewIndexSheet } from "./NewIndexSheet";
import { RecipeTag } from "./RecipeTag";
import type { ServerRecipe } from "./serverRecipes";
import { isOver, useServerJob } from "./useServerJob";

type Loaded = Pick<IndexListResponse, "indexes" | "problem"> & { active: string | null; recipes: ServerRecipe[] };
/** What is being done, and with which index: "" for the default one. */
type Busy = { name: string; doing: "use" | "delete" };

/** The admin's tools for the server's own indexes: the one in use, the others, building one, and comparing recipes. */
export function IndexLab() {
  const toast = useToast();
  const [status, setStatus] = React.useState<StatusResponse | null>(null);
  const [loaded, setLoaded] = React.useState<Loaded | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState<Busy | null>(null);
  const [reports, setReports] = React.useState<Record<string, CompatibilityReport>>({});
  const [creating, setCreating] = React.useState(false);

  const load = React.useCallback(async () => {
    setError(null);
    try {
      const now = await statusApi.getStatus();
      setStatus(now);
      if (now.hosted) return;
      const [{ indexes, problem, active }, { recipes }] = await Promise.all([indexesApi.listIndexes(), indexesApi.listRecipes()]);
      setLoaded({ indexes, problem, active: active ?? null, recipes });
    } catch (e) {
      setError(asError(e));
    }
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  if (status?.hosted || (!status && !error)) return null;

  /** `said`: what to say of it once it is done. */
  const act = async <T,>(busy: Busy, action: () => Promise<T>, said: (answer: T) => Parameters<typeof toast>) => {
    setBusy(busy);
    setError(null);
    try {
      toast(...said(await action()));
      await load();
    } catch (e) {
      // A refused switch says why the index does not fit the library any more.
      const report = e instanceof ApiError && e.status === 409 ? (e.details?.compatibility as CompatibilityReport | undefined) : undefined;
      if (report) setReports((all) => ({ ...all, [busy.name]: report }));
      else setError(asError(e));
    } finally {
      setBusy(null);
    }
  };
  const check = async (name: string) => {
    try {
      const { report } = await indexesApi.getCompatibility(name);
      setReports((all) => ({ ...all, [name]: report }));
    } catch (e) {
      setError(asError(e));
    }
  };

  // It has one name only, so none goes beside the term.
  const { term, explanation } = termOf("faiss");
  return (
    <RoomSection
      id="server-indexes"
      title="Server indexes"
      term={<TermPill term={term} explanation={explanation} />}
      description="This server answers everybody’s questions with one index over all the files on it. Build others, measure them, and choose the one in use."
      actions={loaded && loaded.indexes.length > 0 && <Button variant="secondary" onClick={() => setCreating(true)}><PlusIcon />New index</Button>}
    >
      <ErrorBox title={loaded ? undefined : "The server’s indexes did not load"} error={error} onRetry={load} className="mb-6" />
      {!status || !loaded ? !error && <Waiting label="Loading the server’s indexes" /> : (
        <>
          <div className="grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
            <InUse status={status} active={loaded.active} busy={busy?.name === ""} onDefault={() => act({ name: "", doing: "use" }, indexesApi.activateDefault, () => ["Back to the default index"])} />
            <div className="min-w-0">
              <h3 className="font-display text-[1.375rem] font-normal leading-tight tracking-[-0.01em]">Built on this server</h3>
              {loaded.problem && <Note className="mt-4" tone="warning">{loaded.problem}</Note>}
              <Building
                creating={creating} onClose={() => setCreating(false)} recipes={loaded.recipes} taken={loaded.indexes.map(({ name }) => name)} status={status} onOver={load}
                none={loaded.indexes.length === 0 && (
                  <>
                    {!loaded.problem && <p className="mt-2 max-w-[50ch] text-fg-muted">There are none yet. Build one to compare it with the default index. It is made from the passages on this server now.</p>}
                    <Button variant="secondary" className="mt-4" onClick={() => setCreating(true)}><PlusIcon />New index</Button>
                  </>
                )}
              />
              {loaded.indexes.length > 0 && (
                <ul className="mt-4 divide-y divide-border border-t border-border">
                  {loaded.indexes.map((index) => (
                    <Row
                      key={index.name} index={index} recipes={loaded.recipes} inUse={index.name === loaded.active} report={reports[index.name]} busy={busy}
                      onUse={() => act({ name: index.name, doing: "use" }, () => indexesApi.switchIndex(index.name), () => [`Now answering with ${index.name}`])}
                      onCheck={() => check(index.name)}
                      onDelete={() => act({ name: index.name, doing: "delete" }, () => indexesApi.deleteIndex(index.name), ({ not_cleaned }) => (not_cleaned > 0
                        ? [`${index.name} is off the list, but its files could not be removed and may still hold text. The server’s log says where.`, "problem"]
                        : [`Deleted ${index.name}`]))}
                    />
                  ))}
                </ul>
              )}
            </div>
          </div>
          <CompareRecipes recipes={loaded.recipes} passages={status.chunks_indexed} dim={status.embedder_dimension} />
        </>
      )}
    </RoomSection>
  );
}

const STORES: Readonly<Record<string, string>> = { faiss: "FAISS", chromadb: "Chroma" };

/** The index that answers questions now, and what choosing another one changes. */
function InUse({ status, active, busy, onDefault }: { status: StatusResponse; active: string | null; busy: boolean; onDefault: () => void }) {
  return (
    <div className="min-w-0">
      <h3 className="font-display text-[1.375rem] font-normal leading-tight tracking-[-0.01em]">Answering questions now</h3>
      <p className="mt-2 break-words font-display text-xl italic">{active ?? "The default index"}</p>
      <Facts
        className="mt-2"
        rows={[
          ["Passages", formatNumber(status.chunks_indexed)],
          ["Numbers in each vector", formatNumber(status.embedder_dimension)],
          ["Embedding model", status.embedder_model],
          ["Kept in", STORES[active ? "faiss" : status.vector_store_backend] ?? status.vector_store_backend],
        ]}
      />
      {active && <Button variant="secondary" size="sm" className="mt-3" loading={busy} onClick={onDefault}>Use the default index</Button>}
      <Note className="mt-6" title="What choosing another one changes">
        <p>
          Someone who is signed in searches their own passages, and those are compared one by one whatever index is in use. So clusters and graphs change nothing in their
          answers. Compressed ones do, because the short codes are compared in place of the full vectors.
        </p>
        <p className="mt-2">A restart, or any change to the files, brings the default index back.</p>
      </Note>
    </div>
  );
}

/** Builds an index on the server, and follows it: also one that was under way when this page was opened. */
function Building({ creating, onClose, recipes, taken, status, onOver, none }: {
  creating: boolean; onClose: () => void; recipes: ServerRecipe[]; taken: string[]; status: StatusResponse; onOver: () => void;
  /** What says that there are none, for as long as the first one is not on its way. */
  none: React.ReactNode;
}) {
  const toast = useToast();
  const { job, lost, refused, again, follow } = useServerJob("index_build");
  const name = job?.label.replace(/^Build index /, "") ?? "";
  const over = job !== null && isOver(job);
  const why = (key: "not_active_because" | "not_measured_because") => (typeof job?.result?.[key] === "string" ? job.result[key] : null);
  const [idle, unmeasured] = [why("not_active_because"), why("not_measured_because")];

  // Once for each job.
  React.useEffect(() => {
    if (!over) return;
    if (job?.status === "succeeded" && !idle) toast(job.result?.made_active ? `${name} is built and answers questions now` : `Built ${name}`);
    onOver();
  }, [over, job?.id]);

  return (
    <>
      {job?.status === "failed" && <ErrorBox className="mt-4" title={`${name} was not built`} error={new Error(job.error || "The server did not say why.")} />}
      {idle && <Note className="mt-4" tone="warning" title={`${name} is built, but not in use`}>{idle}</Note>}
      {unmeasured && <Note className="mt-4" tone="warning" title={`${name} is built, but not measured`}>{unmeasured}</Note>}
      {job && !over ? (
        <div className="mt-4 border-y border-border py-4">
          <p className="mb-2 break-words font-semibold">Building {name}</p>
          <ProgressBar value={job.progress} label={job.message || "Waiting for its turn"} name={`Building ${name}`} />
          <p className="mt-2 text-sm text-fg-muted">{lost ? "The server does not answer. It is asked again until it does." : "The server goes on with it when you leave this page."}</p>
        </div>
      ) : none}
      <ErrorBox className="mt-4" title={job ? `The server does not say how far ${name} is` : "The server did not say whether it is building one now"} error={refused} onRetry={again} />
      {!job && lost && <p className="mt-4 text-sm text-fg-muted">The server did not say whether it is building one now. It is asked again until it does.</p>}
      <NewIndexSheet
        open={creating} onClose={onClose} recipes={recipes} taken={taken} building={job && !over ? name : null} dim={status.embedder_dimension} passages={status.chunks_indexed}
        onStarted={(started, id) => {
          follow(id, `Build index ${started}`);
          onClose();
        }}
      />
    </>
  );
}

/** One of the server's indexes, with what can be done with it. */
function Row({ index, recipes, inUse, report, busy, onUse, onCheck, onDelete }: {
  index: IndexProfile;
  recipes: ServerRecipe[];
  inUse: boolean;
  /** Whether it still fits the library, once somebody asked. */
  report: CompatibilityReport | undefined;
  busy: Busy | null;
  onUse: () => void;
  onCheck: () => void;
  onDelete: () => void;
}) {
  const { name, index_type, num_vectors, created_at, metrics } = index;
  const at = (doing: Busy["doing"]) => busy?.name === name && busy.doing === doing;
  const recall = metrics?.recall_at_k;
  const settings = Object.entries({ ...index.build_params, ...index.search_params }).map(([key, value]) => `${key} ${formatNumber(value)}`);
  return (
    <li className="py-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h4 className="min-w-0 text-lg"><RecipeTag id={index_type} recipes={recipes} name={name} /></h4>
        {inUse && <Badge tone="success">In use</Badge>}
      </div>
      <p className="mt-1">
        {plural(num_vectors, "passage")}, {typeof recall === "number" ? `finds ${formatShare(recall)} of the true nearest` : "not measured"}, built {formatWhen(created_at)}.
      </p>
      {settings.length > 0 && <p className="mt-0.5 text-sm text-fg-muted">{settings.join(", ")}</p>}
      {report && (
        <Note className="mt-3" tone={report.compatible ? "success" : "warning"} title={report.compatible ? `${name} still fits: it holds the passages on this server now` : `${name} does not fit this server any more`}>
          {report.issues.length > 0 && <ul className="list-inside list-disc">{report.issues.map((issue) => <li key={issue.field + issue.message}>{issue.message}</li>)}</ul>}
        </Note>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!inUse && <Button size="sm" variant="secondary" disabled={busy !== null} loading={at("use")} onClick={onUse}>Use<span className="sr-only"> {name}</span></Button>}
        <Button size="sm" variant="ghost" className={cn(inUse && "-ms-4")} aria-label={`Check if it still fits: ${name}`} onClick={onCheck}>Check if it still fits</Button>
        <span className="ms-auto"><ConfirmButton disabled={busy !== null} loading={at("delete")} confirm="Delete index" about={name} onConfirm={onDelete}>Delete</ConfirmButton></span>
      </div>
    </li>
  );
}
