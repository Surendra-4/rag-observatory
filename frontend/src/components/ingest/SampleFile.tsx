"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { useAsk } from "@/lib/ask/AskContext";
import { SAMPLE, sampleFile } from "@/lib/example/sample";
import { useBatches, useOptionalUploads } from "@/lib/uploads/UploadsContext";
import { cn } from "@/lib/utils/cn";
import { planUpload } from "@/lib/utils/uploads";

/**
 * For whoever has no file at hand: one of the example's texts, added to their own library with one press. It goes the way
 * any chosen file does, so the dock shows it being read, and it can be deleted like any file. Not there once they have it.
 */
export function SampleFile({ className }: { className?: string }) {
  const uploads = useOptionalUploads();
  const batches = useBatches(uploads);
  const { library } = useAsk();
  const toast = useToast();
  const [fetching, setFetching] = React.useState(false);
  if (!uploads || library?.some((d) => d.document_name === SAMPLE.name)) return null;
  const onItsWay = fetching || batches.some((b) => b.names.includes(SAMPLE.name) && b.status !== "done" && b.status !== "failed");
  const add = async () => {
    setFetching(true);
    try {
      // One small file is one request, whatever kind of server takes it.
      uploads.add(planUpload([await sampleFile()], { hosted: true }).requests, { reset: false, share: false });
    } catch {
      toast("The sample did not load. Try again, or add a file of your own.", "problem");
    } finally {
      setFetching(false);
    }
  };
  return (
    <p className={cn("flex flex-wrap items-center gap-x-3 gap-y-2", className)}>
      <span className="text-fg-muted">No file at hand?</span>
      <Button variant="secondary" size="sm" loading={onItsWay} onClick={add}>Add a sample file</Button>
      <span className="text-sm text-fg-muted">{SAMPLE.about}</span>
    </p>
  );
}
