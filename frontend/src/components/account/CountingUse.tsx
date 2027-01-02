"use client";

import * as React from "react";
import Link from "next/link";
import { Line, LINES } from "@/components/settings/Lines";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { useToast } from "@/components/ui/Toast";
import { Panel } from "@/components/ui/Page";
import { Toggle } from "@/components/ui/Toggle";
import { useWrittenAgain } from "@/components/ui/useWrittenAgain";
import { useAuth } from "@/lib/auth/AuthContext";
import { counting, setCounted, type Counting } from "@/lib/usage";
import { setTold } from "@/lib/usageTold";
import { asError } from "@/lib/utils/asError";

/** The switch for counting how this account uses the site. It takes effect at once. */
export function CountingUse() {
  const { user } = useAuth();
  const toast = useToast();
  const [now, setNow] = React.useState<Counting | null>(null);
  /** What went wrong, and what trying again does: ask how it stands, or save the same choice. */
  const [problem, setProblem] = React.useState<{ title: string; error: Error; again: () => void } | null>(null);
  const saving = React.useRef(false);
  const written = useWrittenAgain();

  const load = React.useCallback(async () => {
    setProblem(null);
    try {
      setNow(await counting(true));
    } catch (e) {
      setProblem({ title: "It could not be found out whether your use is counted", error: asError(e), again: load });
    }
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  const choose = async (on: boolean) => {
    if (saving.current) return; // it stays enabled, so that the keyboard keeps its place
    saving.current = true;
    setProblem(null);
    setNow({ server: true, here: on });
    try {
      setNow(await setCounted(on));
      if (user) setTold(user.id); // whoever finds the switch knows of it
      toast(on ? "Your use of the site is counted from now on" : "Counting is off, and what was counted for you is deleted");
    } catch (e) {
      setNow({ server: true, here: !on });
      setProblem({ title: "Your choice was not saved", error: asError(e), again: () => void choose(on) });
    } finally {
      saving.current = false;
    }
  };

  const off = now !== null && !now.server;
  return (
    <Panel
      id="usage" title="Counting how you use the site"
      description={off
        ? "Counting is off on this server: nothing of how you use the site is counted."
        : "The site counts which pages and features you use, when, how often and how long things take, and never the text of your questions, answers or files. Turning this off also deletes what was counted for you."}
    >
      <ErrorBox title={problem?.title} error={problem?.error ?? null} onRetry={problem?.again} className="mb-4" />
      {!off && (now || !problem) && (
        <div className={LINES}>
          <Line
            name={<span className="font-semibold">Count how I use the site</span>}
            value={now && <span aria-hidden="true" className="text-fg-muted">{now.here ? "On" : "Off"}</span>}
            control={now ? <Toggle label="Count how I use the site" checked={now.here} onChange={(on) => void choose(on)} />
              : <span role="status" className="waiting h-7 w-12 shrink-0"><span key={written} className="sr-only">Loading your choice</span></span>}
          />
        </div>
      )}
      <p className={off ? undefined : "mt-4"}><Link href="/privacy#usage" className="link relative before:absolute before:-inset-x-2 before:-inset-y-2.5">{off ? "See what is counted when it is on" : "See everything that is counted"}</Link></p>
    </Panel>
  );
}
