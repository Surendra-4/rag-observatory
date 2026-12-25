"use client";

import { studyApi } from "@/lib/api";
import type { StudySetup } from "@/lib/api/study";
import { useAuth } from "@/lib/auth/AuthContext";
import { SharedFetch, useSharedFetch } from "./sharedFetch";

const shared = new SharedFetch<StudySetup>((signal) => studyApi.getSetup(signal));

export interface UseSetup {
  setup: StudySetup | null;
  loading: boolean;
  error: Error | null;
  /** Ask again: after a failure, or once the admin has changed a setting. */
  reload: () => void;
}

/** How this server is set up: asked for once, however many components use it. Nobody signed in: nothing is asked. */
export function useSetup(): UseSetup {
  const account = useAuth().user?.id ?? null;
  const { status, value, error } = useSharedFetch(shared, account);
  return { setup: value, loading: account !== null && status === "loading", error, reload: shared.reload };
}
