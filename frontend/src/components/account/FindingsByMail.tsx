"use client";

import * as React from "react";
import { Line, LINES } from "@/components/settings/Lines";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Panel } from "@/components/ui/Page";
import { useToast } from "@/components/ui/Toast";
import { Toggle } from "@/components/ui/Toggle";
import { useWrittenAgain } from "@/components/ui/useWrittenAgain";
import { newsletterApi, type MailState } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { NEWSLETTER_FROM_AGE } from "@/lib/site";
import { asError } from "@/lib/utils/asError";

const LABEL = "Mail me new findings";
/** Beside the switch, in a word. "Waiting": asked for, and the button in the mail is not pressed yet. */
const WORD: Readonly<Record<MailState, string>> = { none: "Off", pending: "Waiting", confirmed: "On" };

/** The switch for new findings by mail to the account's own address. It takes effect at once. */
export function FindingsByMail() {
  const { user } = useAuth();
  const toast = useToast();
  const [now, setNow] = React.useState<MailState | null>(null);
  /** What went wrong, and what trying again does: ask how it stands, or save the same choice. */
  const [problem, setProblem] = React.useState<{ title: string; error: Error; again: () => void } | null>(null);
  const saving = React.useRef(false);
  const written = useWrittenAgain();

  const load = React.useCallback(async () => {
    setProblem(null);
    try {
      setNow((await newsletterApi.getMine()).state);
    } catch (e) {
      setProblem({ title: "It could not be found out whether new findings are mailed to you", error: asError(e), again: load });
    }
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  const choose = async (on: boolean) => {
    if (saving.current) return; // it stays enabled, so that the keyboard keeps its place
    saving.current = true;
    const before = now;
    setProblem(null);
    // The switch moves at once: to what the server will most likely say.
    setNow(on ? (user?.email_verified ? "confirmed" : "pending") : "none");
    try {
      const { state } = await newsletterApi.setMine(on);
      setNow(state);
      if (state === "confirmed") toast("New findings come to you by mail from now on");
      else if (state === "none") toast("You get no more mails about new findings");
    } catch (e) {
      setNow(before);
      setProblem({ title: "Your choice was not saved", error: asError(e), again: () => void choose(on) });
    } finally {
      saving.current = false;
    }
  };

  return (
    <Panel id="new-findings" title="New findings by mail">
      <ErrorBox title={problem?.title} error={problem?.error ?? null} onRetry={problem?.again} className="mb-4" />
      {(now || !problem) && (
        <div className={LINES}>
          <Line
            name={<span className="font-semibold">{LABEL}</span>}
            value={now && <span aria-hidden="true" className="text-fg-muted">{WORD[now]}</span>}
            control={now ? <Toggle label={LABEL} checked={now !== "none"} onChange={(on) => void choose(on)} />
              : <span role="status" className="waiting h-7 w-12 shrink-0"><span key={written} className="sr-only">Loading your choice</span></span>}
          />
        </div>
      )}
      <p className="mt-2 max-w-[62ch] text-pretty text-fg-muted">
        Sent to <span className="[overflow-wrap:anywhere]">{user?.email}</span>. A few a month at most. Stop them here or with the link in any of them.
        For people of {NEWSLETTER_FROM_AGE} and over.
      </p>
      {/* Read out when it comes, so it is there all the time. */}
      <p role="status" className={now === "pending" ? "mt-3 font-medium" : undefined}>{now === "pending" && "Check your mail and press the button in it."}</p>
    </Panel>
  );
}
