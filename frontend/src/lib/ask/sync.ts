"use client";

import * as React from "react";
import { conversationsApi } from "@/lib/api";
import { getToken, tokenAccount } from "@/lib/auth/token";
import { isDeleted, onlyHere, takeIn, toSend } from "./conversations";

/** Why this browser's list may differ from the account's: the exchange failed, or the server could not open some of them. */
export type SyncProblem = "failed" | "unreadable";

/** More than there is ever to exchange, so that a misunderstanding comes to an end. */
const MAX_ROUNDS = 50;
/** After a failure it is tried again this much later each time; after that, only when something calls for it. */
const RETRY_MS = [5_000, 30_000, 120_000];
/** Coming back to the page asks the server at most this often. */
const QUIET_MS = 15_000;

/**
 * Requests go out under whoever is signed in at that moment, and another tab may just
 * have signed someone else in. One account's conversations must not end up in another's,
 * or a "delete all" delete theirs, so this is looked at right before every request.
 */
const signedInAs = (userId: string): boolean => tokenAccount(getToken()) === userId;

/** Delete a conversation, or all of them, from the account. */
export async function deleteFromAccount(userId: string, id?: string): Promise<void> {
  if (!signedInAs(userId)) throw new Error("Someone else is signed in.");
  await (id === undefined ? conversationsApi.deleteAllConversations() : conversationsApi.deleteConversation(id));
}

/**
 * Hand in what the account does not have and take in what this browser does not, until
 * both have the same. Rejects when a request fails; what was exchanged by then stays.
 * `wanted` turns false when the person signs out or the page moves on.
 */
export async function bringTogether(userId: string, wanted: () => boolean, onChange: () => void): Promise<SyncProblem | null> {
  let unreadable = false;
  let asked = "";
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const request = toSend(userId);
    const asking = JSON.stringify(request);
    if (asking === asked) break; // the same again would get the same answer
    asked = asking;
    if (!signedInAs(userId)) return null;
    const got = await conversationsApi.syncConversations(request);
    if (!wanted()) return null;
    if (takeIn(userId, request, got)) onChange();
    // Deleted here while another tab was still handing it in.
    for (const c of got.conversations) if (isDeleted(userId, c.id)) await deleteFromAccount(userId, c.id);
    unreadable ||= got.unreadable;
    if (!got.more && !toSend(userId).changed.length) break;
  }
  return unreadable ? "unreadable" : null;
}

/**
 * Keeps this browser's conversations and the account's together: when the page opens or
 * is come back to, when the connection returns, and when `sync` is called because an
 * answer is in. One exchange at a time; what comes up during one is done right after it.
 * `sync` resolves when there is nothing left to do, or it failed. `atRisk` are the conversations
 * of which, after the last exchange, still only this page has all.
 */
export function useConversationSync(userId: string | null, forgotten: React.RefObject<boolean>, onChange: () => void) {
  const [problem, setProblem] = React.useState<SyncProblem | null>(null);
  const [atRisk, setAtRisk] = React.useState<string[]>([]);
  const at = React.useRef({ open: false, running: false, run: Promise.resolve(), again: false, started: 0, failures: 0, timer: 0 });

  const sync = React.useCallback((): Promise<void> => {
    const now = at.current;
    now.again = true;
    if (!userId || now.running) return now.run;
    const wanted = () => now.open && !forgotten.current;
    const run = async () => {
      let found: SyncProblem | null = null;
      try {
        while (now.again && wanted()) {
          now.again = false;
          now.started = Date.now();
          found = await bringTogether(userId, wanted, onChange);
        }
        now.failures = 0;
      } catch (cause) {
        console.warn("This browser’s conversations and the account’s could not be brought together:", cause);
        found = "failed";
      }
      now.running = false;
      if (!wanted()) return;
      setProblem(found);
      const left = onlyHere(userId);
      setAtRisk((was) => (was.join() === left.join() ? was : left));
      if (found === "failed" && now.failures < RETRY_MS.length) now.timer = window.setTimeout(sync, RETRY_MS[now.failures++]);
    };
    now.running = true;
    window.clearTimeout(now.timer);
    now.run = run();
    return now.run;
  }, [userId, forgotten, onChange]);

  React.useEffect(() => {
    const now = at.current;
    now.open = true;
    void sync();
    const back = () => { if (document.visibilityState === "visible" && Date.now() - now.started >= QUIET_MS) void sync(); };
    window.addEventListener("online", sync);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      now.open = false;
      window.clearTimeout(now.timer);
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [sync]);

  return { sync, problem, atRisk };
}
