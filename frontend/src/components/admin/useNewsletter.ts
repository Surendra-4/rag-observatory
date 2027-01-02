"use client";

import * as React from "react";
import { whyNot } from "@/components/auth/whyNot";
import { useToast } from "@/components/ui/Toast";
import { ApiError, newsletterApi, type AdminIssue, type AdminNewsletter } from "@/lib/api";
import { asError } from "@/lib/utils/asError";
import { formatNumber } from "@/lib/utils/format";

/** Not for whoever asks, or not on this server: it mails no findings (RAG_NEWSLETTER__ENABLED), or asks nobody to sign in. */
const NOT_THERE = [401, 403, 404];

const stillWaiting = (n: number): string => `${formatNumber(n)} ${n === 1 ? "is" : "are"} still waiting.`;

/** Whether a round changed nothing: asking again would change nothing either, for ever. */
const nothingMoved = (a: AdminIssue, b: AdminIssue): boolean =>
  (["total", "waiting", "sent", "failed", "not_known"] as const).every((count) => a[count] === b[count]);

/**
 * Whether the mail server took none of a round: no mail more was sent, and more failed. The server ends such a batch after two
 * failures, so asking on would fail two more each time and use up the day's mails, until none waits.
 */
const noneTaken = (a: AdminIssue, b: AdminIssue): boolean => b.sent === a.sent && b.failed > a.failed;

export interface Mails {
  data: AdminNewsletter | null;
  /** Why the latest question got nothing. */
  problem: Error | null;
  /** There is nothing of it on this server: the part is left out. */
  off: boolean;
  /** The finding that this page is mailing out now. */
  sending: string | null;
  /** The finding whose test mail is on its way. */
  testing: string | null;
  /** What came of the last thing done to a finding, said under it. */
  note: { slug: string; text: string } | null;
  /** Why the latest test to another address was not sent, said at the field of that address, and for which address. */
  refused: { to: string; words: string } | null;
  reload: () => void;
  /** Starts the mail about a finding if it was not started, and sends one batch after another. */
  send: (issue: AdminIssue) => void;
  /** Puts the failed ones back among the waiting, and sends them. */
  retry: (issue: AdminIssue) => void;
  /** Mails a finding to `to`, or to the admin's own address where that is empty. */
  test: (slug: string, to: string) => void;
}

/**
 * The part of the admin's page about the mails. It asks on arrival and after each action, and not every half minute. A mail
 * about a finding goes out in batches, one request each, for as long as this page is open and in sight: it stops when every
 * one has been tried, when the day's mails are used up, when the tab is hidden, and when the page goes. What was sent is sent.
 */
export function useNewsletter(admin: string): Mails {
  const toast = useToast();
  const [data, setData] = React.useState<AdminNewsletter | null>(null);
  const [problem, setProblem] = React.useState<Error | null>(null);
  const [off, setOff] = React.useState(false);
  const [sending, setSending] = React.useState<string | null>(null);
  const [testing, setTesting] = React.useState<string | null>(null);
  const [note, setNote] = React.useState<Mails["note"]>(null);
  const [refused, setRefused] = React.useState<Mails["refused"]>(null);
  const alive = React.useRef(true);
  /** Which question was asked last: an answer to an earlier one is dropped. */
  const asked = React.useRef(0);
  const running = React.useRef(false);
  const hidden = React.useRef(false);
  const trying = React.useRef(false);

  const load = React.useCallback(async () => {
    const mine = ++asked.current;
    try {
      const came = await newsletterApi.getAdmin();
      if (!alive.current || mine !== asked.current) return;
      setData(came);
      setProblem(null);
    } catch (e) {
      if (!alive.current || mine !== asked.current) return;
      if (e instanceof ApiError && NOT_THERE.includes(e.status)) setOff(true);
      else setProblem(asError(e));
    }
  }, []);

  React.useEffect(() => {
    alive.current = true;
    const seen = () => { if (document.visibilityState === "hidden") hidden.current = true; };
    document.addEventListener("visibilitychange", seen);
    void load();
    return () => {
      alive.current = false;
      document.removeEventListener("visibilitychange", seen);
    };
  }, [load]);

  const merge = React.useCallback((line: AdminIssue) => {
    setData((was) => was && { ...was, issues: was.issues.map((one) => (one.slug === line.slug ? { ...one, ...line } : one)) });
  }, []);

  const rounds = React.useCallback(async (issue: AdminIssue, first: (() => Promise<AdminIssue>) | null) => {
    if (running.current) return;
    running.current = true;
    hidden.current = false;
    setSending(issue.slug);
    setNote(null);
    const say = (text: string) => setNote({ slug: issue.slug, text });
    let line = issue;
    /** Whether a batch was asked for. Before that no mail can have left. */
    let tried = false;
    try {
      if (first) {
        line = await first();
        merge(line);
      }
      while (alive.current) {
        if (hidden.current) {
          say(`Sending stopped when the tab was hidden: ${stillWaiting(line.waiting)}`);
          break;
        }
        tried = true;
        const batch = await newsletterApi.next(issue.slug);
        merge(batch);
        if (batch.done) break;
        if (batch.day_used_up) {
          say(`Daily email limit reached. Send the other ${formatNumber(batch.waiting)} tomorrow.`);
          break;
        }
        if (nothingMoved(line, batch) || noneTaken(line, batch)) {
          say(`Sending stopped, because the last round sent nothing: ${stillWaiting(batch.waiting)}`);
          break;
        }
        line = batch;
      }
    } catch (e) {
      const why = whyNot(e, "The server did not answer.");
      say(tried ? `Sending stopped. ${why} What was sent stays sent.` : `Nothing was sent. ${why}`);
    } finally {
      running.current = false;
      if (alive.current) {
        setSending(null);
        void load();
      }
    }
  }, [load, merge]);

  const send = React.useCallback((issue: AdminIssue) => {
    void rounds(issue, issue.state === "not_sent" ? () => newsletterApi.start(issue.slug) : null);
  }, [rounds]);
  const retry = React.useCallback((issue: AdminIssue) => { void rounds(issue, () => newsletterApi.again(issue.slug)); }, [rounds]);

  const test = React.useCallback(async (slug: string, to: string) => {
    if (trying.current) return;
    trying.current = true;
    setTesting(slug);
    setNote(null);
    setRefused(null);
    try {
      await newsletterApi.sendTest(slug, to);
      toast(to ? "The test was sent" : `Test sent to ${admin}`); // another address is not said back
    } catch (e) {
      const words = whyNot(e, "The test was not sent. Please try again.");
      if (to) setRefused({ to, words });
      else setNote({ slug, text: words });
    } finally {
      trying.current = false;
      if (alive.current) {
        setTesting(null);
        void load(); // a test counts against the day too
      }
    }
  }, [admin, load, toast]);

  return { data, problem, off, sending, testing, note, refused, reload: () => void load(), send, retry, test: (slug, to) => void test(slug, to) };
}
