/*
 * A question that someone typed on the public home page. It waits in this tab until they are in, and then stands in the
 * box to ask in, through a reload too, until they ask it, empty the box or sign out. From the moment they are in it is
 * kept with their account's id: whoever signs in here next does not find it. Nothing here throws.
 */
export const PENDING_QUESTION = "rag_pending_question";

interface Brought {
  account: string;
  question: string;
}

/** Kept with an account, or null: then it is the bare question of someone who has not signed in yet. */
function broughtIn(kept: string): Brought | null {
  try {
    const { account, question } = JSON.parse(kept) as Partial<Brought>;
    return typeof account === "string" && typeof question === "string" ? { account, question } : null;
  } catch {
    return null;
  }
}

function read(): string | null {
  try {
    return window.sessionStorage.getItem(PENDING_QUESTION);
  } catch {
    return null; // storage is blocked
  }
}

function write(kept: string): boolean {
  try {
    window.sessionStorage.setItem(PENDING_QUESTION, kept);
    return true;
  } catch {
    return false;
  }
}

/** For someone who is not signed in. False where this browser keeps nothing. */
export const keepForLater = (question: string): boolean => write(question);

/** This account has just come in with a question: from now on it is theirs. Whether there was one. */
export function bringIn(account: string): boolean {
  const kept = read();
  return !!kept && !broughtIn(kept) && write(JSON.stringify({ account, question: kept } satisfies Brought));
}

/** The question this account brought along and has not asked yet, as they left it. */
export function pendingQuestion(account: string): string | null {
  const kept = read();
  const brought = kept ? broughtIn(kept) : null;
  return brought?.account === account ? brought.question : null;
}

/** They changed it. Emptied, it is gone. */
export function changePending(account: string, question: string): void {
  if (question.trim()) write(JSON.stringify({ account, question } satisfies Brought));
  else forgetPending();
}

export function forgetPending(): void {
  try {
    window.sessionStorage.removeItem(PENDING_QUESTION);
  } catch { /* storage is blocked: there is none */ }
}
