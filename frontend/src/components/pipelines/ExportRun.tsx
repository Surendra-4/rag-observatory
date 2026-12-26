"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { exportRun, keepAsFile } from "@/lib/pipelines/exporting";
import { asError } from "@/lib/utils/asError";

const FORMS = [
  { as: "ragas", name: "For RAGAS (JSON Lines)" },
  { as: "csv", name: "As a table (CSV)" },
] as const;

/** Two buttons that keep a measurement as a file: what was asked, found and answered as RAGAS reads it, or a table with every score. */
export function ExportRun({ id }: { id: string }) {
  const [making, setMaking] = React.useState<string | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const keep = async (as: (typeof FORMS)[number]["as"]) => {
    setMaking(as);
    setError(null);
    try {
      const { file_name: name, text } = await exportRun(id, as);
      if (name !== null && text !== null) keepAsFile(name, text, as);
    } catch (problem) {
      setError(asError(problem));
    }
    setMaking(null);
  };
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {FORMS.map(({ as, name }) => <Button key={as} size="sm" variant="secondary" loading={making === as} disabled={making !== null} onClick={() => void keep(as)}>{name}</Button>)}
      </div>
      <ErrorBox error={error} title="It could not be made" className="mt-3" />
    </div>
  );
}
