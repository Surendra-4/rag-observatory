/*
 * In December 2026 everything this site keeps in a browser got a new name. What
 * a browser still has under the old ones is copied here, before anything on the
 * page reads it. In December 2027: delete this file, its tests, and what is
 * imported from it (app/layout.tsx, auth/token.ts, ask/conversations.ts).
 *
 * The old ones stay for a while. A tab that was open before still runs the code
 * from before, and takes the end of its token for a sign-out: the file it is
 * adding and the answer it is writing would be lost. And if the site goes back
 * to that code, everything is where it looks for it.
 *
 * They go eight days after they were copied. A sign-in lasts a week, so by then
 * the one that such a tab had has run out by itself, and it can do nothing any
 * more that this would end. They go at once when the person signs out here
 * (`forgetOldNames`), or the next page would sign them in again and their
 * conversations would stay behind.
 */

const DAY = 24 * 60 * 60 * 1000;
const STAY_MS = 8 * DAY;

/** When the old ones were copied, in milliseconds. Once is enough: what is taken away since then must not come back. */
const CARRIED = "rag_carried_over";
export const OLD_SIGN_IN = "vfr_access_token";
const OLD_CONVERSATIONS = "vf_conversations_";

/**
 * An old name and today's, or how both begin where an account or a page
 * follows. Null: nothing reads it any more, so it goes. The conversations are
 * last, as they alone can be too much to have twice.
 */
const NAMES: ReadonlyArray<readonly [old: string, today: string | null]> = [
  [OLD_SIGN_IN, "rag_access_token"],
  ["vfr_theme", "rag_theme"],
  ["vfr_api_base_url", "rag_api_base_url"],
  ["vfr_uploads_seen:", "rag_uploads_seen:"],
  ["vf_writing_", "rag_writing_"],
  ["vf_open_conversation_", "rag_open_conversation_"],
  ["vf_pending_question", "rag_pending_question"],
  ["vf_waiting_signup", "rag_waiting_signup"],
  ["vf_steps_", "rag_steps_"],
  ["vf_answer_steps", "rag_answer_steps"],
  ["vf_lab_guide_", "rag_lab_guide_"],
  ["vf_recent_", null],
  [OLD_CONVERSATIONS, "rag_conversations_"],
];

/** Goes into every page as text, ahead of all other code, so it can use nothing from outside itself. */
function carryOver(names: typeof NAMES, carried: string, stay: number) {
  for (const area of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = window[area];
      const stored = Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? "");
      const found = names.flatMap(([old, today]) =>
        stored.filter((name) => name.startsWith(old)).map((from) => [from, today && today + from.slice(old.length)] as const));
      if (!found.length) continue;
      // What is kept for a tab is this one's alone, and it runs today's code now: nobody else needs it under the old name.
      const shared = area === "localStorage";
      const since = shared ? Number(storage.getItem(carried)) : 0;
      if (since) {
        if (Date.now() - since < stay) continue;
        for (const [from] of found) storage.removeItem(from);
        storage.removeItem(carried);
        continue;
      }
      let refused = false;
      for (const [from, to] of found) {
        const value = storage.getItem(from) ?? "";
        const isNew = to !== null && storage.getItem(to) === null;
        if (isNew && shared) {
          try {
            storage.setItem(to, value);
            continue;
          } catch {
            // No room for both. Then it is moved.
          }
        }
        if (isNew || !shared || to === null) storage.removeItem(from);
        if (!isNew) continue;
        try {
          storage.setItem(to, value);
        } catch {
          storage.setItem(from, value); // refused even so: it stays, for the next page
          refused = true;
        }
      }
      if (shared && !refused) storage.setItem(carried, String(Date.now()));
    } catch {
      // Storage is blocked: there is nothing to carry over.
    }
  }

  // A tab on the code from before that is signed out comes to this version by way of the sign-in page. If the person is
  // signed in here, it goes back to where it was.
  try {
    const next = new URLSearchParams(location.search).get("next");
    const back = next && new URL(next, location.origin);
    if (location.pathname === "/login" && back && back.origin === location.origin && localStorage.getItem("rag_access_token")) location.replace(back);
  } catch {
    // Storage is blocked, or that is no address: the sign-in page stays.
  }
}

export const CARRY_OVER = `(${String(carryOver)})(${JSON.stringify(NAMES)},${JSON.stringify(CARRIED)},${STAY_MS});`;

/** Everything under the old names goes. A tab that still uses them is signed out by it. */
export function forgetOldNames(): void {
  try {
    const storage = window.localStorage;
    const stored = Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? "");
    for (const name of stored) if (name === CARRIED || NAMES.some(([old]) => name.startsWith(old))) storage.removeItem(name);
  } catch {
    // Storage is blocked: there is nothing to remove.
  }
}

/** Conversations that were deleted go from the old copy too. The list itself stays: a tab from before takes its end for a sign-out. */
export function deletedFromOldCopy(account: string, deleted: readonly string[]): void {
  try {
    const list = deleted.length ? window.localStorage.getItem(OLD_CONVERSATIONS + account) : null;
    if (!list) return;
    const old = JSON.parse(list) as { conversations: { id: string }[]; deleted: string[] };
    const left = old.conversations.filter(({ id }) => !deleted.includes(id));
    if (left.length === old.conversations.length) return;
    const all = [...new Set([...deleted, ...old.deleted])].slice(0, 100); // as many as that code keeps
    window.localStorage.setItem(OLD_CONVERSATIONS + account, JSON.stringify({ ...old, conversations: left, deleted: all }));
  } catch {
    // Storage is blocked, or that is no list.
  }
}
