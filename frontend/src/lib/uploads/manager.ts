import { ApiError, ingestApi, type IngestionResponse } from "@/lib/api";
import type { IngestJob, SentFiles } from "@/lib/api/ingest";
import { getToken, tokenAccount } from "@/lib/auth/token";
import { pause } from "@/lib/utils/pause";
import { combineResults, explainFailure, refusedFile, type PlannedRequest } from "@/lib/utils/uploads";

/** How often a job on the server is asked how it is getting on. */
export const POLL_MS = 1000;
/** How long a batch that went in, with nothing to be said of any of its files, stays in sight: long enough to press the way on to Ask. */
export const CLEAR_MS = 30_000;
/** How long signing out waits for the upload under way to be cancelled before it goes ahead anyway. */
const FORGET_WAIT_MS = 3000;
/** How long to wait before a request that failed goes out again: after the first failure, the second and so on, and the last one from then on. */
export const AGAIN_MS = [2_000, 5_000, 15_000, 60_000];
/** Per account: the jobs whose outcome this browser has shown, so that a reload does not show them again. */
export const seenKey = (account: string) => `rag_uploads_seen:${account}`;

/** Said of files their owner was signed out of this tab before they went. */
export const SIGNED_OUT = "You were signed out before these files were sent. Try again to send them.";
/** Said of a request that went out with a sign-in that was replaced on the way, by a new password say. */
const SIGN_IN_CHANGED = "Your sign-in changed while it was on its way. Try again.";

type BatchStatus = "waiting" | "sending" | "reading" | "done" | "failed";

/** Files chosen together on their way into the library, as the dock shows them. */
export interface Batch {
  id: string;
  /** Every file in it, by name, in the order they are sent. */
  names: string[];
  status: BatchStatus;
  /** The files of the request under way. */
  current: string[];
  /** A big file going up in parts: parts sent, of how many (0 until the server says). */
  parts: { sent: number; total: number } | null;
  /** Set once a job on the server has taken the work over: from then on nothing is lost if this tab goes. */
  job: string | null;
  /** What that job says it is doing. */
  jobMessage: string | null;
  /** Everything added so far, read as one answer. */
  result: IngestionResponse | null;
  /** Why it stopped. */
  error: Error | null;
  /** Files not added because their request failed or never went: what "Try again" sends. */
  left: string[];
  /** Its files are in this tab, so it can be tried again (not so for one found after a reload). */
  retryable: boolean;
  /** It is to empty the library first, and its first request has not gone through yet. */
  empties: boolean;
}

interface BatchOptions {
  /** Empty the library first. Only the first request that goes through does it. */
  reset: boolean;
  share: boolean;
  /** Every request went through. */
  onAdded?: () => void;
  /** Some went through and then one failed. */
  onPartlyAdded?: () => void;
}

/** What a batch still has to send, kept out of what the dock sees. */
interface Work extends BatchOptions {
  requests: PlannedRequest[];
  added: IngestionResponse[];
}

/** Thrown into a loop that should end because the manager was stopped. */
class Stopped extends Error {}

const filesOf = (request: PlannedRequest) => (request.kind === "parts" ? [request.file] : request.files);
const namesOf = (requests: PlannedRequest[]) => requests.flatMap(filesOf).map((f) => f.name);
const isFinished = (status: BatchStatus) => status === "done" || status === "failed";

/** Work that only this tab holds: leaving the page now would lose it. */
export const holdsWork = (batch: Batch) =>
  batch.status === "waiting" || batch.status === "sending" || (batch.status === "reading" && !batch.job);

/**
 * Whether a waiting batch has to let others go first. Emptying the library is
 * a barrier in the queue: a batch that empties it goes only once every batch
 * before it has been added (or dismissed), and no batch after it goes until
 * its emptying request has gone through (or it has been dismissed). So
 * emptying never deletes what the dock says was added after it was asked for.
 */
export function heldBack(batches: Batch[], batch: Batch): boolean {
  const before = batches.slice(0, batches.indexOf(batch));
  return before.some((b) => b.empties) || (batch.empties && before.some((b) => b.status !== "done"));
}

/** A request refused for its sign-in, said so that the person knows what to do. */
const plainly = (e: unknown) =>
  e instanceof ApiError && e.status === 401 ? new ApiError({ status: 401, code: e.code, message: SIGN_IN_CHANGED, requestId: e.requestId }) : e;

/** Whether the same request can go better in a while: the server was out of reach, in trouble or busy. It did not refuse. */
const passing = (e: unknown) => e instanceof ApiError && (e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500);

