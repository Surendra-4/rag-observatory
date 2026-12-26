"use client";

import * as React from "react";
import { notFound } from "next/navigation";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Waiting } from "@/components/ui/Section";
import { authApi } from "@/lib/api";
import { useLatest } from "@/lib/hooks/useLatest";
import { useHasPipelines } from "@/lib/serverSays";

/**
 * What every page of Build, Evaluate and the link to a pipeline stands in: on a server without pipelines there is no such page.
 *
 *     export default function Page() {
 *       return <OnlyWithPipelines><BuildRoom /></OnlyWithPipelines>;
 *     }
 */
export function OnlyWithPipelines({ children }: { children: React.ReactNode }) {
  const has = useHasPipelines();
  if (has === false) notFound();
  return has ? <>{children}</> : <Asking />;
}

/** Someone came straight to the page, before anything has asked the server. The answer is noted by `getProviders` itself. */
function Asking() {
  const { error, retry } = useLatest({ key: "providers", ask: (signal) => authApi.getProviders(signal) });
  return <div className="pt-10">{error ? <ErrorBox title="This page did not open" error={error} onRetry={retry} /> : <Waiting label="Opening the page" />}</div>;
}
