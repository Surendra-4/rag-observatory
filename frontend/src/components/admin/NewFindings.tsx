"use client";

import * as React from "react";
import { Part } from "@/components/dashboard/Part";
import { Button } from "@/components/ui/Button";
import { DataTable, RowTitle, type Column } from "@/components/ui/DataTable";
import { WarningIcon } from "@/components/ui/icons";
import { Field, Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Stat } from "@/components/ui/Page";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Waiting } from "@/components/ui/Section";
import type { AdminIssue } from "@/lib/api/types";
import { useAuth } from "@/lib/auth/AuthContext";
import { useFocusFollows } from "@/lib/hooks/useFocusFollows";
import { formatNumber, plural } from "@/lib/utils/format";
import { useNewsletter, type Mails } from "./useNewsletter";
import { dateOf } from "./words";

/** On a phone the columns that are left out are said under the title, and only what is not zero. */
const HEAD: Column[] = [
  { label: "Finding" },
  { label: "Date", wideOnly: true },
  { label: "State" },
  { label: "Sent", right: true },
  { label: "Failed", right: true, wideOnly: true },
  { label: "Not known", right: true, wideOnly: true },
];

const people = (n: number): string => plural(n, "person", "people");

/** The people who asked for new findings by mail, in numbers, and the mail about each finding. No address is on it. */
export function NewFindings() {
  const { user } = useAuth();
  const mails = useNewsletter(user?.email ?? "you");
  const { data, problem, off, refused } = mails;
  /** Another address for the tests (a field of type email gives it without spaces around it). Held here until the page goes. */
  const [to, setTo] = React.useState("");
  const fieldId = React.useId();
  const field = React.useRef<HTMLDivElement>(null);
  // The button that was pressed may be far below the field, which has to be seen to say why.
  React.useEffect(() => {
    if (refused) field.current?.scrollIntoView?.({ block: "nearest" });
  }, [refused]);
  if (off) return null;
  return (
    <Part title="New findings by mail" description="Who asked for them, and the mail about each finding.">
      {data ? (
        <>
          {/* On a phone one label takes two lines, and the numbers under the others have to stand level with its number. */}
          <div className="grid grid-cols-3 gap-x-4 max-sm:[&>*>p:first-child]:min-h-10 sm:gap-x-6">
            <Stat label="Asked and confirmed" value={formatNumber(data.people.confirmed)} />
            <Stat label="Not confirmed yet" value={formatNumber(data.people.pending)} />
            <Stat label="Stopped" value={formatNumber(data.people.stopped)} />
          </div>
          <p className="mt-6 tabular-nums">Sent today: {formatNumber(data.today.sent)} of {formatNumber(data.today.allowed)}</p>
          {problem && (
            <p role="status" className="mt-2 text-fg-muted">
              These numbers did not renew. <button type="button" onClick={mails.reload} className="link">Try again</button>
            </p>
          )}
          <div ref={field} className="mt-5 max-w-[24rem]">
            <Field
              label="Send tests to" htmlFor={fieldId} hint="Leave empty to use your account’s address. Nothing is kept of another one."
              error={refused?.to === to ? refused.words : undefined}
            >
              <Input
                id={fieldId} type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="my own address"
                autoComplete="off" autoCapitalize="none" spellCheck={false}
              />
            </Field>
          </div>
          <DataTable caption="The findings and their mails" head={HEAD} compact className="mt-4">
            {data.issues.map((issue) => <Row key={issue.slug} issue={issue} confirmed={data.people.confirmed} mails={mails} to={to} />)}
          </DataTable>
          {data.issues.some(({ not_known }) => not_known > 0) && (
            <p className="mt-3 max-w-[62ch] text-sm text-fg-muted">
              Not known: the server stopped in the middle of sending, so those people may or may not have the mail. After 15 minutes
              they can be tried again, and may then get it twice.
            </p>
          )}
        </>
      ) : problem ? (
        <Note tone="warning" title="The mails have not come yet" action={<Button size="sm" variant="secondary" onClick={mails.reload}>Try again</Button>}>{problem.message}</Note>
      ) : <Waiting label="Loading the mails" />}
    </Part>
  );
}

/** What has not been started has no numbers yet. */
const none = <span className="sr-only">none yet</span>;

