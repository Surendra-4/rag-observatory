import type { MetricsSnapshot } from "@/lib/api/types";

/**
 * The addresses of the server's routes. The request table shows them as they are; one that is not among them and
 * is not found was never here.
 */
const ROUTES = new Set([
  "/ask", "/search", "/documents", "/documents/{doc_id}", "/documents/{doc_id}/passages", "/index", "/ingest/files",
  "/ingest/text", "/ingest/paths", "/ingest/jobs", "/ingest/jobs/{job_id}", "/ingest/uploads",
  "/ingest/uploads/{upload_id}", "/ingest/uploads/{upload_id}/parts/{n}", "/ingest/uploads/{upload_id}/finish",
  "/conversations", "/conversations/sync", "/conversations/{conversation_id}", "/auth/providers", "/auth/signup",
  "/auth/signup/confirm", "/auth/login", "/auth/logout", "/auth/sessions/end-all", "/auth/password",
  "/auth/reset/request", "/auth/reset/confirm", "/auth/delete", "/auth/me", "/auth/me/stats", "/auth/me/stats/reset",
  "/auth/{provider}", "/auth/{provider}/callback", "/account/usage", "/dashboard/usage", "/usage",
  "/dashboard/errors", "/admin/overview", "/admin/accounts", "/newsletter/ask", "/newsletter/confirm",
  "/newsletter/stop", "/newsletter/events", "/newsletter/mine", "/admin/newsletter", "/admin/newsletter/{slug}/test",
  "/admin/newsletter/{slug}/start", "/admin/newsletter/{slug}/next", "/admin/newsletter/{slug}/again",
  "/page-errors", "/study/setup", "/study/chunk-preview", "/lab/vectors", "/lab/embed", "/models/providers",
  "/models/active", "/models/select", "/models/offline/installed", "/models/offline/catalog",
  "/models/offline/install", "/models/offline/{name:path}", "/models/online/{provider}",
  "/models/online/{provider}/key", "/models/online/{provider}/validate", "/config/runtime", "/config/runtime/live",
  "/cache/stats", "/cache/clear", "/indexes", "/indexes/recipes", "/indexes/recipes/validate", "/indexes/benchmark",
  "/indexes/activate-default", "/indexes/{name}", "/indexes/{name}/switch", "/indexes/{name}/compatibility",
  "/indexes/{name}/export", "/jobs", "/jobs/{job_id}", "/jobs/{job_id}/stream", "/jobs/{job_id}/cancel",
  "/pipelines", "/pipelines/{pipeline_id}", "/pipelines/check", "/pipelines/cut", "/pipelines/{pipeline_id}/make",
  "/pipelines/{pipeline_id}/export", "/pipelines/read", "/documents/copies", "/budget", "/evaluate/test-sets",
  "/evaluate/test-sets/{test_set_id}", "/evaluate/test-sets/{test_set_id}/import",
  "/evaluate/test-sets/{test_set_id}/suggest", "/evaluate/find", "/evaluate/runs", "/evaluate/runs/check",
  "/evaluate/runs/{run_id}", "/evaluate/runs/{run_id}/go", "/evaluate/runs/{run_id}/export", "/evaluate/compare",
]);

/** What pages and hosts ask only to see how the server is doing, this page included. Answered, they say nothing about its use. */
const CHECKS = /^\/(health|status|metrics\/\w+|traces\/recent)$/;

export const isKnown = (address: string): boolean => ROUTES.has(address);
export const isCheck = (address: string): boolean => CHECKS.test(address);

interface RequestRow {
  /** Where no name is known the address stands alone. */
  name?: string;
  address: string;
  status: number;
  count: number;
}

export interface Requests {
  rows: RequestRow[];
  total: number;
  /** Turned away, with a status from 400 to 499: signed out, not found, too many. */
  refused: number;
  /** The server's own fault: 500 and up. */
  failed: number;
}

/** Failed before refused before answered, and in each the most frequent first. */
const rank = ({ status }: RequestRow) => (status >= 500 ? 0 : status >= 400 ? 1 : 2);

/** What the server was asked for, without checks that went well. Null if it did not send its count. */
export function requestsIn(data: MetricsSnapshot): Requests | null {
  const counted = data.labeled_counters?.requests_total;
  if (!counted) return null;
  const rows: RequestRow[] = [];
  /** Addresses that were never here, tried by programs that look for a way in: one line for all of them. */
  const nowhere: RequestRow = { name: "Addresses that don’t exist", address: "", status: 404, count: 0 };
  for (const { endpoint, status_code, value } of counted) {
    const address = String(endpoint).replace(/^\/api\/v1(?=\/)/, "");
    const status = Number(status_code);
    if (isCheck(address) && status < 400) continue;
    if (!isKnown(address) && !isCheck(address) && status === 404) {
      nowhere.address ||= address;
      nowhere.count += value;
    } else rows.push({ name: isCheck(address) ? "Server checks" : undefined, address, status, count: value });
  }
  if (nowhere.count) rows.push(nowhere);
  const sum = (which: (row: RequestRow) => boolean) => rows.filter(which).reduce((all, { count }) => all + count, 0);
  return {
    rows: rows.sort((a, b) => rank(a) - rank(b) || b.count - a.count),
    total: sum(() => true), refused: sum(({ status }) => status >= 400 && status < 500), failed: sum(({ status }) => status >= 500),
  };
}
