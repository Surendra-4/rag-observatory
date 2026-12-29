import type { AdminIssue, AdminNewsletter } from "@/lib/api/types";
import { json, type Sent } from "../unit/studyServer";

/** A made-up finding's line on the admin's page, in the shape the server gives it. */
export const issue = (over: Partial<AdminIssue> = {}): AdminIssue => ({
  slug: "chunk-size", title: "What chunk size should you choose?", date: "2026-12-24", state: "not_sent",
  total: 0, waiting: 0, sent: 0, failed: 0, not_known: 0, started_at: null, ...over,
});

export const newsletterOf = (issues: AdminIssue[] = [issue()], over: Partial<AdminNewsletter> = {}): AdminNewsletter => ({
  request_id: "r", as_of: "2026-12-29T03:40:12Z",
  people: { confirmed: 12, pending: 3, stopped: 1 }, today: { sent: 4, allowed: 50 }, issues, ...over,
});

/**
 * The five routes of the admin's part as the server has them (src/api/routes/admin_newsletter.py), with numbers in place of
 * mail: `start` makes one waiting mail for each confirmed person, `next` sends at most `batch` of them within the day's
 * allowance, and `again` puts the failed ones back. `breaks` refuses the next call of that kind.
 */
export class MailServer {
  batch = 5;
  allowed = 50;
  sentToday = 4;
  confirmed = 12;
  /** How many of the next batches' mails the mail server turns down. */
  refuses = 0;
  breaks: { what: string; status: number; code?: string; message: string } | null = null;

  constructor(public issues: AdminIssue[] = [issue()]) {}

  private line(slug: string): AdminIssue {
    const found = this.issues.find((one) => one.slug === slug)!;
    found.state = found.total === 0 && found.state === "not_sent" ? "not_sent" : found.waiting || found.not_known ? "sending" : "sent";
    return { ...found };
  }

  answer = ({ method, path }: Sent): Response | object => {
    const [, , , , , slug, what] = path.split("/"); // "", "api", "v1", "admin", "newsletter", slug, what
    if (this.breaks && (what ?? "") === this.breaks.what) {
      const { status, code, message } = this.breaks;
      this.breaks = null;
      return json({ code: code ?? "error", message, request_id: "r" }, status);
    }
    if (method === "GET") {
      return newsletterOf(this.issues.map((one) => ({ ...one })), { people: { confirmed: this.confirmed, pending: 3, stopped: 1 }, today: { sent: this.sentToday, allowed: this.allowed } });
    }
    const one = this.issues.find((found) => found.slug === slug)!;
    if (what === "test") {
      this.sentToday += 1;
      return { sent: true, request_id: "r" };
    }
    if (what === "start") {
      if (one.state === "not_sent") Object.assign(one, { state: "sending", total: this.confirmed, waiting: this.confirmed, started_at: "2026-12-29T03:41:00Z" });
      return this.line(slug);
    }
    if (what === "again") {
      one.waiting += one.failed + one.not_known;
      one.failed = one.not_known = 0;
      one.state = "sending";
      return this.line(slug);
    }
    const n = Math.min(this.batch, one.waiting, this.allowed - this.sentToday);
    const failed = Math.min(n, this.refuses);
    this.refuses -= failed;
    one.waiting -= n;
    one.sent += n - failed;
    one.failed += failed;
    this.sentToday += n;
    const line = this.line(slug);
    return { ...line, done: line.waiting === 0, day_used_up: line.waiting > 0 && this.sentToday >= this.allowed };
  };
}
