"use client";

import * as React from "react";
import { metricsApi } from "@/lib/api";
import type { HistogramSnapshot, MetricsSnapshot } from "@/lib/api/types";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Figure } from "@/components/ui/Figure";
import { DataTable } from "@/components/ui/DataTable";
import { Waiting } from "@/components/ui/Section";
import { TabPanel, Tabs } from "@/components/ui/Tabs";
import { useTabInAddress } from "@/components/settings/useTabInAddress";
import { useAuth } from "@/lib/auth/AuthContext";
import { usePolling } from "@/lib/hooks/usePolling";
import { inARow } from "@/lib/lab/words";
import { formatNumber, formatTime, formatUptime, plural } from "@/lib/utils/format";
import { Counts, Part, PartHeading, type Count } from "./Part";
import { requestsIn } from "./requests";
import { ErrorsPanel } from "./ErrorsPanel";
import { TraceTable } from "./TraceTable";
import { UsagePanel } from "./UsagePanel";

/** Every series of a labelled counter, added up, or only those that have this too. Undefined, and not 0, if the server did not send it. */
const total = (data: MetricsSnapshot, name: string, only: Record<string, string> = {}): number | undefined =>
  data.labeled_counters?.[name]?.filter((row) => Object.entries(only).every(([label, is]) => String(row[label]) === is)).reduce((sum, row) => sum + row.value, 0);

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "speed", label: "Speed" },
  { id: "requests", label: "Requests" },
  { id: "traces", label: "Recent searches" },
  { id: "usage", label: "Usage" },
  { id: "errors", label: "Errors" },
];
/** These come from the database and not from the memory of one server. */
const KEPT: Readonly<Record<string, React.ReactNode>> = { usage: <UsagePanel />, errors: <ErrorsPanel /> };

/**
 * Live counts for this server since it started, and how long things took in
 * the five minutes that it keeps its timings, refreshed every few seconds.
 * How the site is used and what failed on it are the two tabs that come from
 * the database and go back for weeks or months. Admins only: the counts add up what everyone does, so the
 * server refuses them to members. For a member it asks for nothing and shows
 * nothing.
 */
export function MetricsPanel() {
  const isAdmin = useAuth().user?.is_admin ?? false;
  const [active, open] = useTabInAddress(TABS);
  const live = active === null || !Object.hasOwn(KEPT, active);
  const { data, error } = usePolling(metricsApi.getMetricsSnapshot, 5000, isAdmin && live && active !== null);
  if (!isAdmin) return null;
  const tab = active ?? "";
  const since = data ? `Counted since it started, ${formatUptime(data.uptime_s)} ago. Updates every 5 seconds.` : "Counted since it last started.";
  return (
    <Part title="This server" description={live ? since : "Counted day by day, in the site’s own database."}>
      <Tabs tabs={TABS} active={tab} onChange={open} label="Server" className="mb-6" />
      {!live ? <TabPanel id={tab} active={tab}>{KEPT[tab]}</TabPanel> : error ? <ErrorBox error={error} title="The numbers did not load. This page keeps trying by itself." /> : !data ? <Waiting label="Loading metrics" /> : (
        <>
          <TabPanel id="overview" active={tab}><Overview data={data} /></TabPanel>
          <TabPanel id="speed" active={tab}><Speed data={data} /></TabPanel>
          <TabPanel id="requests" active={tab}><Requests data={data} /></TabPanel>
          <TabPanel id="traces" active={tab}><TraceTable total={data.counters?.retrievals_total} /></TabPanel>
        </>
      )}
    </Part>
  );
}

function Overview({ data }: { data: MetricsSnapshot }) {
  const writing = data.gauges?.active_streams ?? 0;
  // Each counted where it happens and nowhere else: what a model did not do is answered with another status than 500.
  const errors: Array<[count: number | undefined, from: (n: number) => string, all: string]> = [
    [total(data, "provider_errors_total"), (n) => `${formatNumber(n)} from the chat model`, "From the chat model"],
    [data.counters?.ingest_failures_total, (n) => `${plural(n, "file")} not read`, "Files that were not read"],
    [total(data, "requests_total", { status_code: "500" }), (n) => `${formatNumber(n)} in the server`, "In the server"],
  ];
  const counted = errors.every(([count]) => count !== undefined);
  const made = errors.filter(([count]) => count);
  // What never happened, or cannot happen on this server, says nothing as a row of zeros.
  const others = ([
    { name: "Searches with a second reading", count: data.counters?.reranker_used_total },
    { name: "Searches of other programs, answered from the cache", count: data.counters?.cache_hits_total },
    { name: "Chat model changes", count: total(data, "model_switch_total") },
    { name: "Models installed", count: total(data, "model_installs_total") },
    { name: "Indexes built", count: total(data, "index_builds_total") },
    { name: "Index changes", count: data.counters?.index_switch_total },
    { name: "Benchmarks run", count: data.counters?.benchmark_runs_total },
  ] satisfies Count[]).filter(({ count }) => count !== 0);
  return (
    <div className="space-y-10">
      <Counts
        rows={[
          { name: "Searches", count: data.counters?.retrievals_total },
          { name: "Answers", count: total(data, "provider_chat_total", { status: "success" }), remark: writing > 0 && `${formatNumber(writing)} being written now` },
          {
            name: "Errors", count: counted ? errors.reduce((sum, [count]) => sum + count!, 0) : undefined,
            remark: made.length === 1 ? made[0][2] : inARow(made.map(([count, from]) => from(count!))),
          },
          { name: "Passages added", count: data.counters?.chunks_ingested_total },
        ]}
      />
      {others.length > 0 && (
        <div>
          <PartHeading>What else happened</PartHeading>
          <Counts rows={others} className="mt-3" />
        </div>
      )}
    </div>
  );
}

