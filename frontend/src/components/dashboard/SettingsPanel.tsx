"use client";

import * as React from "react";
import { LibraryProblem } from "@/components/files/LibraryProblem";
import { StatusBadge } from "@/components/layout/StatusBadge";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field, Input } from "@/components/ui/Input";
import { Waiting } from "@/components/ui/Section";
import { Panel, Stat } from "@/components/ui/Page";
import { useToast } from "@/components/ui/Toast";
import { cacheApi, statusApi, ApiError, type CacheStatsResponse, type StatusResponse } from "@/lib/api";
import { resolveBaseUrl } from "@/lib/api/client";
import { formatNumber, formatPercent, formatUptime } from "@/lib/utils/format";

/** How many of the passages a hosted server keeps in its database are encrypted. Sent to the admin only. */
type PassageEncryption = "all" | "some" | "none";
type ServerStatus = StatusResponse & { passages_encrypted?: PassageEncryption | null };

/** The value shown, and the one sentence that says what it means. */
const ENCRYPTION: Record<PassageEncryption, [string, string]> = {
  all: ["All files", "A copy of the database cannot be read without this server's key (VFR_SECRET_KEY)."],
  some: [
    "Some files",
    "Files added while encryption was off can be read from a copy of the database until the server restarts with VFR_DATABASE__ENCRYPT_PASSAGES on.",
  ],
  none: ["No files", "Anyone with a copy of the database can read the files; set VFR_DATABASE__ENCRYPT_PASSAGES to encrypt them."],
};

/** Server status, cache, and a backend address kept in this browser. */
export function SettingsPanel() {
  const toast = useToast();
  const [status, setStatus] = React.useState<ServerStatus | null>(null);
  const [cache, setCache] = React.useState<CacheStatsResponse | null>(null);
  const [error, setError] = React.useState<ApiError | Error | null>(null);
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
      setError(e instanceof Error ? e : new Error(String(e)));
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
        window.localStorage.setItem("vfr_api_base_url", baseUrlInput);
      } else {
        window.localStorage.removeItem("vfr_api_base_url");
      }
      setSavedHint("Saved. Reload the page to use it everywhere.");
    } catch (e) {
      setSavedHint(`Could not save: ${(e as Error).message}`);
    }
  };

  const clearCache = async () => {
    try {
      await cacheApi.clearCache();
      toast("Cache cleared");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    }
  };

  if (loading && !status) return <Waiting label="Loading the server status" />;
  const encryption = status?.passages_encrypted ? ENCRYPTION[status.passages_encrypted] : undefined;

  return (
    <div className="space-y-6">
      <LibraryProblem problem={status?.library_problem} />
      <ErrorBox error={error} onRetry={load} />
      {status && (
        <Panel title="Server" actions={<StatusBadge />}>
          <dl className="grid gap-x-10 sm:grid-cols-2">
            {([
              ["Version", `${status.app_name} ${status.app_version}`],
              ["Running for", formatUptime(status.uptime_s)],
              ["Files", formatNumber(status.documents_ingested)],
              ["Passages", formatNumber(status.chunks_indexed)],
              ["Stored in", status.vector_store_backend],
              ["Reads meaning with", status.embedder_model],
              ["Second reading", status.reranker_enabled ? `On, ${status.reranker_model ?? ""}` : "Off"],
              ["Other wordings", status.expansion_enabled ? "On" : "Off"],
              ...(encryption ? [["Encrypted in the database", encryption[0]]] : []),
            ] as Array<[string, string]>).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-6 border-b border-border py-2.5"><dt className="text-fg-muted">{k}</dt><dd className="min-w-0 break-words text-right font-bold">{v}</dd></div>
            ))}
          </dl>
          {encryption && <p className="mt-4 break-words text-sm text-fg-muted">{encryption[1]}</p>}
          <p className="mt-4 break-all text-sm text-fg-muted">Library fingerprint <span className="font-mono">{status.corpus_fingerprint ?? "—"}</span></p>
        </Panel>
      )}
      {cache && (
        <Panel
          title="Cache" description={cache.backend === "null" ? "Off. Every search runs in full." : `Recent searches are kept in ${cache.backend}.`}
          actions={<Button size="sm" variant="secondary" onClick={clearCache} disabled={cache.backend === "null"}>Clear cache</Button>}
        >
          {cache.backend !== "null" && (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label="From cache" value={formatPercent(cache.hit_ratio)} hint={`${formatNumber(cache.hits)} searches`} />
              <Stat label="Searched in full" value={formatNumber(cache.misses)} />
              <Stat label="Saved" value={formatNumber(cache.sets)} />
              <Stat label="Errors" value={formatNumber(cache.errors)} />
            </div>
          )}
        </Panel>
      )}
      <Panel title="Use a different backend" description="Changes this browser only. Leave it empty to use the normal address.">
        <form onSubmit={(e) => { e.preventDefault(); saveBaseUrl(); }}>
          <Field label="Backend address" htmlFor="backend-url" className="max-w-xl">
            <div className="flex gap-2">
              <Input id="backend-url" value={baseUrlInput} onChange={(e) => setBaseUrlInput(e.target.value)} placeholder="http://localhost:8000" inputMode="url" />
              <Button type="submit" variant="secondary">Save</Button>
            </div>
          </Field>
        </form>
        {savedHint && <p role="status" className="mt-2">{savedHint}</p>}
      </Panel>
    </div>
  );
}
