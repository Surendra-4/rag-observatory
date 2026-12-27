import { ApiError } from "./errors";
import { dropRefusedToken, getToken } from "@/lib/auth/token";

const DEFAULT_BASE_URL = "http://localhost:8000";

/** Responses that come from the host rather than the app, so carry no message. */
const PLATFORM_ERRORS: Record<number, string> = {
  413: "That upload is too large for this server.",
  429: "Too many requests came at once. Wait a minute, then try again.",
  504: "The server took too long. Try again with less text at once.",
};
/** The same without a line of its own: the name of a status, "Bad Gateway", helps nobody, and over HTTP/2 there is not even that. */
const hostSays = (status: number): string =>
  PLATFORM_ERRORS[status] ?? (status >= 500 ? "The server could not answer right now. Try again in a minute." : `The server did not take the request (status ${status}). Reload the page and try again.`);

/** Said when the connection fails. The browser's own words for it ("Failed to fetch") help nobody. */
export const UNREACHABLE = "The server could not be reached. Check your connection and try again.";

/**
 * Resolve the API base URL.
 *
 * Order of precedence:
 * 1. Runtime override stored in localStorage (lets the Vercel/hosted
 *    deployment let users point at their own backend without rebuild).
 * 2. Build-time `NEXT_PUBLIC_API_BASE_URL`. `/` means "this site": the backend
 *    is served from the same address, as on Vercel.
 * 3. Default `http://localhost:8000`.
 */
export function resolveBaseUrl(): string {
  // Inlined at build time, so it must be spelled out exactly like this.
  const envUrl = process.env.NEXT_PUBLIC_API_BASE_URL;
  if (typeof window !== "undefined") {
    try {
      const override = window.localStorage.getItem("rag_api_base_url");
      if (override) return stripTrailingSlash(override);
    } catch {
      // localStorage can throw in private-browsing/test contexts — ignore.
    }
  }
  return stripTrailingSlash(envUrl || DEFAULT_BASE_URL);
}

function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

/**
 * Headers added to every backend request, shared by `apiFetch` and the
 * streaming `fetch` paths so they behave identically:
 *  - the bearer token, when the user is signed in;
 *  - `ngrok-skip-browser-warning` when the backend is an ngrok free tunnel, so
 *    ngrok serves the real JSON/SSE response instead of its HTML interstitial.
 *    The header is harmless against any other backend (it's simply ignored).
 */
export function defaultHeaders(baseUrl: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (typeof window !== "undefined") {
    const token = getToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;
  }
  if (baseUrl.includes("ngrok")) headers["ngrok-skip-browser-warning"] = "true";
  return headers;
}

export interface ApiRequestInit {
  method?: string;
  body?: unknown; // JSON-serializable
  headers?: Record<string, string>;
  signal?: AbortSignal;
  // When true, returns the raw Response so callers can stream the body
  // themselves (used by SSE). When false (default), parses JSON.
  rawResponse?: boolean;
  // When true, expects multipart form-data; `body` is sent as-is and the
  // browser sets the boundary automatically.
  formData?: boolean;
  // When set, `body` is raw bytes (a Blob) sent as-is with this Content-Type.
  contentType?: string;
}

/** An answer that never came, or not whole. `cause` is what the browser said of it, which goes to the console: a person is told in plain words. */
function noAnswer(message: string, cause: unknown, signal?: AbortSignal): ApiError {
  const error = new ApiError({ status: 0, code: "network_error", message });
  error.cause = cause;
  if (!signal?.aborted) console.warn(message, cause); // else someone called it off, which is no failure
  return error;
}

/**
 * Thin fetch wrapper that:
 * - prepends the base URL
 * - JSON-encodes the body (unless `formData` or `contentType` is set)
 * - normalizes errors into `ApiError`, an answer that broke off on its way included
 * - propagates `X-Request-ID` when the caller provides one
 */
export async function apiFetch<T = unknown>(
  path: string,
  init: ApiRequestInit = {}
): Promise<T> {
  const base = resolveBaseUrl();
  const url = `${base}${path.startsWith("/") ? "" : "/"}${path}`;

  // Base headers (bearer token + ngrok skip) first, so an explicit caller
  // header always wins.
  const headers: Record<string, string> = { ...defaultHeaders(base), ...init.headers };

  let body: BodyInit | undefined;

  if (init.body !== undefined) {
    if (init.formData) {
      body = init.body as BodyInit;
    } else if (init.contentType) {
      headers["Content-Type"] = init.contentType;
      body = init.body as BodyInit;
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(init.body);
    }
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? "GET",
      headers,
      body,
      signal: init.signal,
    });
  } catch (cause) {
    throw noAnswer(UNREACHABLE, cause, init.signal);
  }

  if (!res.ok) {
    const refusal = await refusalOf(res);
    // An expired/invalid token → drop it so the app falls back to the login gate.
    if (res.status === 401 && !init.rawResponse && typeof window !== "undefined") dropRefusedToken(headers["Authorization"]);
    throw refusal;
  }

  if (init.rawResponse) return res as unknown as T;

  // 204 — no body to parse.
  if (res.status === 204) return undefined as unknown as T;

  return bodyOf<T>(res, init.signal);
}

/** What a good answer says. One that broke off on its way is no answer, whatever its status was. */
export async function bodyOf<T>(res: Response, signal?: AbortSignal): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch (cause) {
    throw noAnswer("The connection broke before everything arrived. Check it, then try again.", cause, signal);
  }
}

/** Why a request was refused, in the server's own words where it sent any. */
export async function refusalOf(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return new ApiError({
    status: res.status,
    code: typeof body?.code === "string" ? body.code : `http_${res.status}`,
    message: typeof body?.message === "string" ? body.message : hostSays(res.status),
    requestId: res.headers.get("X-Request-ID"),
    details: (body?.details as Record<string, unknown> | undefined) ?? null,
  });
}
