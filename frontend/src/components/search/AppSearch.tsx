"use client";

import { fileTitle } from "@/components/files/FileCover";
import { useAsk } from "@/lib/ask/AskContext";
import { SearchBar } from "./SearchBar";

const ALL = "all";

/** The search bar, wired to the question the app is asking. */
export function AppSearch({ size, autoFocus, id }: { size?: "hero" | "bar"; autoFocus?: boolean; id?: string }) {
  const { draft, setDraft, ask, lookIn, setLookIn, library, busy } = useAsk();
  const options = [{ value: ALL, label: "All files" }, ...(library ?? []).map((d) => ({ value: d.doc_id, label: fileTitle(d.document_name) }))];
  return (
    <SearchBar
      id={id} size={size} autoFocus={autoFocus} busy={busy} value={draft} onChange={setDraft} onSubmit={() => ask()}
      lookIn={lookIn ?? ALL} lookInOptions={options} onLookIn={(v) => setLookIn(v === ALL ? null : v)}
    />
  );
}
