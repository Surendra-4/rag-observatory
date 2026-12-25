import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDocumentPassages } from "@/lib/hooks/useDocumentPassages";
import { held, refusedForNow, standInForFetch, type Sent } from "./studyServer";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useDocumentPassages", () => {
  /** What the browser would say of the element after the last passage: the test decides whether it is in sight. */
  let inSight = false;
  let watched: Array<() => void> = [];
  beforeEach(() => {
    inSight = false;
    watched = [];
    drawn.clear();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private tell: (seen: Array<{ isIntersecting: boolean }>) => void) {}
      private look = () => this.tell([{ isIntersecting: inSight }]);
      observe() { watched.push(this.look); this.look(); }
      disconnect() { watched = watched.filter((w) => w !== this.look); }
    });
  });
  const scrollTo = async (seen: boolean) => {
    inSight = seen;
    await act(async () => { for (const look of [...watched]) look(); });
  };

  const TOTAL = 120;
  function page(s: Sent, total = TOTAL) {
    const [offset, limit] = [Number(s.query.get("offset")), Number(s.query.get("limit"))];
    const id = s.path.split("/").at(-2)!;
    const passages = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => (
      { chunk_id: `${id}:${offset + i}`, chunk_index: offset + i, page_number: null, text: `Passage ${offset + i}`, chars: 10 }));
    return { doc_id: id, document_name: `${id}.pdf`, total, offset, passages };
  }

  let list: ReturnType<typeof useDocumentPassages>;
  /** Whose passages were ever drawn under which file, first of all renders included. */
  const drawn = new Set<string>();
  function List({ id }: { id: string | null }) {
    list = useDocumentPassages(id);
    for (const p of list.passages) drawn.add(`${id} shows ${p.chunk_id.split(":")[0]}`);
    return <>{list.passages.map((p) => <p key={p.chunk_id}>{p.text}</p>)}{list.more && <div ref={list.endRef} data-testid="end" />}</>;
  }
  const indexes = () => list.passages.map((p) => p.chunk_index);
  const upTo = (n: number) => Array.from({ length: n }, (_, i) => i);

  it("reads the next page only as the end of the list comes near", async () => {
    const sent = standInForFetch((s) => page(s));
    render(<List id="lease" />);
    expect(list).toMatchObject({ loading: true, passages: [], total: null, more: true });
    await waitFor(() => expect(indexes()).toEqual(upTo(50)));
    expect(list).toMatchObject({ name: "lease.pdf", total: 120, more: true, loading: false });
    await act(async () => {});
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: "GET", path: "/api/v1/documents/lease/passages" });

    await scrollTo(true);
    // Still in sight after the second page, so the third is read too; then there is no more.
    await waitFor(() => expect(indexes()).toEqual(upTo(120)));
    expect(sent.map((s) => s.query.get("offset"))).toEqual(["0", "50", "100"]);
    expect(list.more).toBe(false);
    expect(screen.queryByTestId("end")).toBeNull();
  });

  it("reads one page at a time, however often it is asked", async () => {
    const second = held<void>();
    const sent = standInForFetch(async (s) => { if (s.query.get("offset") === "50") await second.promise; return page(s); });
    render(<List id="lease" />);
    await waitFor(() => expect(indexes()).toHaveLength(50));
    await act(async () => { list.loadMore(); list.loadMore(); });
    act(() => list.loadMore());
    expect(sent).toHaveLength(2);
    await act(async () => { second.give(); });
    expect(indexes()).toEqual(upTo(100));
  });

  it("says why a page failed, does not ask again by itself, and goes on from there when told to", async () => {
    let down = true;
    const sent = standInForFetch((s) => (s.query.get("offset") === "50" && down ? refusedForNow("requests") : page(s)));
    render(<List id="lease" />);
    await waitFor(() => expect(indexes()).toHaveLength(50));
    await scrollTo(true);
    await waitFor(() => expect(list.error).toMatchObject({ status: 429, message: "Too many requests. Try again in 20 seconds." }));
    await scrollTo(true);
    expect(sent).toHaveLength(2);
    expect(indexes()).toEqual(upTo(50)); // what was read stays

    down = false;
    inSight = false;
    await act(async () => { list.loadMore(); });
    expect(list.error).toBeNull();
    expect(indexes()).toEqual(upTo(100));
  });

  it("starts afresh for another file, and drops the page still on its way for the one before", async () => {
    const late = held<void>();
    const sent = standInForFetch(async (s) => { if (s.path.includes("/lease/") && s.query.get("offset") === "50") await late.promise; return page(s, 60); });
    const { rerender } = render(<List id="lease" />);
    await waitFor(() => expect(indexes()).toHaveLength(50));
    await act(async () => { list.loadMore(); });
    rerender(<List id="pets" />);
    expect(list).toMatchObject({ passages: [], total: null, name: null, loading: true });
    expect(sent[1].signal!.aborted).toBe(true);
    await waitFor(() => expect(list.name).toBe("pets.pdf"));
    await act(async () => { late.give(); });
    expect(list.passages).toHaveLength(50);
    expect([...drawn]).toEqual(["lease shows lease", "pets shows pets"]);
  });

  it("comes to an end when the server says there is more but sends nothing", async () => {
    const sent = standInForFetch((s) => ({ ...page(s, 50), total: 80 }));
    render(<List id="lease" />);
    await waitFor(() => expect(indexes()).toHaveLength(50));
    await scrollTo(true);
    await waitFor(() => expect(list.more).toBe(false));
    expect(list.total).toBe(50);
    expect(sent).toHaveLength(2);
  });

  it("has nothing to read without a file", async () => {
    const sent = standInForFetch((s) => page(s));
    render(<List id={null} />);
    await scrollTo(true);
    act(() => list.loadMore());
    expect(sent).toHaveLength(0);
    expect(list).toMatchObject({ loading: false, more: false, passages: [] });
  });
});
