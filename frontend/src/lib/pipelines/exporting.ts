/** Taking a pipeline, or a measurement, out of the site: what `lib/api` does not have, and putting a text into the person's downloads. */

import { apiFetch } from "@/lib/api/client";
import type { ExportedPipeline, SomeOfAPipeline } from "@/lib/api/pipelines";

/** The most characters of a file that can be a pipeline: `MOST` in src/pipelines/export/file.py. */
export const MOST_OF_A_FILE = 1_000_000;

/** What an exported file holds, as `savePipeline` takes it. Nothing is saved. */
export async function readPipelineFile(text: string): Promise<{ name: string; pipeline: SomeOfAPipeline; format: string; version: number }> {
  return (await apiFetch<{ pipeline: { name: string; pipeline: SomeOfAPipeline; format: string; version: number } }>("/api/v1/pipelines/read", { method: "POST", body: { text } })).pipeline;
}

/** What an exported file of code only comes close to: the name of the choice, and how it differs from the site. In the words that stand at the top of the file (`_head` in src/pipelines/export/code.py). */
export function nearIn(code: string): Array<{ name: string; says: string }> {
  const found: Array<{ name: string; near: boolean; says: string[] }> = [];
  for (const line of code.split("\n")) {
    if (!line.startsWith("#")) break;
    const row = /^#   (same|own|near) +(.+?) \([\w.]+\)/.exec(line);
    // Its settings stand two places further in.
    const says = /^#         (\S.*)$/.exec(line);
    if (row) found.push({ name: row[2], near: row[1] === "near", says: [] });
    else if (says) found.at(-1)?.says.push(says[1]);
  }
  return found.filter(({ near }) => near).map(({ name, says }) => ({ name, says: says.join(" ") }));
}

/** The questions, answers and passages of a run as RAGAS reads them, or everything with the scores as a table. */
export function exportRun(id: string, as: "ragas" | "csv"): Promise<ExportedPipeline> {
  return apiFetch(`/api/v1/evaluate/runs/${encodeURIComponent(id)}/export?as=${as}`);
}

const KINDS: Readonly<Record<string, string>> = { file: "application/json", langchain: "text/x-python", llamaindex: "text/x-python", ragas: "application/jsonl", csv: "text/csv" };

/** Has the browser keep `text` as a file. */
export function keepAsFile(name: string, text: string, as: keyof typeof KINDS): void {
  const address = URL.createObjectURL(new Blob([text], { type: `${KINDS[as]};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  link.click();
  // Some browsers begin a little later.
  window.setTimeout(() => URL.revokeObjectURL(address), 10_000);
}
