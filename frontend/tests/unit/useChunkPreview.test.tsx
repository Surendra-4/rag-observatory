import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChunkPreviewRequest } from "@/lib/api/study";
import { PREVIEW_WAIT_MS, useChunkPreview } from "@/lib/hooks/useChunkPreview";
import { held, refusedForNow, standInForFetch, type Sent } from "./studyServer";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useChunkPreview", () => {
  const cut = (s: Sent) => {
    const { text, chunk_size, overlap } = s.body as ChunkPreviewRequest;
    return { chunk_size, overlap, count: 1, passages: [{ index: 0, text: text.slice(0, chunk_size), chars: chunk_size }] };
  };
  const sizes = (sent: Sent[]) => sent.map((s) => (s.body as ChunkPreviewRequest).chunk_size);
  const TEXT = "Guests may stay for up to three weeks in a row.";

  beforeEach(() => { vi.useFakeTimers(); });
  const wait = (ms = PREVIEW_WAIT_MS) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const open = (chunkSize: number, overlap = 50, text = TEXT) =>
    renderHook((p: { text: string; chunkSize: number; overlap: number }) => useChunkPreview(p), { initialProps: { text, chunkSize, overlap } });

  it("asks once for a slider being dragged: for where it came to rest", async () => {
    const sent = standInForFetch(cut);
    const { result, rerender } = open(500);
    for (const chunkSize of [520, 560, 640]) {
      await wait(PREVIEW_WAIT_MS - 50);
      rerender({ text: TEXT, chunkSize, overlap: 50 });
    }
    expect(result.current).toMatchObject({ preview: null, loading: true });
    expect(sent).toHaveLength(0);
    await wait();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: "POST", path: "/api/v1/study/chunk-preview", body: { text: TEXT, chunk_size: 640, overlap: 50 } });
    expect(result.current).toMatchObject({ loading: false, error: null, preview: { chunk_size: 640, count: 1 } });
  });

  it("keeps showing the last cut while the next is on its way, and drops an answer that comes after a newer one", async () => {
    const slow = held<void>();
    const sent = standInForFetch(async (s) => { if (sizes([s])[0] === 600) await slow.promise; return cut(s); });
    const { result, rerender } = open(500);
    await wait();
    rerender({ text: TEXT, chunkSize: 600, overlap: 50 });
    await wait();
    expect(result.current).toMatchObject({ loading: true, preview: { chunk_size: 500 } });
    rerender({ text: TEXT, chunkSize: 700, overlap: 50 });
    await wait();
    expect(sizes(sent)).toEqual([500, 600, 700]);
    expect(sent[1].signal!.aborted).toBe(true);
    expect(result.current).toMatchObject({ loading: false, preview: { chunk_size: 700 } });

    await act(async () => { slow.give(); });
    expect(result.current).toMatchObject({ loading: false, preview: { chunk_size: 700 } });
    await wait();
    expect(sizes(sent)).toEqual([500, 600, 700]);
  });

  it("takes no notice when a request it gave up fails, as every cancelled one does", async () => {
    const given = held<void>();
    const sent = standInForFetch(async (s) => {
      if (sizes([s])[0] === 500) {
        await given.promise;
        throw new DOMException("signal is aborted without reason", "AbortError");
      }
      return cut(s);
    });
    const { result, rerender } = open(500);
    await wait();
    rerender({ text: TEXT, chunkSize: 600, overlap: 50 });
    await wait();
    await act(async () => { given.give(); });
    expect(result.current).toMatchObject({ loading: false, error: null, preview: { chunk_size: 600 } });
    await wait();
    expect(sizes(sent)).toEqual([500, 600]);
  });

  it("says why it was refused beside the last cut, and asks again when told to or when the sizes change", async () => {
    let refuse = false;
    const sent = standInForFetch((s) => (refuse ? refusedForNow("previews") : cut(s)));
    const { result, rerender } = open(500);
    await wait();
    refuse = true;
    rerender({ text: TEXT, chunkSize: 600, overlap: 50 });
    await wait();
    expect(result.current).toMatchObject({ loading: false, error: { status: 429, message: "Too many previews. Try again in 20 seconds." }, preview: { chunk_size: 500 } });
    await wait(10_000);
    expect(sent).toHaveLength(2); // not by itself

    refuse = false;
    act(() => result.current.retry());
    expect(result.current).toMatchObject({ loading: true, error: null });
    await wait();
    expect(result.current).toMatchObject({ loading: false, error: null, preview: { chunk_size: 600 } });
  });

  it("asks nothing for a blank text, and never shows the cut of another one", async () => {
    const sent = standInForFetch(cut);
    const { result, rerender } = open(500, 50, "  \n ");
    await wait();
    expect(sent).toHaveLength(0);
    expect(result.current).toMatchObject({ preview: null, loading: false, error: null });

    rerender({ text: TEXT, chunkSize: 500, overlap: 50 });
    await wait();
    expect(result.current.preview).not.toBeNull();
    rerender({ text: "Another text.", chunkSize: 500, overlap: 50 });
    expect(result.current).toMatchObject({ preview: null, loading: true });
    rerender({ text: "", chunkSize: 500, overlap: 50 });
    expect(result.current).toMatchObject({ preview: null, loading: false });
  });

  it("never sends an overlap the server would refuse", async () => {
    const sent = standInForFetch(cut);
    open(101, 80);
    await wait();
    expect(sent[0].body).toMatchObject({ chunk_size: 101, overlap: 50 });
  });

  it("asks nothing more once its page is left", async () => {
    const sent = standInForFetch(cut);
    const { unmount } = open(500);
    await wait(100);
    unmount();
    await wait(1000);
    expect(sent).toHaveLength(0);
  });
});
