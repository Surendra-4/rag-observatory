"use client";

import * as React from "react";
import { ApiError, adminApi, type AdminAccounts, type AdminOverview } from "@/lib/api";
import type { AccountsQuery } from "@/lib/api/admin";
import { asError } from "@/lib/utils/asError";

export type Days = 7 | 30 | 90;

export const EVERY_MS = 30_000;
/** The wait after a failure: longer with each one in a row, and then every five minutes. */
export const AFTER_FAILURE_MS = [30_000, 60_000, 120_000, 300_000] as const;
/** A request with no answer by then is given up, or one that hangs would end the renewing. */
export const LATE_MS = 60_000;
/**
 * Without a touch for this long the rounds stop, until the next touch: a tab that is left open with nobody at it is not to
 * keep the server and its database awake day and night.
 */
export const IDLE_MS = 10 * 60_000;
/** What counts as somebody being at the page. */
const TOUCHES = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"] as const;
/** The server's way of saying that this is not for whoever asks: the role changed, the sign-in ran out, or there are no accounts here. */
const REFUSED = [401, 403, 404];

type Kind = "overview" | "accounts";
type Outcome = "done" | "failed" | "called off";

export interface Live {
  /** The last numbers that came, the period they are of, and when they came, by this browser's clock. */
  overview: { days: Days; numbers: AdminOverview; at: number } | null;
  /** The last page of accounts that came, and the request it answers (`accountsKey`). */
  accounts: { key: string; page: AdminAccounts } | null;
  /** Why the latest try got nothing, for each of the two. Null once an answer has come. */
  problems: Record<Kind, Error | null>;
  /** The server said no. Nothing more is asked. */
  refused: boolean;
  /** With which status it said no: 404 where the server asks nobody to sign in, and so has no such page. */
  refusedWith: number | null;
  /** Nobody touched the page for `IDLE_MS`: nothing is asked until somebody does. */
  paused: boolean;
  /** A press on "Renew now" is still being answered. */
  renewing: boolean;
  renewNow: () => void;
}

export const accountsKey = (query: AccountsQuery): string => JSON.stringify(query);

/**
 * The two answers of the admin's page, asked again every half minute: the numbers, and the page of accounts that is open. Only
 * while the page is in sight: not at all while it is hidden, and at once when it is shown again. Only while somebody is at it:
 * after `IDLE_MS` without a touch it waits for the next one. A failure makes the next wait longer. A change of period or of the
 * accounts asked for is asked for at once, and leaves the rounds as they are.
 */
