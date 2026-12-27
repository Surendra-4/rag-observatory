"use client";

import * as React from "react";
import { LibraryProblem } from "@/components/files/LibraryProblem";
import { StatusBadge } from "@/components/layout/StatusBadge";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { ChevronIcon } from "@/components/ui/icons";
import { Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Waiting } from "@/components/ui/Section";
import { Help } from "@/components/ui/Term";
import { useToast } from "@/components/ui/Toast";
import { Panel } from "@/components/ui/Page";
import { cacheApi, statusApi, type CacheStatsResponse, type StatusResponse } from "@/lib/api";
import { resolveBaseUrl } from "@/lib/api/client";
import { GLOSSARY } from "@/lib/learn/glossary";
import { asError } from "@/lib/utils/asError";
import { cn } from "@/lib/utils/cn";
import { formatNumber, formatShare, formatUptime, plural } from "@/lib/utils/format";
import { Fact, FieldLine, hintId, LINES } from "./Lines";

/** Too long for a line on a phone, so it says where it may break. */
const ENCRYPT = <>RAG_DATABASE__<wbr />ENCRYPT_PASSAGES</>;

/** What it means for whoever has files here, and then how that comes and what changes it. */
const ENCRYPTION: Record<NonNullable<StatusResponse["passages_encrypted"]>, [consequence: string, why: React.ReactNode]> = {
  all: ["A copy of the database can’t be read without this server’s key.", "Every file is encrypted in it with RAG_SECRET_KEY."],
  some: [
    "Anyone with a copy of the database can read some of the files.",
    <>They were added while encryption was off. Restart the server with {ENCRYPT} on, and they are encrypted too.</>,
  ],
  none: ["Anyone with a copy of the database can read the files.", <>They are not encrypted in it. Set {ENCRYPT} to encrypt them.</>],
};

/** Where the server reads files itself: what that means for everyone, and why it does. */
const READS_ITSELF: Partial<Record<NonNullable<StatusResponse["files_read"]>, React.ReactNode>> = {
  together: "It reads files itself, because it could not start a separate process for that. Its log says why.",
  off: <>It reads files itself, because RAG_INGESTION__<wbr />READ_APART is off. With it on, each file is read by a process that is stopped when it takes too long.</>,
};

/** What the cache is good for. A search that is asked for its steps, as all of the app's are, is never answered from it. */
const keptIn = (backend: string) =>
  `Kept in ${backend === "redis" ? "Redis" : "memory"} for a while: the numbers made from texts, other wordings of questions, and search results. The app uses the first two again. Its searches still run in full, because it shows every step of them, so only other programs get a kept result.`;

