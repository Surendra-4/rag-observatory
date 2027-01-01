import { apiFetch } from "./client";
import type { AdminIssue, AdminNewsletter, IssueBatch, MailState } from "./types";

/*
 * New findings by mail: asking for them, confirming and stopping by the link in a mail, an account's own switch, and what
 * the admin sees and sends. Every one of these answers 404 on a server that does not mail findings.
 */

/** Asks for them at this address. The answer is the same whatever the address: new, waiting or confirmed. */
export function ask(email: string): Promise<{ request_id: string }> {
  return apiFetch("/api/v1/newsletter/ask", { method: "POST", body: { email } });
}

/** The press on the page that the confirming mail leads to. A GET never confirms: mail scanners open links. */
export function confirm(token: string): Promise<{ state: "confirmed"; request_id: string }> {
  return apiFetch("/api/v1/newsletter/confirm", { method: "POST", body: { token } });
}

/** The press on the page that a mail's link to unsubscribe leads to. */
export function stop(token: string): Promise<{ state: "stopped"; request_id: string }> {
  return apiFetch("/api/v1/newsletter/stop", { method: "POST", body: { token } });
}

export function getMine(signal?: AbortSignal): Promise<{ state: MailState; request_id: string }> {
  return apiFetch("/api/v1/newsletter/mine", { signal });
}

export function setMine(on: boolean): Promise<{ state: MailState; request_id: string }> {
  return apiFetch("/api/v1/newsletter/mine", { method: "PUT", body: { on } });
}

export function getAdmin(signal?: AbortSignal): Promise<AdminNewsletter> {
  return apiFetch("/api/v1/admin/newsletter", { signal });
}

const issue = (slug: string, what: string) => `/api/v1/admin/newsletter/${encodeURIComponent(slug)}/${what}`;

/**
 * Mails the finding to the admin's own address or, where `to` names one, to another of theirs, counted against the day. An
 * address goes in the body only: a log of requests holds the URL.
 */
export function sendTest(slug: string, to = ""): Promise<{ sent: boolean }> {
  return apiFetch(issue(slug, "test"), { method: "POST", body: to ? { email: to } : undefined });
}

/** Keeps the mail as it will be sent and makes one waiting mail for each confirmed person. A second call changes nothing. */
export function start(slug: string): Promise<AdminIssue> {
  return apiFetch(issue(slug, "start"), { method: "POST" });
}

/** Sends one batch of the waiting ones. */
export function next(slug: string): Promise<IssueBatch> {
  return apiFetch(issue(slug, "next"), { method: "POST" });
}

/** Puts the failed ones, and those claimed long ago, back among the waiting. */
export function again(slug: string): Promise<AdminIssue> {
  return apiFetch(issue(slug, "again"), { method: "POST" });
}