function Speed({ data }: { data: MetricsSnapshot }) {
  const steps: Array<[string, HistogramSnapshot | undefined]> = [
    ["Finding passages", data.histograms?.retrieval_latency_ms],
    ["Adding files", data.histograms?.ingest_latency_ms],
    ["Answering a question", data.histograms?.stream_duration_ms],
  ];
  const scale = Math.max(1, ...steps.map(([, h]) => h?.p99 ?? h?.p95 ?? 0));
  return (
    <Figure caption="Half of all runs finish within the typical time (the shorter bar), and 19 in 20 within the slow one (the longer bar). Answering a question includes finding its passages.">
      <ul className="divide-y divide-border border-b border-t border-border border-t-accent">
        {steps.map(([label, h]) => (
          <li key={label} className="grid gap-x-8 gap-y-3 py-4 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div>
              <span className="block font-semibold">{label}</span>
              {h?.count ? <span className="text-sm text-fg-muted">{plural(h.count, "time")} in the last 5 minutes</span> : null}
            </div>
            {!h?.count ? <p className="text-sm text-fg-muted sm:text-end">Nothing to time in the last 5 minutes.</p> : (
              <>
                <dl className="flex gap-x-6 text-sm sm:text-end">
                  {([["Typical", h.p50], ["Slow", h.p95], ["Slowest 1%", h.p99]] as const).map(([name, ms]) => ms !== null && (
                    <div key={name} className="min-w-[4.75rem]"><dt className="text-fg-muted">{name}</dt><dd className="text-base font-semibold tabular-nums">{formatTime(ms)}</dd></div>
                  ))}
                </dl>
                <div aria-hidden="true" className="relative h-1 bg-border sm:col-span-2 forced-colors:border forced-colors:border-[CanvasText]">
                  <span className="absolute inset-y-0 left-0 bg-border-strong/60 forced-colors:bg-[GrayText]" style={{ width: `${((h.p95 ?? 0) / scale) * 100}%` }} />
                  <span className="absolute inset-y-0 left-0 bg-ink forced-colors:bg-[CanvasText]" style={{ width: `${((h.p50 ?? 0) / scale) * 100}%` }} />
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
    </Figure>
  );
}

/** How many lines of requests are shown before someone asks for the rest. */
const FIRST = 10;

function Requests({ data }: { data: MetricsSnapshot }) {
  const [all, setAll] = React.useState(false);
  const requests = requestsIn(data);
  if (!requests) return <p className="text-fg-muted">The server did not send its count of requests.</p>;
  const { rows, total: asked, refused, failed } = requests;
  // Neither is left out by what is folded away.
  const shown = all ? rows : rows.slice(0, Math.max(FIRST, rows.filter(({ status }) => status >= 400).length));
  return (
    <>
      <p className="text-lg font-semibold">
        {plural(asked, "request")}. {asked > 0 && `${failed ? formatNumber(failed) : "None"} failed${refused ? `, ${formatNumber(refused)} ${refused === 1 ? "was" : "were"} refused` : ""}.`}
      </p>
      {rows.length > 0 && (
        <DataTable caption="Requests" head={["Asked for", { label: "Times", right: true }]} minWidth="0" className="mt-5 max-w-[46rem]">
          {shown.map(({ name, address, status, count }) => (
            <tr key={`${address} ${status}`}>
              <td>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {name && <span className="font-semibold">{name}</span>}
                  {status >= 400 && <Badge tone={status >= 500 ? "danger" : "warning"}>{status >= 500 ? "Failed" : "Refused"}, {status}</Badge>}
                </span>
                <span className="block break-all font-mono text-sm text-fg-muted">{address}</span>
              </td>
              <td className="text-end align-top font-semibold tabular-nums">{formatNumber(count)}</td>
            </tr>
          ))}
        </DataTable>
      )}
      {shown.length < rows.length && <Button size="sm" variant="secondary" className="mt-4" onClick={() => setAll(true)}>Show all {rows.length}</Button>}
      {/* As the note under a table in a book: what is counted, and what is not. */}
      <p className="mt-5 max-w-[62ch] text-sm text-fg-muted">
        What the site and other programs asked this server for, apart from checks that it is running. A request failed if the server answered it with an error, 500 or higher.
        An answer that the chat model broke off, or a file that could not be read, can belong to a request that did not fail: Overview counts those under Errors.
      </p>
    </>
  );
}
