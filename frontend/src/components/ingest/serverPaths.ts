import type { IngestionResponse } from "@/lib/api";
import { apiFetch } from "@/lib/api/client";

/** Files that lie on the server already, added by where they are. Only the admin may, and the answer comes once all of them are read. */
export const addFromServer = (paths: string[], { reset, share }: { reset: boolean; share: boolean }): Promise<IngestionResponse> =>
  apiFetch("/api/v1/ingest/paths", { method: "POST", body: { paths, reset, share } });