/** Asks until there is an answer, for what nobody would miss: a person cannot try again what they do not know is lacking. Rejects when refused, and on `signal`. */
export async function untilAnswered<T>(ask: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let failed = 0; ; failed++) {
    try {
      return await ask();
    } catch (e) {
      if (signal.aborted || !passing(e)) throw e;
      await pause(AGAIN_MS[Math.min(failed, AGAIN_MS.length - 1)], signal);
    }
  }
}

let counter = 0;

/**
 * One account's queue of files being added in this tab. Batches go one request
 * at a time, in the order they were handed over, whether or not anything is
 * looking at them, so the form that chose them can close at once. A server that
 * runs jobs is asked to add the files after answering; its job is then followed
 * until it ends, and its outcome read exactly like an answer.
 *
 * Every request goes out as this account or not at all: it is given the token
 * just before it leaves, and only while the signed-in token is still this
 * account's. Once it is not, everything stops, and nothing is retried unasked.
 */
export class UploadsManager {
  private batches: Batch[] = [];
  private work = new Map<string, Work>();
  private listeners = new Set<() => void>();
  private arrivals = new Set<() => void>();
  private draining = false;
  private settled: Promise<void> = Promise.resolve();
  private live = true;
  private restored = false;
  private controller = new AbortController();
  /** The last sign-in token seen for this account: what a clean-up cancel can still go out with. */
  private lastToken: string | null = null;

  constructor(readonly account: string) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = () => this.batches;

  /** The browser did not store which outcomes were shown, so after a reload they come up again. */
  get forgetful() {
    return unstored.has(this.account);
  }

  /** `fn` runs whenever files have been added, so the library can be read again. */
  whenAdded(fn: () => void) {
    this.arrivals.add(fn);
    return () => { this.arrivals.delete(fn); };
  }

  start() {
    if (this.live) return;
    this.live = true;
    this.controller = new AbortController();
  }

  /**
   * Stop at once: requests under way are cut off and nothing more goes until
   * `start`. What this tab had still to send is kept as not sent, to try again
   * once its owner is back; work a job on the server took over is left to it,
   * and `restore` shows it again. Resolves once the request that was under way
   * has ended, the cancelling of a part-sent file included.
   */
  stop(): Promise<void> {
    if (this.live) {
      this.live = false;
      this.restored = false;
      this.controller.abort();
      for (const b of this.batches) {
        if (isFinished(b.status)) continue;
        if (b.job) this.drop(b.id);
        else this.set(b.id, this.notSent(new Error(SIGNED_OUT), this.work.get(b.id)?.requests ?? []));
      }
    }
    return this.settled;
  }

  /** Queue files chosen together. Nothing is sent if `requests` is empty. */
  add(requests: PlannedRequest[], options: BatchOptions) {
    if (!requests.length) return;
    const id = `batch-${++counter}`;
    this.work.set(id, { ...options, requests: [...requests], added: [] });
    this.batches = [...this.batches, { ...blank(id, namesOf(requests), true), empties: options.reset }];
    this.emit();
    this.pump();
  }

  /** Send again what a failed batch did not get in. What was added stays added. */
  retry(id: string) {
    const batch = this.find(id);
    if (!this.live || batch?.status !== "failed" || !this.work.has(id)) return;
    this.set(id, { status: "waiting", error: null, left: [] });
    this.pump();
  }

  /** Take a finished batch out of sight. */
  dismiss(id: string) {
    const batch = this.find(id);
    if (!batch || !isFinished(batch.status)) return;
    this.drop(id);
    this.pump(); // it may have been holding others back
  }

  /**
   * Show the jobs this person started that are still running, or that ended
   * without this browser having shown them how: after a reload, or on coming back.
   * Asks again for as long as the server does not answer.
   */
  async restore() {
    if (this.restored) return;
    this.restored = true;
    const { signal } = this.controller;
    let jobs: IngestJob[];
    try {
      jobs = (await untilAnswered(() => ingestApi.listIngestJobs({ as: this.as, signal }), signal)).jobs;
    } catch {
      return; // stopped, or refused: then there is nothing that this person may see
    }
    if (signal.aborted) return;
    const listed = new Set(jobs.map((j) => j.job_id));
    // The server lists jobs for an hour; whatever it no longer lists need not be remembered either.
    const seen = readSeen(this.account).filter((jobId) => listed.has(jobId));
    writeSeen(this.account, seen);
    for (const job of [...jobs].reverse()) { // oldest first, like batches handed over in this tab
      const ended = job.status !== "pending" && job.status !== "running";
      if ((ended && seen.includes(job.job_id)) || this.batches.some((b) => b.job === job.job_id)) continue;
      const id = `batch-${++counter}`;
      this.batches = [...this.batches, { ...blank(id, job.files, false), job: job.job_id }];
      this.emit();
      void this.watch(id, job);
    }
  }