export function useLive(days: Days, query: AccountsQuery): Live {
  const [overview, setOverview] = React.useState<Live["overview"]>(null);
  const [accounts, setAccounts] = React.useState<Live["accounts"]>(null);
  const [problems, setProblems] = React.useState<Live["problems"]>({ overview: null, accounts: null });
  const [refusedWith, setRefusedWith] = React.useState<number | null>(null);
  const [paused, setPaused] = React.useState(false);
  const [renewing, setRenewing] = React.useState(false);
  const wanted = React.useRef({ days, query });
  wanted.current = { days, query };
  const control = React.useRef<{ all: () => Promise<void>; one: (kind: Kind) => Promise<void> } | null>(null);

  React.useEffect(() => {
    let over = false;
    let timer: number | undefined;
    let round = 0;
    let failures = 0;
    let touched = Date.now();
    let waitsForATouch = false;
    const running: Partial<Record<Kind, AbortController>> = {};

    const stop = () => {
      over = true;
      window.clearTimeout(timer);
      for (const controller of Object.values(running)) controller.abort();
    };

    async function ask(kind: Kind): Promise<Outcome> {
      running[kind]?.abort();
      const controller = new AbortController();
      running[kind] = controller;
      let late = false;
      const giveUp = window.setTimeout(() => { late = true; controller.abort(); }, LATE_MS);
      try {
        const { days, query } = wanted.current;
        if (kind === "overview") {
          const numbers = await adminApi.getOverview(days, controller.signal);
          if (controller.signal.aborted) return "called off";
          setOverview({ days, numbers, at: Date.now() });
        } else {
          const page = await adminApi.getAccounts(query, controller.signal);
          if (controller.signal.aborted) return "called off";
          setAccounts({ key: accountsKey(query), page });
        }
        setProblems((was) => (was[kind] ? { ...was, [kind]: null } : was));
        return "done";
      } catch (e) {
        if (over || (controller.signal.aborted && !late)) return "called off";
        if (e instanceof ApiError && REFUSED.includes(e.status)) {
          stop();
          setRefusedWith(e.status);
          return "called off";
        }
        const problem = late ? new Error("The server took too long to answer.") : asError(e);
        setProblems((was) => ({ ...was, [kind]: problem }));
        return "failed";
      } finally {
        window.clearTimeout(giveUp);
      }
    }

    const next = () => {
      window.clearTimeout(timer);
      if (over || document.visibilityState === "hidden") return;
      if (Date.now() - touched >= IDLE_MS) {
        waitsForATouch = true;
        setPaused(true);
        return;
      }
      timer = window.setTimeout(() => void all(), failures ? AFTER_FAILURE_MS[Math.min(failures, AFTER_FAILURE_MS.length) - 1] : EVERY_MS);
    };

    /** A round: both, and then the wait for the next. A round that began later takes the place of this one. */
    async function all(): Promise<void> {
      if (over) return;
      window.clearTimeout(timer);
      const mine = ++round;
      const outcomes = await Promise.all([ask("overview"), ask("accounts")]);
      if (mine !== round || over) return;
      if (outcomes.includes("failed")) failures += 1;
      else if (outcomes.includes("done")) failures = 0;
      next();
    }

    /** Somebody is at the page. After a pause the rounds begin again, with one at once. */
    const touch = () => {
      touched = Date.now();
      if (!waitsForATouch || over) return;
      waitsForATouch = false;
      setPaused(false);
      if (document.visibilityState !== "hidden") void all();
    };
    const seen = () => {
      if (document.visibilityState === "hidden") {
        window.clearTimeout(timer);
        return;
      }
      touched = Date.now(); // coming back to the tab is being at it
      waitsForATouch = false;
      setPaused(false);
      void all();
    };
    document.addEventListener("visibilitychange", seen);
    for (const name of TOUCHES) window.addEventListener(name, touch, { passive: true, capture: true });
    control.current = {
      // Somebody who asks by hand gets the short waits again.
      all: () => {
        failures = 0;
        touched = Date.now(); // asking by hand is being at the page
        waitsForATouch = false;
        setPaused(false);
        return all();
      },
      one: async (kind) => {
        if (over) return;
        if ((await ask(kind)) === "done" && failures) {
          failures = 0; // the server answers again
          next();
        }
      },
    };
    if (document.visibilityState !== "hidden") void all();
    return () => {
      stop();
      document.removeEventListener("visibilitychange", seen);
      for (const name of TOUCHES) window.removeEventListener(name, touch, { capture: true });
    };
  }, []);

  // What was asked for last. The first round asks for both, so only a change from it is asked for here.
  const asked = React.useRef({ days, key: accountsKey(query) });
  const key = accountsKey(query);
  React.useEffect(() => {
    if (asked.current.days === days) return;
    asked.current.days = days;
    void control.current?.one("overview");
  }, [days]);
  React.useEffect(() => {
    if (asked.current.key === key) return;
    asked.current.key = key;
    void control.current?.one("accounts");
  }, [key]);

  const renewNow = React.useCallback(() => {
    setRenewing(true);
    void control.current?.all().finally(() => setRenewing(false));
  }, []);

  return { overview, accounts, problems, refused: refusedWith !== null, refusedWith, paused, renewing, renewNow };
}
