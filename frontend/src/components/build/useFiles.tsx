"use client";

import * as React from "react";
import Link from "next/link";
import { FilesProblem } from "@/components/files/FilesProblem";
import { Waiting } from "@/components/ui/Section";
import type { DocumentSummary } from "@/lib/api";
import { useAsk } from "@/lib/ask/AskContext";

/** The person's files to try something on, or what is shown instead: that they are on their way, did not come, or are none. */
export function useFiles(): { files: DocumentSummary[]; instead: null } | { files: null; instead: React.ReactElement } {
  const { library, libraryError } = useAsk();
  if (library?.length) return { files: library, instead: null };
  if (library) return { files: null, instead: <p className="max-w-[50ch] text-fg-muted">You have no files yet. <Link href="/files" className="link">Add one in Files</Link>, then come back to try this on it.</p> };
  return { files: null, instead: libraryError ? <FilesProblem className="max-w-[44rem]" /> : <Waiting label="Loading your files" /> };
}
