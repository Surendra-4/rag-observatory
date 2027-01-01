import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MetricsPanel } from "@/components/dashboard/MetricsPanel";
import { isCheck, nameOf } from "@/components/dashboard/requests";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { is_admin: true } }) }));

const fetchMock = vi.fn();

/** Every address in the server's code, and the file it is in. A file may have more than one router, under any name. */
const ROUTES: Record<string, string> = Object.fromEntries(readdirSync(path.resolve(__dirname, "../../../src/api/routes")).filter((file) => file.endsWith(".py")).flatMap((file) => {
  const code = readFileSync(path.resolve(__dirname, "../../../src/api/routes", file), "utf8");
  const routers = new Map([...code.matchAll(/^(\w+) = APIRouter\(([^)]*)/gm)].map(([, name, given]) => [name, given.match(/prefix="([^"]*)"/)?.[1] ?? ""]));
  return [...code.matchAll(/^@(\w+)\.\w+\(\s*"([^"]*)"/gm)].filter(([, name]) => routers.has(name)).map(([, name, route]) => [routers.get(name) + route, file]);
}));

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

function snapshotResponse(payload: object) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("MetricsPanel", () => {
  it("renders loading state initially", () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    render(<MetricsPanel />);
    expect(screen.getByText(/Loading metrics/i)).toBeInTheDocument();
  });

  it("says what did not load, and that the page keeps trying", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: "internal_error", message: "Something went wrong on the server." }), { status: 500, headers: { "Content-Type": "application/json" } }));
    render(<MetricsPanel />);
    expect(await screen.findByText("The numbers did not load. This page keeps trying by itself.")).toBeInTheDocument();
  });

  it("renders counters and histograms when data arrives", async () => {
    fetchMock.mockResolvedValue(
      snapshotResponse({
        uptime_s: 12.5,
        counters: {
          retrievals_total: 42,
          reranker_used_total: 5,
          cache_hits_total: 10,
          chunks_ingested_total: 100,
          ingest_failures_total: 0, index_switch_total: 0, benchmark_runs_total: 0,
          stream_sessions_total: 3,
        },
        gauges: { active_streams: 1 },
        labeled_counters: {
          requests_total: [
            { endpoint: "/api/v1/search", status_code: "200", value: 42 },
            { endpoint: "/api/v1/ask", status_code: "200", value: 3 },
          ],
          expansion_strategy_usage_total: [],
          cache_ops_total: [],
          ingestions_total: [],
        },
        histograms: {
          retrieval_latency_ms: { count: 42, p50: 0.31, p95: 45.6, p99: 123.4, min: 0.2, max: 130, mean: 20 },
          ingest_latency_ms: { count: 0, p50: null, p95: null, p99: null, min: null, max: null, mean: null },
          stream_duration_ms: { count: 1, p50: 2000, p95: 2000, p99: 2000, min: 2000, max: 2000, mean: 2000 },
        },
        labeled_histograms: { request_latency_ms: [], retrieval_stage_latency_ms: [] },
        ring_buffer_sizes: { recent_traces: 42, recent_errors: 0 },
        request_id: "test-req",
      })
    );

    render(<MetricsPanel />);
    expect(await screen.findByText("Counted since it started, 12s ago. Updates every 5 seconds.")).toBeInTheDocument();
    expect(screen.getByText("Searches").nextSibling).toHaveTextContent(/^42$/);
    expect(screen.getByText("Searches with a second reading").nextSibling).toHaveTextContent("5");
    // No share of all searches: the app's own can never be answered from the cache.
    expect(screen.getByText("Searches of other programs, answered from the cache").nextSibling).toHaveTextContent(/^10$/);
    expect(screen.queryByText("Benchmarks run")).toBeNull(); // the server did not count any: see below for what it did not send

    // Times as they are printed everywhere else, and only of the minutes for which the server keeps them.
    fireEvent.click(screen.getByRole("tab", { name: "Speed" }));
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Finding passages42 times in the last 5 minutesTypical0.31 msSlow46 msSlowest 1%120 ms",
      "Adding filesNothing to time in the last 5 minutes.",
      "Answering a question1 time in the last 5 minutesTypical2 sSlow2 sSlowest 1%2 s",
    ]);
    // Told apart by their lengths: which of them is the dark one depends on the theme.
    expect(screen.getByText(/^Half of all runs/)).toHaveTextContent("the typical time (the shorter bar), and 19 in 20 within the slow one (the longer bar).");

    fireEvent.click(screen.getByRole("tab", { name: "Requests" }));
    expect(screen.getByRole("row", { name: /^Searches/ })).toHaveTextContent(/^Searches\/search42$/);
  });

  it("speaks of the timings that the server keeps", () => {
    const server = (file: string) => readFileSync(path.resolve(__dirname, "../../../src", file), "utf8");
    expect(server("observability/primitives.py")).toContain("window_s: float = 300.0,");
    for (const name of ["retrieval_latency_ms", "ingest_latency_ms", "stream_duration_ms"]) {
      expect(server("observability/registry.py")).toMatch(new RegExp(`self\\.${name} = Histogram\\("${name}", description="[^"]+"\\)`)); // no window of its own
    }
  });

  it.each([
    ["?tab=speed", "Speed"],
    ["?tab=nonsense", "Overview"],
    ["", "Overview"],
  ])("opens the tab that the address asks for, if there is one (%s: %s)", async (query, name) => {
    window.history.replaceState(null, "", `/dashboard${query}`);
    fetchMock.mockResolvedValue(snapshotResponse({ uptime_s: 1 }));
    render(<MetricsPanel />);
    expect(await screen.findByRole("tabpanel", { name })).not.toBeEmptyDOMElement();
  });

  const server = (file: string) => readFileSync(path.resolve(__dirname, "../../../src", file), "utf8");
  const requests = (...counts: Array<[endpoint: string, status_code: string, value: number]>) => counts.map(([endpoint, status_code, value]) => ({ endpoint, status_code, value }));

  it("has four numbers that agree: searches, answers that were finished, errors by where they came from, and passages", async () => {
    fetchMock.mockResolvedValue(snapshotResponse({
      uptime_s: 1, gauges: { active_streams: 1 }, counters: { retrievals_total: 9, stream_sessions_total: 9, chunks_ingested_total: 26, ingest_failures_total: 1, cache_hits_total: 0 },
      labeled_counters: {
        provider_chat_total: [{ provider: "groq", status: "success", value: 6 }, { provider: "groq", status: "failure", value: 2 }],
        provider_errors_total: [{ provider: "groq", error_type: "NoAnswerError", value: 2 }],
        requests_total: requests(["/api/v1/ask", "200", 8], ["/api/v1/ask", "500", 1], ["/api/v1/ask", "502", 4]), // a 502 is a model's error, counted already
      },
    }));
    render(<MetricsPanel />);
    const tiles = (await screen.findByText("Errors", { selector: "dt" })).parentElement!.parentElement!;
    expect([...tiles.children].map((tile) => tile.textContent)).toEqual(["Searches9", "Answers61 being written now", "Errors42 from the chat model, 1 file not read and 1 in the server", "Passages added26"]);
    expect(screen.queryByText(/cache/)).toBeNull(); // nothing came from it
    // As the server counts: any answer by how it ended, and a 500 for nothing but what broke in the server itself.
    const [whole, streamed] = server("api/routes/ask.py").split("\ndef ask(")[1].split("\ndef _stream_ask_response(");
    expect(whole).toContain('provider_chat_total.inc(provider, "success" if error is None else "failure")');
    for (const part of [whole.split("\ndef ")[0], streamed]) expect(part).toContain("_count_answer(");
    expect(server("api/errors.py").split("async def _provider_handler(")[1].split("@app.exception_handler")[0]).not.toContain("500");
  });

  it("does not say how many errors there were twice when all came from one place", async () => {
    fetchMock.mockResolvedValue(snapshotResponse({
      uptime_s: 1, counters: { ingest_failures_total: 0 },
      labeled_counters: { provider_errors_total: [{ provider: "groq", error_type: "NoAnswerError", value: 2 }], requests_total: requests(["/ask", "200", 2]) },
    }));
    render(<MetricsPanel />);
    expect((await screen.findByText("Errors", { selector: "dt" })).parentElement).toHaveTextContent(/^Errors2From the chat model$/);
  });

  it("says on the tab where no request failed that Overview counts other errors", async () => {
    fetchMock.mockResolvedValue(snapshotResponse({
      uptime_s: 1, counters: { ingest_failures_total: 0 },
      labeled_counters: { provider_errors_total: [{ provider: "groq", error_type: "NoAnswerError", value: 1 }], requests_total: requests(["/ask", "200", 2]) },
    }));
    render(<MetricsPanel />);
    expect((await screen.findByText("Errors", { selector: "dt" })).parentElement).toHaveTextContent(/^Errors1From the chat model$/);
    fireEvent.click(screen.getByRole("tab", { name: "Requests" }));
    expect(screen.getByText("2 requests. None failed.")).toBeInTheDocument();
    expect(screen.getByText(/^What the site and other programs asked/)).toHaveTextContent(
      "A request failed if the server answered it with an error, 500 or higher. An answer that the chat model broke off, or a file that could not be read, can belong to a request that did not fail: Overview counts those under Errors.",
    );
  });

  it("does not take a count that the server did not send for none", async () => {
    fetchMock.mockResolvedValue(snapshotResponse({ uptime_s: 1, counters: { retrievals_total: 9 }, labeled_counters: {} }));
    render(<MetricsPanel />);
    expect((await screen.findByText("Errors", { selector: "dt" })).nextSibling).toHaveTextContent(/^unknown$/);
    expect(screen.getByText("Answers").nextSibling).toHaveTextContent(/^unknown$/);
    fireEvent.click(screen.getByRole("tab", { name: "Requests" }));
    expect(screen.getByText("The server did not send its count of requests.")).toBeInTheDocument();
  });

  describe("the requests", () => {
    const open = async (...counts: Parameters<typeof requests>) => {
      window.history.replaceState(null, "", "/dashboard?tab=requests");
      fetchMock.mockResolvedValue(snapshotResponse({ uptime_s: 1, labeled_counters: { requests_total: requests(...counts) } }));
      render(<MetricsPanel />);
      await screen.findByText(/^What the site and other programs asked/);
    };
    const lines = () => screen.getAllByRole("row").slice(1).map((row) => row.textContent);

    it("are counted without the checks that went well, failures first", async () => {
      await open(
        ["/health", "200", 140], ["/api/v1/status", "200", 116], ["/status", "503", 2], ["/api/v1/metrics/snapshot", "200", 12],
        ["/documents", "200", 93], ["/auth/login", "401", 1], ["/api/v1/ask", "200", 12], ["/api/v1/ask", "500", 1],
        ["/wp-login.php", "404", 3], ["/.env", "404", 2],
      );
      expect(screen.getByText("114 requests. 3 failed, 6 were refused.")).toBeInTheDocument();
      expect(lines()).toEqual([
        "Checks of the serverFailed, 503/status2", "QuestionsFailed, 500/ask1",
        "Addresses that do not existRefused, 404/wp-login.php5", "Sign-insRefused, 401/auth/login1",
        "The list of files/documents93", "Questions/ask12",
      ]);
    });

    it("are said to be refused where none failed", async () => {
      await open(["/documents", "200", 9], ["/documents/{doc_id}", "404", 1]);
      expect(screen.getByText("10 requests. None failed, 1 was refused.")).toBeInTheDocument();
      expect(lines()[0]).toBe("One fileRefused, 404/documents/{doc_id}1"); // an address that is there, though the file is not
    });

    it("show ten kinds, and the rest when asked", async () => {
      await open(...Object.keys(ROUTES).filter((address) => !isCheck(address)).slice(0, 14).map((address, i): [string, string, number] => [address, "200", 100 - i]));
      expect(lines()).toHaveLength(10);
      expect(screen.getByText(/requests\. None failed\.$/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Show all 14" }));
      expect(lines()).toHaveLength(14);
      expect(screen.queryByRole("button", { name: /^Show all/ })).toBeNull();
    });

    it("have a plain name for every address that the server has", () => {
      expect(Object.keys(ROUTES).length).toBeGreaterThan(50);
      // On a second router of its file: the reading above has to see those too.
      expect(Object.keys(ROUTES)).toContain("/newsletter/stop");
      expect(Object.keys(ROUTES).filter((address) => !nameOf(address) && !isCheck(address))).toEqual([]);
    });
  });

  it("renders an error box on failed fetch", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ code: "server_error", message: "boom" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      )
    );
    render(<MetricsPanel />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});