  // ---- Who requests go out as ----------------------------------------- //

  /**
   * The token a request goes out with: the signed-in one, while it is still
   * this account's. If another account, or nobody, is signed in now, everything
   * stops and this request is not sent.
   */
  private as = (): string => {
    const token = getToken();
    if (!token || tokenAccount(token) !== this.account) {
      void this.stop();
      throw new Stopped();
    }
    this.lastToken = token;
    return token;
  };

  /**
   * Cancelling a part-sent file only removes this account's own parts, so it
   * may go out with this account's last token even after another account has
   * signed in here. With nobody signed in, nothing could authorise it.
   */
  private cancelAs = (): string | null => {
    const token = getToken();
    if (!token) return null;
    return tokenAccount(token) === this.account ? token : this.lastToken;
  };

  // ---- Sending ------------------------------------------------------- //

  private pump() {
    if (this.draining || !this.live) return;
    this.draining = true;
    this.settled = (async () => {
      try {
        for (let next = this.next(); next && this.live; next = this.next()) await this.run(next.id);
      } finally {
        this.draining = false;
      }
    })();
  }

  private next() {
    return this.batches.find((b) => b.status === "waiting" && this.work.has(b.id) && !heldBack(this.batches, b));
  }

  /**
   * One request at a time, in the planned order. If one fails the rest are not
   * sent, and only what was not added is left for "Try again", so nothing is
   * added twice.
   */
  private async run(id: string) {
    const work = this.work.get(id)!;
    let addedNow = 0;
    while (work.requests.length) {
      const request = work.requests[0];
      let answer: IngestionResponse;
      try {
        answer = await this.send(id, request, work);
      } catch (e) {
        if (!this.live) return; // stop() has said what became of it
        // Too large: it would be refused again, and no other file is.
        if (request.kind === "parts" && e instanceof ApiError && e.status === 413) {
          work.requests.shift();
          work.added.push(refusedFile(request.file.name, e));
          this.set(id, { result: combineResults(work.added) });
          continue;
        }
        this.set(id, this.notSent(explainFailure(plainly(e), namesOf([request])), work.requests));
        if (addedNow) work.onPartlyAdded?.();
        return;
      }
      work.requests.shift();
      // An emptied library counts as replaced too, but that was asked for.
      work.added.push(work.reset ? { ...answer, chunks_replaced: 0 } : answer);
      addedNow++;
      if (work.reset) {
        // Emptied once: trying again after a later failure must not do it a second time. And what
        // the dock said was added before went with everything else, so it no longer says so.
        work.reset = false;
        this.dropFinishedBefore(id);
      }
      this.set(id, { result: combineResults(work.added), empties: false });
      this.arrived();
      if (!this.live && work.requests.length) {
        this.set(id, { left: namesOf(work.requests) });
        return;
      }
    }
    this.work.delete(id);
    this.finish(id);
    work.onAdded?.();
  }

  private async send(id: string, request: PlannedRequest, { reset, share }: Work): Promise<IngestionResponse> {
    const options = { background: true, signal: this.controller.signal, as: this.as };
    let answer: SentFiles;
    if (request.kind === "parts") {
      this.set(id, { status: "sending", current: [request.file.name], parts: { sent: 0, total: 0 } });
      answer = await ingestApi.uploadInParts(request.file, {
        ...options, reset, share, cancelAs: this.cancelAs,
        // Every part is in: the server is putting the file together and reading it.
        onProgress: (sent, total) => this.set(id, { status: total > 0 && sent >= total ? "reading" : "sending", parts: { sent, total } }),
      });
    } else {
      this.set(id, { status: "sending", current: request.files.map((f) => f.name), parts: null });
      answer = await ingestApi.ingestFiles(request.files, reset, share, options);
    }
    return ingestApi.isJob(answer) ? this.follow(id, answer.job) : answer;
  }

  /** Wait for a job on the server, showing what it says, and answer as the request would have. */
  private async follow(id: string, job: IngestJob): Promise<IngestionResponse> {
    for (;;) {
      // A job queued behind someone else's has nothing to say yet.
      this.set(id, { status: "reading", job: job.job_id, jobMessage: job.message || (job.status === "pending" ? "Waiting to start" : null) });
      if (job.status === "succeeded" && job.result) {
        markSeen(this.account, job.job_id);
        return job.result;
      }
      if (job.status === "failed" || job.status === "cancelled") {
        markSeen(this.account, job.job_id);
        // The job's id is in the server's log beside the cause, so it is the reference to quote.
        throw new ApiError({ status: 500, code: "job_failed", message: job.error ?? "The files could not be added.", requestId: job.job_id });
      }
      await pause(POLL_MS, this.controller.signal);
      try {
        job = (await ingestApi.getIngestJob(job.job_id, { as: this.as, signal: this.controller.signal })).job;
      } catch (e) {
        if (!this.live) throw new Stopped();
        // Jobs live in the server's memory, so one it does not know was lost when it restarted.
        if (e instanceof ApiError && e.status === 404) {
          throw new ApiError({ status: 404, code: "not_found", message: "The server restarted before these files were added." });
        }
        // Otherwise it is only for now: the job carries on there, so ask again.
        const answered = e instanceof ApiError && e.status > 0;
        job = { ...job, message: answered ? "The server has a problem. Still trying." : "The server can’t be reached. Still trying." };
      }
    }
  }