function Row({ issue, confirmed, mails, to }: { issue: AdminIssue; confirmed: number; mails: Mails; to: string }) {
  const { slug, title, date, state, total, sent, failed, not_known } = issue;
  const titleId = React.useId();
  const started = state !== "not_sent";
  const day = dateOf(`${date}T12:00:00`); // at noon, so that no time zone moves it a day
  const how = mails.sending === slug ? "Sending" : state === "sent" ? "Sent" : started ? "Part sent" : "Not sent";
  return (
    <tr>
      <td className="align-top">
        <span id={titleId}><RowTitle href={`/findings/${slug}`}>{title}</RowTitle></span>
        <span className="block text-fg-muted sm:hidden">
          {day}{failed > 0 && `, ${formatNumber(failed)} failed`}{not_known > 0 && `, ${formatNumber(not_known)} not known`}
        </span>
        <Actions issue={issue} confirmed={confirmed} mails={mails} about={titleId} to={to} />
      </td>
      <td className="whitespace-nowrap align-top max-sm:hidden">{day}</td>
      <td className="whitespace-nowrap align-top">{how}</td>
      <td className="whitespace-nowrap text-end align-top max-sm:!pe-1">{started ? `${formatNumber(sent)} of ${formatNumber(total)}` : none}</td>
      <td className="text-end align-top max-sm:hidden">{started ? formatNumber(failed) : none}</td>
      <td className="text-end align-top max-sm:hidden">{started ? formatNumber(not_known) : none}</td>
    </tr>
  );
}

/** What can be done with a finding's mail. Sending takes two presses, and a double click is one. */
function Actions({ issue, confirmed, mails, about, to }: { issue: AdminIssue; confirmed: number; mails: Mails; about: string; to: string }) {
  const { slug, title, state, total, waiting, sent, failed, not_known } = issue;
  const [armed, setArmed] = React.useState(false);
  const ask = React.useRef<HTMLButtonElement>(null);
  const no = React.useRef<HTMLButtonElement>(null);
  // Focus follows the question: to the safe answer when it appears, back to the button when it goes.
  useFocusFollows(armed, no, ask);
  /** Whom a press on "send" would reach: whoever confirmed, or whoever of them is still waiting. */
  const left = state === "not_sent" ? confirmed : waiting;
  const again = failed > 0 ? `Try the ${formatNumber(failed)} that failed again` : not_known > 0 ? `Try the ${formatNumber(not_known)} not known again` : null;
  const busy = mails.sending !== null;
  const note = mails.note?.slug === slug ? mails.note.text : null;
  const sending = mails.sending === slug;
  const box = React.useRef<HTMLDivElement>(null);
  const was = React.useRef(sending);
  // The buttons give way to the progress and come back. The keyboard stays with the row, unless it has gone elsewhere.
  React.useEffect(() => {
    if (was.current === sending) return;
    was.current = sending;
    const at = document.activeElement;
    if (!at || at === document.body || box.current?.contains(at)) box.current?.focus({ preventScroll: true });
  }, [sending]);

  return (
    // Named by its finding: a keyboard that is left here, once the sending is over, is told which row this is.
    <div ref={box} tabIndex={-1} role="group" aria-labelledby={about} className="mt-2.5 focus:outline-none">
      {sending ? (
        <div className="max-w-[18rem]">
          <p role="status" className="mb-1.5 tabular-nums">Sent {formatNumber(sent)} of {formatNumber(total)}</p>
          <ProgressBar value={total ? ((sent + failed) / total) * 100 : null} name={`Sending ${title}`} />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2" onKeyDown={(e) => { if (e.key === "Escape" && armed) { e.preventDefault(); setArmed(false); } }}>
          <Button
            size="sm" variant="secondary" aria-describedby={about} loading={mails.testing === slug}
            disabled={busy || (mails.testing !== null && mails.testing !== slug)} onClick={() => mails.test(slug, to)}
          >
            {to ? "Send a test there" : "Send a test to myself"}
          </Button>
          {state !== "sent" && left > 0 && (armed ? (
            <>
              <Button
                id={`${about}-yes`} size="sm" aria-describedby={about}
                onClick={(e) => {
                  if (e.detail > 1) return; // the second half of a double click
                  setArmed(false);
                  mails.send(issue);
                }}
              >
                Yes, send it to {people(left)}
              </Button>
              {/* The focus comes here first: what is asked is said with it. */}
              <Button ref={no} size="sm" variant="secondary" aria-describedby={`${about}-yes ${about}`} onClick={() => setArmed(false)}>Cancel</Button>
            </>
          ) : <Button ref={ask} size="sm" variant="secondary" disabled={busy} aria-describedby={about} onClick={() => setArmed(true)}>Send to {people(left)}</Button>)}
          {again && <Button size="sm" variant="secondary" disabled={busy} aria-describedby={about} onClick={() => mails.retry(issue)}>{again}</Button>}
        </div>
      )}
      {note && !sending && <p role="status" className="mt-2 flex max-w-[30rem] gap-1.5"><WarningIcon className="mt-0.5 shrink-0 text-warning" /><span className="min-w-0">{note}</span></p>}
    </div>
  );
}
