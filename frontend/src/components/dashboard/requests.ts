import type { MetricsSnapshot } from "@/lib/api/types";

/**
 * What is asked for at each address of the server, under the address as its routes have it. One address can take
 * several kinds of request, and the server counts them together, so a name says what it is about and not what was done.
 */
const NAMES: Record<string, string> = {
  "/ask": "Questions",
  "/search": "Searches",
  "/documents": "The list of files",
  "/documents/{doc_id}": "One file",
  "/documents/{doc_id}/passages": "The passages of a file",
  "/index": "All files of a person",
  "/ingest/files": "Files to add",
  "/ingest/text": "Pasted text to add",
  "/ingest/paths": "Files to add from the server’s disk",
  "/ingest/jobs": "Files being added",
  "/ingest/jobs/{job_id}": "One batch of files being added",
  "/ingest/uploads": "Large files to add",
  "/ingest/uploads/{upload_id}": "One large file",
  "/ingest/uploads/{upload_id}/parts/{n}": "Parts of large files",
  "/ingest/uploads/{upload_id}/finish": "The end of a large file",
  "/conversations": "All conversations of a person",
  "/conversations/sync": "Conversations on every device",
  "/conversations/{conversation_id}": "One conversation",
  "/auth/providers": "The ways to sign in",
  "/auth/signup": "Sign-ups",
  "/auth/signup/confirm": "Sign-up codes",
  "/auth/login": "Sign-ins",
  "/auth/logout": "Sign-outs",
  "/auth/sessions/end-all": "Sign-outs on every device",
  "/auth/password": "Changed passwords",
  "/auth/reset/request": "Password reset links",
  "/auth/reset/confirm": "Reset passwords",
  "/auth/delete": "Accounts to delete",
  "/auth/me": "Who is signed in",
  "/auth/me/stats": "The activity of a person",
  "/auth/me/stats/reset": "Activity to clear",
  "/auth/{provider}": "Sign-ins with Google or GitHub",
  "/auth/{provider}/callback": "Returns from Google or GitHub",
  "/account/usage": "Whether an account is counted",
  "/dashboard/usage": "How the site is used",
  "/usage": "What pages count",
  "/dashboard/errors": "What failed on the site",
  "/admin/overview": "The numbers of the admin page",
  "/admin/accounts": "The accounts on the admin page",
  "/newsletter/ask": "Requests for new findings by mail",
  "/newsletter/confirm": "Confirmed requests for mails",
  "/newsletter/stop": "Stopped mails about findings",
  "/newsletter/events": "Notices from the mail service",
  "/newsletter/mine": "The mail switch of an account",
  "/admin/newsletter": "Mails about findings on the admin page",
  "/admin/newsletter/{slug}/test": "Test mails of a finding",
  "/admin/newsletter/{slug}/start": "Findings to be mailed",
  "/admin/newsletter/{slug}/next": "Batches of a finding being mailed",
  "/admin/newsletter/{slug}/again": "Mails of a finding to try again",
  "/page-errors": "Pages that stopped working",
  "/study/setup": "How this server is set up",
  "/study/chunk-preview": "Other cuts of a text",
  "/lab/vectors": "Vectors for the Indexes room",
  "/lab/embed": "Vectors of questions",
  "/models/providers": "Chat model providers",
  "/models/active": "The chat model in use",
  "/models/select": "Choices of a chat model",
  "/models/offline/installed": "Installed models",
  "/models/offline/catalog": "Models to install",
  "/models/offline/install": "Models being installed",
  "/models/offline/{name:path}": "Models to delete",
  "/models/online/{provider}": "The models of a provider",
  "/models/online/{provider}/key": "The key of a provider",
  "/models/online/{provider}/validate": "Tests of a provider’s key",
  "/config/runtime": "The settings of a search",
  "/config/runtime/live": "Changes to the settings of a search",
  "/cache/stats": "The cache in numbers",
  "/cache/clear": "Cache to clear",
  "/indexes": "The server’s own indexes",
  "/indexes/recipes": "Recipes for an index",
  "/indexes/recipes/validate": "Settings of a recipe to check",
  "/indexes/benchmark": "Benchmarks",
  "/indexes/activate-default": "Returns to the default index",
  "/indexes/{name}": "One index",
  "/indexes/{name}/switch": "Changes of the index in use",
  "/indexes/{name}/compatibility": "Whether an index still fits",
  "/indexes/{name}/export": "Indexes to export",
  "/jobs": "Work under way",
  "/jobs/{job_id}": "One piece of work",
  "/jobs/{job_id}/stream": "Work as it goes on",
  "/jobs/{job_id}/cancel": "Work to stop",
  // Only on a server with pipelines.
  "/pipelines": "The pipelines of a person",
  "/pipelines/{pipeline_id}": "One pipeline",
  "/pipelines/check": "Pipelines to check",
  "/pipelines/cut": "Other cuts for a pipeline",
  "/pipelines/{pipeline_id}/make": "Passages being made for a pipeline",
  "/pipelines/{pipeline_id}/export": "Pipelines to take elsewhere",
  "/pipelines/read": "Files with a pipeline to open",
  "/documents/copies": "Passages that say the same",
  "/budget": "What is left of the chat model today",
  "/evaluate/test-sets": "The test sets of a person",
  "/evaluate/test-sets/{test_set_id}": "One test set",
  "/evaluate/test-sets/{test_set_id}/import": "Test questions to import",
  "/evaluate/test-sets/{test_set_id}/suggest": "Test questions to suggest",
  "/evaluate/find": "Places of quoted words",
  "/evaluate/runs": "The measurements of a person",
  "/evaluate/runs/check": "What a measurement would take",
  "/evaluate/runs/{run_id}": "One measurement",
  "/evaluate/runs/{run_id}/go": "Measurements as they go on",
  "/evaluate/runs/{run_id}/export": "Measurements to take elsewhere",
  "/evaluate/compare": "Measurements compared",
};

/** What pages and hosts ask only to see how the server is doing, this page included. Answered, they say nothing about its use. */
const CHECKS = /^\/(health|status|metrics\/\w+|traces\/recent)$/;

export const nameOf = (address: string): string | undefined => (Object.hasOwn(NAMES, address) ? NAMES[address] : undefined);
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
  const nowhere: RequestRow = { name: "Addresses that do not exist", address: "", status: 404, count: 0 };
  for (const { endpoint, status_code, value } of counted) {
    const address = String(endpoint).replace(/^\/api\/v1(?=\/)/, "");
    const [name, status] = [nameOf(address), Number(status_code)];
    if (isCheck(address) && status < 400) continue;
    if (!name && !isCheck(address) && status === 404) {
      nowhere.address ||= address;
      nowhere.count += value;
    } else rows.push({ name: name ?? (isCheck(address) ? "Checks of the server" : undefined), address, status, count: value });
  }
  if (nowhere.count) rows.push(nowhere);
  const sum = (which: (row: RequestRow) => boolean) => rows.filter(which).reduce((all, { count }) => all + count, 0);
  return {
    rows: rows.sort((a, b) => rank(a) - rank(b) || b.count - a.count),
    total: sum(() => true), refused: sum(({ status }) => status >= 400 && status < 500), failed: sum(({ status }) => status >= 500),
  };
}
