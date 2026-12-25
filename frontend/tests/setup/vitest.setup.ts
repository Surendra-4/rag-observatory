import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll } from "vitest";
import { cleanup, configure } from "@testing-library/react";

// How long `waitFor` and `findBy…` wait for something at most. The usual second is too short for a part of a page that is
// loaded when it is asked for (the map, the index lab) or for a real index, on a busy machine: alone, the map's code takes three.
configure({ asyncUtilTimeout: 20_000 });

afterEach(() => {
  cleanup();
});

beforeAll(() => {
  // happy-dom provides AbortController but be defensive for older versions.
  if (typeof globalThis.AbortController === "undefined") {
    // @ts-expect-error: polyfill assignment
    globalThis.AbortController = class {
      signal = { aborted: false };
      abort() {
        this.signal.aborted = true;
      }
    };
  }

  // happy-dom's localStorage shim is sometimes a read-only stub; ensure
  // it's a functional in-memory implementation that tests can drive.
  const memory = new Map<string, string>();
  const storage = {
    getItem: (k: string) => (memory.has(k) ? memory.get(k)! : null),
    setItem: (k: string, v: string) => {
      memory.set(k, String(v));
    },
    removeItem: (k: string) => {
      memory.delete(k);
    },
    clear: () => memory.clear(),
    key: (i: number) => Array.from(memory.keys())[i] ?? null,
    get length() {
      return memory.size;
    },
  };
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: storage,
  });
});
