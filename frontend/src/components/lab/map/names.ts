/** What a dot is called. */

import { fileKind, fileTitle } from "@/components/files/kinds";
import { formatNumber } from "@/lib/utils/format";

/** What a dot stands for. The passages the server sends with their vectors fit as they are. */
export type MapPassage = {
  doc_id: string;
  /** Null for a file that was stored without one. */
  document_name: string | null;
  /** From 0, as stored. */
  chunk_index: number;
  page_number?: number | null;
  /** How it begins. */
  preview: string;
};

export type DotName = {
  /** "Handbook", or "Vector 4,211" for a made-up one. */
  title: string;
  /** "Passage 12, page 3 of a PDF", or "Made up". */
  detail: string;
  /** "Handbook, passage 12": to be used inside a sentence. */
  inline: string;
  /** How the passage begins. */
  preview: string;
};

export function nameOf(passages: readonly MapPassage[] | undefined, id: number): DotName {
  const passage = passages?.[id];
  if (!passage) {
    const title = `Vector ${formatNumber(id + 1)}`;
    return { title, detail: "Made up", inline: title.toLowerCase(), preview: "" };
  }
  const title = fileTitle(passage.document_name);
  const number = `Passage ${formatNumber(passage.chunk_index + 1)}`;
  return {
    title,
    detail: `${number}${passage.page_number != null ? `, page ${passage.page_number}` : ""} · ${fileKind(passage.document_name)}`,
    inline: `${title}, ${number.toLowerCase()}`,
    preview: passage.preview.trim(),
  };
}

export type Files = {
  /** For each passage, the number of its file in the lists below. */
  groupOf: Uint16Array;
  ids: string[];
  names: Array<string | null>;
  sizes: number[];
};

/** The files the passages come from, in the order they first appear. */
export function filesOf(passages: readonly MapPassage[]): Files {
  const numbers = new Map<string, number>();
  const files: Files = { groupOf: new Uint16Array(passages.length), ids: [], names: [], sizes: [] };
  passages.forEach(({ doc_id, document_name }, i) => {
    let file = numbers.get(doc_id);
    if (file === undefined) {
      file = files.names.length;
      numbers.set(doc_id, file);
      files.ids.push(doc_id);
      files.names.push(document_name);
      files.sizes.push(0);
    }
    files.groupOf[i] = file;
    files.sizes[file]++;
  });
  return files;
}
