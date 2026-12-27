import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch, resolveBaseUrl } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getToken, setToken } from "@/lib/auth/token";

describe("resolveBaseUrl", () => {
  beforeEach(() => {
    try {
      window.localStorage.clear();
    } catch {
      /* ignore */
    }
  });

  it("falls back to default when no overrides", () => {
    expect(resolveBaseUrl()).toBe("http://localhost:8000");
  });

  it("uses localStorage override when present", () => {
    window.localStorage.setItem("rag_api_base_url", "https://my-backend.example.com/");
    expect(resolveBaseUrl()).toBe("https://my-backend.example.com");
  });

  it("treats / as a backend on the same site", () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/");
    expect(resolveBaseUrl()).toBe("");
    vi.unstubAllEnvs();
  });
});

describe("apiFetch", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockResponse(opts: {
    status?: number;
    body?: unknown;
    headers?: Record<string, string>;
  }) {
    const status = opts.status ?? 200;
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    return new Response(body, {
      status,
      headers: { "Content-Type": "application/json", ...(opts.headers ?? {}) },
    });
  }

  it("forgets the token on a 401, but only the one the request carried", async () => {
    const refused = () => mockResponse({ status: 401, body: { code: "unauthorized", message: "Authentication required" } });
    setToken("old-token");
    let answer!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { answer = resolve; }));
    const sentBefore = apiFetch("/api/v1/status");
    setToken("new-token"); // the password was changed while that request was on its way
    answer(refused());
    await expect(sentBefore).rejects.toBeInstanceOf(ApiError);
    expect(getToken()).toBe("new-token");

    fetchMock.mockImplementation(async () => refused());
    await expect(apiFetch("/api/v1/status")).rejects.toBeInstanceOf(ApiError);
    expect(getToken()).toBeNull();
  });

  it("explains errors that come from the host, not the app", async () => {
    fetchMock.mockResolvedValue(new Response("FUNCTION_PAYLOAD_TOO_LARGE", { status: 413 }));
    await expect(apiFetch("/api/v1/ingest/files")).rejects.toMatchObject({
      message: "That upload is too large for this server.",
    });
  });

  it("says what to do where the host has only a page or the name of a status for it", async () => {
    for (const [status, says] of [
      [500, "The server could not answer right now. Try again in a minute."], [502, "The server could not answer right now. Try again in a minute."],
      [503, "The server could not answer right now. Try again in a minute."], [429, "Too many requests came at once. Wait a minute, then try again."],
      [404, "The server did not take the request (status 404). Reload the page and try again."],
    ] as const) {
      fetchMock.mockResolvedValue(new Response("<h1>Service Unavailable</h1>", { status, statusText: "Service Unavailable" }));
      await expect(apiFetch("/api/v1/documents")).rejects.toMatchObject({ status, code: `http_${status}`, message: says });
    }
  });

  it("returns parsed JSON on success", async () => {
    fetchMock.mockResolvedValue(mockResponse({ body: { answer: "hi" } }));
    const res = await apiFetch<{ answer: string }>("/api/v1/x");
    expect(res).toEqual({ answer: "hi" });
  });

  it("constructs URL from base + path", async () => {
    fetchMock.mockResolvedValue(mockResponse({ body: {} }));
    window.localStorage.setItem("rag_api_base_url", "http://example.test");
    await apiFetch("/api/v1/x");
    window.localStorage.removeItem("rag_api_base_url");
    const [calledUrl] = fetchMock.mock.calls[0];
    expect(calledUrl).toBe("http://example.test/api/v1/x");
  });

  it("JSON-encodes body and sets Content-Type", async () => {
    fetchMock.mockResolvedValue(mockResponse({ body: {} }));
    await apiFetch("/api/v1/x", { method: "POST", body: { q: "hello" } });
    const init = fetchMock.mock.calls[0][1];
    expect(init.body).toBe(JSON.stringify({ q: "hello" }));
    expect(init.headers["Content-Type"]).toBe("application/json");
  });

  it("does not JSON-encode FormData bodies", async () => {
    fetchMock.mockResolvedValue(mockResponse({ body: {} }));
    const fd = new FormData();
    fd.append("k", "v");
    await apiFetch("/api/v1/x", { method: "POST", body: fd, formData: true });
    const init = fetchMock.mock.calls[0][1];
    expect(init.body).toBe(fd);
    // Browser sets multipart boundary; we must NOT set Content-Type manually.
    expect(init.headers["Content-Type"]).toBeUndefined();
  });

  it("sends raw bytes as-is with the given Content-Type", async () => {
    fetchMock.mockResolvedValue(mockResponse({ body: {} }));
    const bytes = new Blob(["abc"]);
    await apiFetch("/api/v1/x", { method: "PUT", body: bytes, contentType: "application/octet-stream" });
    const init = fetchMock.mock.calls[0][1];
    expect(init.body).toBe(bytes);
    expect(init.headers["Content-Type"]).toBe("application/octet-stream");
  });

  it("throws structured ApiError on non-OK response", async () => {
    fetchMock.mockResolvedValue(
      mockResponse({
        status: 422,
        body: { code: "validation_error", message: "bad input", details: { field: "x" } },
        headers: { "X-Request-ID": "req-123" },
      })
    );
    await expect(apiFetch("/api/v1/x")).rejects.toMatchObject({
      name: "ApiError",
      status: 422,
      code: "validation_error",
      message: "bad input",
      requestId: "req-123",
    });
  });

  it("falls back to http_<status> when the body has no code", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 500 }));
    await expect(apiFetch("/api/v1/x")).rejects.toMatchObject({
      status: 500,
      code: "http_500",
    });
  });

  it("translates network failures into ApiError(network_error)", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(apiFetch("/api/v1/x")).rejects.toMatchObject({
      status: 0,
      code: "network_error",
      message: "The server could not be reached. Check your connection and try again.",
    });
  });

  it("returns the raw Response when rawResponse=true", async () => {
    fetchMock.mockResolvedValue(mockResponse({ body: { ok: true } }));
    const res = await apiFetch<Response>("/api/v1/x", { rawResponse: true });
    expect(res).toBeInstanceOf(Response);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("takes a good answer that broke off on its way for no answer at all", async () => {
    for (const cut of ['{"documents": [{"doc_id": "a', ""]) {
      fetchMock.mockResolvedValue(new Response(cut, { status: 200 }));
      await expect(apiFetch("/api/v1/x")).rejects.toMatchObject({
        name: "ApiError", status: 0, code: "network_error", unanswered: true,
        message: "The connection broke before everything arrived. Check it, then try again.",
      });
    }
  });

  it("returns undefined for 204 No Content", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const res = await apiFetch<void>("/api/v1/x");
    expect(res).toBeUndefined();
  });
});

describe("ApiError", () => {
  it("is an Error subclass", () => {
    const e = new ApiError({ status: 400, message: "no" });
    expect(e instanceof Error).toBe(true);
    expect(e instanceof ApiError).toBe(true);
  });

  it("defaults code/requestId/details when omitted", () => {
    const e = new ApiError({ status: 500, message: "boom" });
    expect(e.code).toBe("unknown");
    expect(e.requestId).toBeNull();
    expect(e.details).toBeNull();
  });
});
