"use client";

import { studyApi } from "@/lib/api";
import { maxOverlap, type ChunkPreview } from "@/lib/api/study";
import { useLatest } from "./useLatest";

/** How long the sizes have to stay the same before they are tried, so that dragging a slider asks once. */
export const PREVIEW_WAIT_MS = 250;

interface UseChunkPreview {
  /** How the text is cut. While other sizes are being tried (`loading`), still the last cut: its own `chunk_size` and `overlap` say which. */
  preview: ChunkPreview | null;
  loading: boolean;
  error: Error | null;
  retry: () => void;
}

/**
 * How `text` would be cut with these sizes, a moment after they last changed. Nothing is asked
 * for a blank text. An overlap of more than half the size, as when the size slider goes down
 * past it, is tried as half.
 */
export function useChunkPreview({ text, chunkSize, overlap: asked }: { text: string; chunkSize: number; overlap: number }): UseChunkPreview {
  const overlap = Math.min(asked, maxOverlap(chunkSize));
  const { last, loading, error, retry } = useLatest(text.trim() ? {
    key: `${chunkSize} ${overlap} ${text}`,
    ask: async (signal) => ({ text, preview: await studyApi.previewChunks({ text, chunk_size: chunkSize, overlap }, signal) }),
  } : null, PREVIEW_WAIT_MS);
  // The cut of another text would only mislead.
  return { preview: last?.text === text ? last.preview : null, loading, error, retry };
}
