"use client";

import * as React from "react";
import { authApi, type UserStats } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Panel, Stat } from "@/components/ui/Page";
import { useToast } from "@/components/ui/Toast";
import { formatNumber } from "@/lib/utils/format";

/** What the signed-in person has done. Clearing it affects nobody else. */
export function UserStatsPanel() {
  const toast = useToast();
  const [stats, setStats] = React.useState<UserStats | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);

  const fetchInto = React.useCallback(async (request: () => Promise<{ stats: UserStats }>) => {
    setError(null);
    try {
      setStats((await request()).stats);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
      return false;
    }
  }, []);
  const load = React.useCallback(() => fetchInto(authApi.getMyStats), [fetchInto]);
  React.useEffect(() => { void load(); }, [load]);

  const clear = async () => {
    setBusy(true);
    if (await fetchInto(authApi.resetMyStats)) toast("Your activity was cleared");
    setBusy(false);
    setConfirming(false);
  };

  const since = stats?.reset_at ? `Since ${new Date(stats.reset_at).toLocaleDateString(undefined, { day: "numeric", month: "long" })}` : "Since you joined";
  return (
    <Panel
      title="Your activity" description={since}
      actions={confirming ? (
        <>
          <span className="font-semibold">Set your counts back to zero?</span>
          <Button size="sm" variant="danger" loading={busy} onClick={clear}>Clear</Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>Keep</Button>
        </>
      ) : <Button size="sm" variant="secondary" onClick={() => setConfirming(true)}>Clear my activity</Button>}
    >
      <ErrorBox error={error} onRetry={load} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Questions asked" value={stats ? formatNumber(stats.asks) : "–"} />
        <Stat label="Searches" value={stats ? formatNumber(stats.searches) : "–"} />
        <Stat label="Files added" value={stats ? formatNumber(stats.documents_ingested) : "–"} />
        <Stat label="Passages added" value={stats ? formatNumber(stats.chunks_ingested) : "–"} />
      </div>
    </Panel>
  );
}
