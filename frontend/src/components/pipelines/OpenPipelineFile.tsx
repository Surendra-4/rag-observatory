"use client";

import * as React from "react";
import { buttonClass } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { pipelinesApi } from "@/lib/api";
import type { SavedPipeline } from "@/lib/api/pipelines";
import { MOST_OF_A_FILE, readPipelineFile } from "@/lib/pipelines/exporting";
import { asError } from "@/lib/utils/asError";

/** Opens a file that was exported here, or on another copy of the site, and saves what it holds as a pipeline of one's own. */
export function OpenPipelineFile({ onOpened }: { onOpened: (saved: SavedPipeline) => void }) {
  const [opening, setOpening] = React.useState(false);
  const [error, setError] = React.useState<Error | null>(null);
  const open = async (file: File) => {
    setOpening(true);
    setError(null);
    try {
      if (file.size > 4 * MOST_OF_A_FILE) throw new Error("This file is too large to be a pipeline.");
      const text = await file.text();
      if (text.length > MOST_OF_A_FILE) throw new Error("This file is too large to be a pipeline.");
      onOpened(await pipelinesApi.savePipeline(await readPipelineFile(text)));
    } catch (problem) {
      setError(asError(problem));
    }
    setOpening(false);
  };
  return (
    <div>
      <label className={buttonClass({ variant: "secondary" }, "relative cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-offset-2")}>
        {opening ? "Opening" : "Open a file"}
        <input
          type="file" accept=".json,application/json" aria-label="Open a file" disabled={opening} className="absolute inset-0 cursor-pointer opacity-0"
          onChange={(e) => { const [file] = e.target.files ?? []; e.target.value = ""; if (file) void open(file); }}
        />
      </label>
      <ErrorBox error={error} title="The file was not opened" className="mt-3" />
    </div>
  );
}
