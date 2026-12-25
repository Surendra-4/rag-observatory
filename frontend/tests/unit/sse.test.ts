import { describe, expect, it, vi } from "vitest";
import { fieldsOf, parseEventBlock, parseSseStream } from "@/lib/api/sse";

function bytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(bytes(c));
      controller.close();
    },
  });
}

describe("parseEventBlock", () => {
  it("parses event + data", () => {
    expect(parseEventBlock("event: token\ndata: hi")).toEqual({
      event: "token",
      data: "hi",
    });
  });

  it("handles multi-line data", () => {
    expect(parseEventBlock("event: msg\ndata: line1\ndata: line2")).toEqual({
      event: "msg",
      data: "line1\nline2",
    });
  });

  it("strips a single leading space after the colon", () => {
    expect(parseEventBlock("data: hello")).toEqual({
      event: "",
      data: "hello",
    });
    expect(parseEventBlock("data:no-space")).toEqual({
      event: "",
      data: "no-space",
    });
  });

  it("ignores comment lines starting with :", () => {
    expect(parseEventBlock(":heartbeat\nevent: ping\ndata: 1")).toEqual({
      event: "ping",
      data: "1",
    });
  });

  it("returns null for empty blocks", () => {
    expect(parseEventBlock("")).toBeNull();
    expect(parseEventBlock(":comment-only")).toBeNull();
  });
});

describe("parseSseStream", () => {
  it("yields events split by \\n\\n", async () => {
    const stream = streamOf([
      "event: sources\ndata: {\"x\":1}\n\nevent: token\ndata: {\"token\":\"hi\"}\n\n",
    ]);
    const out = [];
    for await (const evt of parseSseStream(stream)) out.push(evt);
    expect(out).toEqual([
      { event: "sources", data: '{"x":1}' },
      { event: "token", data: '{"token":"hi"}' },
    ]);
  });

  it("handles events split across chunks", async () => {
    const stream = streamOf([
      "event: token\n",
      "data: hello",
      "\n\nevent: done\ndata: {}\n\n",
    ]);
    const out = [];
    for await (const evt of parseSseStream(stream)) out.push(evt);
    expect(out).toEqual([
      { event: "token", data: "hello" },
      { event: "done", data: "{}" },
    ]);
  });

  it("flushes a trailing block without final delimiter", async () => {
    const stream = streamOf(["event: x\ndata: y"]);
    const out = [];
    for await (const evt of parseSseStream(stream)) out.push(evt);
    expect(out).toEqual([{ event: "x", data: "y" }]);
  });

  it("ignores stray comment-only blocks", async () => {
    const stream = streamOf([":heartbeat\n\nevent: x\ndata: y\n\n"]);
    const out = [];
    for await (const evt of parseSseStream(stream)) out.push(evt);
    expect(out).toEqual([{ event: "x", data: "y" }]);
  });
});

describe("fieldsOf", () => {
  it("has the fields of an event, and says in the console when there are none to be read", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(fieldsOf({ event: "token", data: '{"token":"hi"}' })).toEqual({ token: "hi" });
    expect(said).not.toHaveBeenCalled();
    expect(fieldsOf({ event: "token", data: '{"token":"h' })).toBeNull();
    expect(said).toHaveBeenLastCalledWith("The event “token” of a stream could not be read (11 characters).", expect.any(SyntaxError));
    expect(fieldsOf({ event: "done", data: "3" })).toBeNull();
    expect(said).toHaveBeenLastCalledWith("The event “done” of a stream brought no fields.");
    said.mockRestore();
  });
});