/** Server status, cache and, closed, what only a developer needs: the library's fingerprint, and a backend address kept in this browser. */
export function SettingsPanel() {
  const toast = useToast();
  const [status, setStatus] = React.useState<StatusResponse | null>(null);
  const [cache, setCache] = React.useState<CacheStatsResponse | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  /** Why the cache could not be cleared. */
  const [notCleared, setNotCleared] = React.useState<Error | null>(null);
  const [loading, setLoading] = React.useState(true);

  const [baseUrlInput, setBaseUrlInput] = React.useState("");
  const [savedHint, setSavedHint] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, c] = await Promise.all([
        statusApi.getStatus(),
        cacheApi.getCacheStats(),
      ]);
      setStatus(s);
      setCache(c);
    } catch (e) {
      setError(asError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    setBaseUrlInput(resolveBaseUrl());
    void load();
  }, [load]);

  const saveBaseUrl = () => {
    try {
      if (baseUrlInput) {
        window.localStorage.setItem("rag_api_base_url", baseUrlInput);
      } else {
        window.localStorage.removeItem("rag_api_base_url");
      }
      setSavedHint("Saved. Reload the page to use it everywhere.");
    } catch (e) {
      setSavedHint(`Could not save: ${(e as Error).message}`);
    }
  };

  const clearCache = async () => {
    setNotCleared(null);
    try {
      await cacheApi.clearCache();
      toast("Cache cleared");
      await load();
    } catch (e) {
      setNotCleared(asError(e));
    }
  };

  if (loading && !status) return <Waiting label="Loading the server status" />;
  const encryption = status?.passages_encrypted ? ENCRYPTION[status.passages_encrypted] : undefined;
  const readsItself = status?.files_read ? READS_ITSELF[status.files_read] : undefined;

  return (
    <div className="space-y-6">
      <LibraryProblem problem={status?.library_problem} />
      <ErrorBox title="The state of the server did not load" error={error} onRetry={load} />
      {status && (
        <Panel
          title="Server" actions={<StatusBadge />}
          description={`Running for ${formatUptime(status.uptime_s)}, with ${plural(status.documents_ingested, "file")} in ${plural(status.chunks_indexed, "passage")}.`}
        >
          {encryption && <Note tone={status.passages_encrypted === "all" ? "plain" : "warning"} title={encryption[0]} className="mb-4">{encryption[1]}</Note>}
          {readsItself && <Note tone="warning" title="One bad file can keep everyone on this server waiting." className="mb-4">{readsItself}</Note>}
          <dl className={LINES}>
            <Fact name="Version" value={status.app_version} />
            <Fact name={GLOSSARY["vector-store"].name} value={status.vector_store_backend === "database" ? "In its database" : "On its own disk"} />
            <Fact name={GLOSSARY["embedding-model"].name} value={status.embedder_model} />
            <Fact name={GLOSSARY.reranker.name} value={!status.reranker_enabled ? "Off" : status.reranker_model ? `On, with ${status.reranker_model}` : "On"} />
            <Fact name={GLOSSARY["query-expansion"].name} value={status.expansion_enabled ? "On" : "Off"} />
          </dl>
        </Panel>
      )}
      {cache && (cache.backend === "null" ? <Panel title="Cache" description="Off. Every search runs in full." /> : (
        <Panel title="Cache" actions={<><Help title="Cache" className="me-2">{keptIn(cache.backend)}</Help><Button size="sm" variant="secondary" onClick={clearCache}>Clear cache</Button></>}>
          <ErrorBox title="Clearing the cache did not finish" error={notCleared} onRetry={clearCache} className="mb-4" />
          <dl className={LINES}>
            <Fact name="Found there" value={formatShare(cache.hit_ratio)} note={`${formatNumber(cache.hits)} of ${formatNumber(cache.hits + cache.misses)} look-ups`} />
            <Fact name="Not there" value={formatNumber(cache.misses)} />
            <Fact name="Saved" value={formatNumber(cache.sets)} />
            <Fact name="Errors" value={formatNumber(cache.errors)} />
          </dl>
        </Panel>
      ))}
      <details className="border-t border-border pb-4 pt-6">
        <summary className="flex w-full items-center justify-between font-display text-2xl leading-tight tracking-[-0.01em]">For developers<ChevronIcon className="text-xl text-fg-muted" /></summary>
        <div className={cn(LINES, "mt-3")}>
          {status && (
            <dl>
              <Fact
                name="Library fingerprint"
                value={<><span className="break-all font-mono text-sm">{status.corpus_fingerprint ?? "none yet"}</span><span className="mt-1 block text-sm text-fg-muted">Made from the stored passages, so it changes when they do.</span></>}
              />
            </dl>
          )}
          <form onSubmit={(e) => { e.preventDefault(); saveBaseUrl(); }}>
            <FieldLine label="Backend address" htmlFor="backend-url" hint="For this browser only. Leave it empty to use the normal address.">
              <div className="flex gap-2">
                <Input id="backend-url" value={baseUrlInput} onChange={(e) => setBaseUrlInput(e.target.value)} placeholder="http://localhost:8000" inputMode="url" aria-describedby={hintId("backend-url")} />
                <Button type="submit" variant="secondary">Save</Button>
              </div>
              {savedHint && <p role="status" className="mt-2">{savedHint}</p>}
            </FieldLine>
          </form>
        </div>
      </details>
    </div>
  );
}
