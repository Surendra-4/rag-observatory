"use client";

import * as React from "react";
import { ApiError, jobsApi } from "@/lib/api";
import type { Job } from "@/lib/api/jobs";
import { asError } from "@/lib/utils/asError";

/** What the server's index tools do in the background. */
type JobType = "index_build" | "index_benchmark";

/** As much of a job as this room shows. Of one that was just started nothing has come back yet. */
export type ServerJob = Pick<Job, "id" | "label" | "status" | "progress" | "message"> & Partial<Pick<Job, "result" | "error">>;

/** Between two looks at how far it is. */
const EVERY_MS = 700;
/** Before asking once more whether there is one, when the server did not say. */
const AGAIN_MS = 5000;

/** No answer at all, too many requests, or a server that is starting or busy: the next look may well get an answer. Any other refusal comes again however often it is asked for. */
const PASSING: readonly number[] = [0, 408, 429, 502, 503, 504];
const mayPass = (error: unknown): boolean => error instanceof ApiError && PASSING.includes(error.status);

export const isOver = ({ status }: ServerJob): boolean => status !== "pending" && status !== "running";

/**
 * The newest of the server's jobs of one type, followed until it is over. The server goes on with its work whatever this
 * page does, so it is asked again and again instead of listened to: neither leaving the page nor a broken connection
 * loses anything. A page opened later finds the job again while it runs, and once it is over if `keep` says so. When the
 * server refuses to say, it is not asked again until somebody wants it.
 */
export function useServerJob(type: JobType, keep: (job: ServerJob) => boolean = () => false): {
  job: ServerJob | null;
  /** The last look got no answer. The next one is on its way. Without a job: the server has not said whether there is one. */
  lost: boolean;
  /** Why the server does not say how the job is, or whether there is one. Nothing is asked any more, until `again`. */
  refused: Error | null;
  again: () => void;
  /** Follows one that was just started. */
  follow: (id: string, label: string) => void;
} {
  const [job, setJob] = React.useState<ServerJob | null>(null);
  const [missed, setMissed] = React.useState(0);
  const [refused, setRefused] = React.useState<Error | null>(null);
  const failed = React.useCallback((error: unknown) => {
    if (mayPass(error)) return setMissed((times) => times + 1);
    setMissed(0);
    setRefused(asError(error));
  }, []);
  /** Whether it is clear which job to follow: the server has said, or one was started here, which is newer still. */
  const [clear, setClear] = React.useState(false);

  const wanted = React.useRef(keep);
  React.useEffect(() => {
    if (clear || refused) return;
    const gone = new AbortController();
    const timer = window.setTimeout(() => {
      jobsApi.listJobs({ type, limit: 1 }, gone.signal).then(
        ({ jobs: [newest] }) => {
          if (gone.signal.aborted) return;
          setClear(true);
          setMissed(0);
          if (newest && (!isOver(newest) || wanted.current(newest))) setJob(newest);
        },
        (error) => { if (!gone.signal.aborted) failed(error); },
      );
    }, missed ? AGAIN_MS : 0);
    return () => { window.clearTimeout(timer); gone.abort(); };
  }, [type, clear, missed, refused, failed]);

  React.useEffect(() => {
    if (!job || isOver(job) || refused) return;
    const gone = new AbortController();
    const timer = window.setTimeout(() => {
      jobsApi.getJob(job.id, gone.signal).then(
        ({ job: now }) => {
          if (gone.signal.aborted) return;
          setMissed(0);
          setJob(now);
        },
        (error) => {
          if (gone.signal.aborted) return;
          // The server has its jobs in memory only.
          if (error instanceof ApiError && error.status === 404) setJob({ ...job, status: "failed", error: "The server was started again before this was done. Start it once more." });
          else failed(error);
        },
      );
    }, EVERY_MS);
    return () => { window.clearTimeout(timer); gone.abort(); };
  }, [job, missed, refused, failed]);

  const follow = React.useCallback((id: string, label: string) => {
    setClear(true);
    setMissed(0);
    setRefused(null);
    setJob({ id, label, status: "pending", progress: 0, message: "" });
  }, []);
  const again = React.useCallback(() => setRefused(null), []);
  return { job, lost: missed > 0, refused, again, follow };
}
