"use client";

import * as React from "react";
import Link from "next/link";
import { authApi, type UserStats } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { TrashIcon } from "@/components/ui/icons";
import { Waiting } from "@/components/ui/Section";
import { useToast } from "@/components/ui/Toast";
import { useFocusFollows } from "@/lib/hooks/useFocusFollows";
import { asError } from "@/lib/utils/asError";
import { Counts, Part } from "./Part";
import { Helped } from "@/components/learn/words";

/** What the signed-in person has done. Clearing it affects nobody else. */
export function UserStatsPanel() {
  const toast = useToast();
  const [stats, setStats] = React.useState<UserStats | null>(null);
  /** What went wrong, and what trying again does: load the counts, or clear them. */
  const [problem, setProblem] = React.useState<{ title: string; error: Error; again: () => void } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const start = React.useRef<HTMLButtonElement>(null);
  const keep = React.useRef<HTMLButtonElement>(null);
  useFocusFollows(confirming, keep, start);

  const load = React.useCallback(async () => {
    setProblem(null);
    try {
      setStats((await authApi.getMyStats()).stats);
    } catch (e) {
      setProblem({ title: "Your activity did not load", error: asError(e), again: load });
    }
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  const clear = async () => {
    setBusy(true);
    setProblem(null);
    try {
      setStats((await authApi.resetMyStats()).stats);
      toast("Your activity was cleared");
    } catch (e) {
      setProblem({ title: "Clearing your activity did not finish", error: asError(e), again: () => void clear() });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  const since = stats?.reset_at ? `Since ${new Date(stats.reset_at).toLocaleDateString(undefined, { day: "numeric", month: "long" })}` : "Since you joined";
  return (
    <Part
      title="Your activity" description={since}
      actions={confirming ? (
        <>
          <span id="clear-question" className="w-full font-semibold">Set your counts back to zero?</span>
          <Button size="sm" variant="danger" loading={busy} onClick={clear}><TrashIcon />Clear my activity</Button>
          {/* The focus comes here first: what is asked is said with it. */}
          <Button ref={keep} size="sm" variant="secondary" aria-describedby="clear-question" disabled={busy} onClick={() => setConfirming(false)}>Keep them</Button>
        </>
      ) : <Button ref={start} size="sm" variant="warn" onClick={() => setConfirming(true)}>Clear my activity</Button>}
    >
      <ErrorBox title={problem?.title} error={problem?.error ?? null} onRetry={problem?.again} className="mb-5" />
      {stats ? (
        <>
          <Counts
            rows={[
              { name: "Questions asked", count: stats.asks },
              // As the server counts its own: a question is searched for too.
              { name: "Searches", count: stats.retrievals },
              { name: "Files added", count: stats.documents_ingested },
              { name: "Passages added", shown: <Helped text="Passages added" words={["chunk"]} />, count: stats.chunks_ingested },
            ]}
          />
          {!(stats.asks || stats.retrievals || stats.documents_ingested) && (
            <p className="mt-5 text-fg-muted">Nothing is counted yet. <Link href="/files" className="link">Add a file</Link> or <Link href="/ask" className="link">ask a question</Link>.</p>
          )}
        </>
      ) : !problem && <Waiting label="Loading your activity" />}
    </Part>
  );
}