  /** Follow a job found after a reload to its end. */
  private async watch(id: string, job: IngestJob) {
    try {
      const result = await this.follow(id, job);
      this.set(id, { result });
      this.finish(id);
      this.arrived();
    } catch (e) {
      if (!this.live) return;
      this.set(id, { status: "failed", error: explainFailure(e, job.files), jobMessage: null });
    }
  }

  private finish(id: string) {
    this.set(id, { status: "done", current: [], parts: null, jobMessage: null, left: [] });
    const result = this.find(id)?.result;
    if (!result?.failures.length && !result?.incomplete?.length && !result?.already_here?.length && !result?.not_cleaned) window.setTimeout(() => this.dismiss(id), CLEAR_MS);
  }

  /** Not sent, and why: what is left of it waits for "Try again". */
  private notSent(error: Error, left: PlannedRequest[]): Partial<Batch> {
    return { status: "failed", error, left: namesOf(left), current: [], parts: null, job: null, jobMessage: null };
  }

  private arrived() {
    for (const fn of this.arrivals) fn();
  }

  // ---- State ---------------------------------------------------------- //

  private find(id: string) {
    return this.batches.find((b) => b.id === id);
  }

  private set(id: string, patch: Partial<Batch>) {
    this.batches = this.batches.map((b) => (b.id === id ? { ...b, ...patch } : b));
    this.emit();
  }

  private drop(id: string) {
    this.work.delete(id);
    this.batches = this.batches.filter((b) => b.id !== id);
    this.emit();
  }

  private dropFinishedBefore(id: string) {
    const at = this.batches.findIndex((b) => b.id === id);
    for (const b of this.batches.slice(0, at)) if (isFinished(b.status)) this.drop(b.id);
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }
}

function blank(id: string, names: string[], retryable: boolean): Batch {
  return {
    id, names, status: "waiting", current: [], parts: null, job: null, jobMessage: null, result: null, error: null, left: [], retryable, empties: false,
  };
}

// ---- One queue per account, for as long as the tab is open -------------- //

const managers = new Map<string, UploadsManager>();

/**
 * The queue of `account` in this tab. It outlives the pages, so that files
 * that did not go in when their owner was signed out can still be shown, and
 * tried again, once they are back.
 */
export function uploadsFor(account: string): UploadsManager {
  let manager = managers.get(account);
  if (!manager) managers.set(account, (manager = new UploadsManager(account)));
  return manager;
}

/**
 * Stop `account`'s queue and forget it, for signing out on purpose: the upload
 * under way is cancelled while the session still allows it, waiting for that a
 * few seconds at most.
 */
export async function forgetUploads(account: string) {
  const manager = managers.get(account);
  managers.delete(account);
  if (manager) await Promise.race([manager.stop(), new Promise((resolve) => window.setTimeout(resolve, FORGET_WAIT_MS))]);
}

/** Forget everything kept here of an account that no longer exists: its queue, and which outcomes it was shown. */
export function forgetAccount(account: string) {
  void forgetUploads(account);
  try {
    window.localStorage.removeItem(seenKey(account));
  } catch {
    // Private browsing can refuse storage; then there was nothing kept.
  }
  unstored.delete(account);
}

// ---- What this browser has shown --------------------------------------- //

/** By account: what the browser refused to store. It is known until a reload, then. */
const unstored = new Map<string, string[]>();

function readSeen(account: string): string[] {
  const known = unstored.get(account);
  if (known) return known;
  try {
    const seen: unknown = JSON.parse(window.localStorage.getItem(seenKey(account)) ?? "[]");
    return Array.isArray(seen) ? seen.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

function writeSeen(account: string, seen: string[]) {
  try {
    window.localStorage.setItem(seenKey(account), JSON.stringify(seen));
    unstored.delete(account);
  } catch {
    unstored.set(account, seen); // private browsing can refuse storage, and it can be full
  }
}

function markSeen(account: string, jobId: string) {
  const seen = readSeen(account);
  if (!seen.includes(jobId)) writeSeen(account, [...seen, jobId]);
}
