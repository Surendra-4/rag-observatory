"use client";

import * as React from "react";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Waiting } from "@/components/ui/Section";
import { metricsApi } from "@/lib/api";
import type { SiteError } from "@/lib/api/types";
import { useLatest } from "@/lib/hooks/useLatest";
import { plural } from "@/lib/utils/format";

/** Seconds since 1970 → "26 Dec, 14:03", in the reader's own language and time. */
const moment = (seconds: number): string =>
  new Date(seconds * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** What failed on the site, over all its servers, for the admin. The server keeps neither the text of an error nor anything of whoever met it, so there is nothing of that to show. */
export function ErrorsPanel() {
  const { last: report, error, retry } = useLatest({ key: "errors", ask: (signal) => metricsApi.getSiteErrors(signal) });
  if (error) return <ErrorBox title="What failed could not be loaded" error={error} onRetry={retry} />;
  if (!report) return <Waiting label="Loading what failed" />;
  const { days, errors, mails } = report;
  return (
    <>
      {errors.length === 0 ? <p className="text-lg font-semibold">Nothing failed in the last {days} days.</p> : (
        <>
          <p className="max-w-[62ch] text-fg-muted">
            What failed in the last {days} days, the latest first. The same failure at the same place in the code is one line, as it was the last time.
          </p>
          <ul aria-label="What failed" className="mt-5 max-w-[46rem] divide-y divide-border border-b border-t border-border border-t-accent">
            {errors.map((one) => <Line key={`${one.kind} ${one.place}`} error={one} />)}
          </ul>
        </>
      )}
      <p className="mt-5 max-w-[62ch] text-sm text-fg-muted">
        This counts requests that the server answered with an error, 500 or higher, calls that the chat model’s provider did not answer, and pages that stopped working in a browser.
        It never holds the text of an error, or what somebody typed or added. {errors.length > 0 && "The server’s log has more under the reference, for as long as the host keeps that. "}
        {mails ? "The first of a kind on a day is also sent by email to whoever runs the site."
          : <>No email is sent about it. Whoever runs the server can turn that on with the setting <code className="break-all font-mono">RAG_ALERTS__TO</code>.</>}
      </p>
    </>
  );
}

/** A name of the code, which may break into two lines behind each of its parts, and elsewhere only if it has to. */
const Code = ({ children }: { children: string }) => (
  <span className="font-mono [overflow-wrap:anywhere]">{children.split(/(?<=[./:_])(?=[\w{[])/).map((part, i) => <React.Fragment key={i}>{i > 0 && <wbr />}{part}</React.Fragment>)}</span>
);

/** Its name is what it means or, where nobody has said that yet, the class of the error. */
function Line({ error: { kind, said, place, times, days, first_at, last_at, route, method, status, request_id, version } }: { error: SiteError }) {
  const facts: Array<[name: string, value: React.ReactNode]> = [
    ["Last", days > 1 ? `${moment(last_at)}, for the first time on ${moment(first_at)}` : moment(last_at)],
    ["Kind", said && <Code>{kind}</Code>],
    ["Where", <Code key="place">{place}</Code>],
    ["Asked for", method && <><Code>{`${method} ${route}`}</Code>{status !== null && `, answered with ${status}`}</>],
    ["In", !method && !place.startsWith(route) && <Code>{route}</Code>],
    ["Reference", request_id && <Code>{request_id}</Code>],
    ["Version", version && <Code>{version}</Code>],
  ];
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2 py-4">
      <span className="max-w-[50ch] font-semibold [overflow-wrap:anywhere]">{said ?? kind}</span>
      <span className="whitespace-nowrap text-end">
        <span className="block font-semibold tabular-nums">{plural(times, "time")}</span>
        {days > 1 && <span className="block text-sm text-fg-muted">on {plural(days, "day")}</span>}
      </span>
      <dl className="col-span-2 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 text-sm">
        {facts.filter(([, value]) => value).map(([name, value]) => (
          <React.Fragment key={name}><dt className="text-fg-muted">{name}</dt><dd>{value}</dd></React.Fragment>
        ))}
      </dl>
    </li>
  );
}
