import { defaultHeaders, refusalOf, resolveBaseUrl } from "./client";
import { ApiError } from "./errors";
import { fieldsOf, parseSseStream } from "./sse";
import { dropRefusedToken } from "@/lib/auth/token";
import type { AskRequest, AskSseEvent } from "./types";

/**
 * Streaming ask — yields one event at a time.
 *
 * Connection lifecycle:
 *   sources → token* → done   (success)
 *   sources? → error → done?  (failure)
 *
 * The caller decides what to do with each event (typically: render sources
 * up front, append tokens as they arrive, finalize on done).
 */
export async function* streamAsk(
  req: AskRequest,
  signal?: AbortSignal
): AsyncGenerator<AskSseEvent> {
  try {
    yield* eventsOf(req, signal);
  } catch (cause) {
    // A person is told in plain words that the connection failed. What the browser said of it goes here.
    if (!(cause instanceof ApiError) && !signal?.aborted) console.warn("The answer did not come, or broke off on its way:", cause);
    throw cause;
  }
}

async function* eventsOf(req: AskRequest, signal: AbortSignal | undefined): AsyncGenerator<AskSseEvent> {
  const base = resolveBaseUrl();
  const url = `${base}/api/v1/ask`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    // Bearer token + ngrok header, same as apiFetch.
    ...defaultHeaders(base),
  };
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify({ ...req, stream: true }), signal });

  if (!res.ok || !res.body) {
    const refusal = await refusalOf(res);
    // Only the token this request carried, as in apiFetch.
    if (res.status === 401 && typeof window !== "undefined") dropRefusedToken(headers["Authorization"]);
    throw refusal;
  }

  for await (const evt of parseSseStream(res.body)) {
    // One that cannot be read is left out, and does not end the answer: `done` brings all its words
    // once more, and an answer without a `done` is shown as cut off.
    const parsed = fieldsOf(evt);
    if (!parsed) continue;
    // Coerce into the discriminated union. The event name from the SSE
    // header is authoritative; the payload provides the rest.
    switch (evt.event) {
      case "sources":
      case "steps":
      case "waiting":
      case "done":
      case "error":
        yield { type: evt.event, ...parsed } as AskSseEvent;
        break;
      case "token":
        if (typeof parsed.token === "string") yield { type: "token", token: parsed.token };
        else console.error("A piece of the answer came without its words, and was left out.");
        break;
      default:
        // A newer server may say more than this page knows of.
        console.warn(`The answer brought an event this page does not know: “${evt.event}”.`);
    }
  }
}

