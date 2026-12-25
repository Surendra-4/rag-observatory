"use client";

import { fileTitle } from "@/components/files/kinds";
import { useAsk } from "@/lib/ask/AskContext";

const ALL = "all";

/** Where the next question looks: in every file, or in one. */
export function useLookIn(): { value: string; options: Array<{ value: string; label: string }>; choose: (value: string) => void } {
  const { lookIn, chosen, chooseLookIn, library, conversation } = useAsk();
  // Before the list of files is there, the file of the conversation on screen and the one that was chosen are known all the same.
  const known = [conversation?.lookIn, chosen].flatMap((file, i, all) => (file && all.findIndex((other) => other?.id === file.id) === i ? [{ doc_id: file.id, document_name: file.name }] : []));
  const files = library ?? known;
  return {
    value: lookIn ?? ALL,
    options: [{ value: ALL, label: "All files" }, ...files.map((d) => ({ value: d.doc_id, label: fileTitle(d.document_name) }))],
    choose: (value) => chooseLookIn(value === ALL ? null : value),
  };
}
