import { readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth/token";
import { codeIn } from "../setup/appCode";
import { standInForFetch, type Sent } from "./studyServer";

let sent: Sent[];
let inits: RequestInit[];
let lib: typeof import("@/lib/pageErrors");

const at = (address: string) => window.history.replaceState(null, "", address);
const named = (name: string, more: object = {}) => Object.assign(new Error("quince"), { name, ...more });

beforeEach(async () => {
  vi.resetModules(); // what was told is forgotten
  vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://site.example");
  sent = standInForFetch(() => new Response(null, { status: 204 }));
  const { fetch } = globalThis;
  inits = [];
  vi.stubGlobal("fetch", (address: string, init: RequestInit) => {
    inits.push(init);
    return fetch(address, { ...init, headers: Object.fromEntries(init.headers as Headers) });
  });
  lib = await import("@/lib/pageErrors");
});
afterEach(() => {
  setToken(null);
  at("/");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** A list of the server's, as src/failures.py has it. */
const ofTheServer = (name: string): string[] =>
  Array.from(codeIn("../src").match(new RegExp(`^${name} = \\(\\n([\\s\\S]*?)^\\)`, "m"))![1].matchAll(/"([^"]+)"/g), ([, word]) => word);

it("has the words that the server takes, and no others", () => {
  expect([...lib.PAGES, "elsewhere"]).toEqual(ofTheServer("SITE_PAGES"));
  expect(lib.PAGE_ERRORS).toEqual(ofTheServer("PAGE_ERRORS"));
});

it("knows every page of the app by its pattern, and says of no address what is in it", () => {
  const pages = readdirSync(path.resolve(__dirname, "../../src/app"), { recursive: true, encoding: "utf8" })
    .filter((file) => /(^|\/)page\.tsx$/.test(file) && !file.startsWith("kit")).map((file) => `/${file.replace(/\/?page\.tsx$/, "")}`);
  expect(pages.length).toBeGreaterThan(20);
  expect(pages.filter((page) => !lib.PAGES.includes(page))).toEqual([]);
  for (const page of pages) expect(lib.pageAt(page.replace(/\[\w+\]/g, "Lease of Ann.pdf"))).toBe(page);
  expect(["/files/a/b", "/filesy", "/lease-of-ann", "/files/", "/files/[id]/x"].map(lib.pageAt)).toEqual(Array(5).fill("elsewhere"));
});

it("takes the name of an error from its list, and nothing else of it", () => {
  expect([
    named("TypeError"), named("Lease of Ann"), named("Error", { digest: "1234" }), "quince", null, undefined, { name: 7 }, new RangeError("quince"),
  ].map(lib.kindOfError)).toEqual(["TypeError", "Error", "OnTheServer", "Error", "Error", "Error", "Error", "RangeError"]);
});

it("tells which page, what kind of error and which version, without the sign-in, the address or the text", () => {
  setToken("someone’s");
  vi.stubEnv("NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA", "0123456789abcdef");
  at("/files/lease-of-ann.pdf?what=quince#quince");
  lib.tellOfPageError(named("TypeError"));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ method: "POST", path: "/api/v1/page-errors", body: { page: "/files/[id]", kind: "TypeError", version: "0123456789abcdef" } });
  expect(Object.keys(sent[0].body as object)).toHaveLength(3);
  expect([...(inits[0].headers as Headers)].map(([name, value]) => [name.toLowerCase(), value])).toEqual([["content-type", "application/json"]]);
  expect(inits[0]).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", keepalive: true });
  expect(JSON.stringify([sent, inits])).not.toMatch(/quince|lease|someone/);
});

it("tells the same thing once, however often somebody tries again", () => {
  at("/ask");
  for (const error of [named("TypeError"), named("TypeError"), named("RangeError"), named("TypeError")]) lib.tellOfPageError(error);
  at("/files");
  lib.tellOfPageError(named("TypeError"));
  expect(sent.map(({ body }) => body)).toEqual([{ page: "/ask", kind: "TypeError" }, { page: "/ask", kind: "RangeError" }, { page: "/files", kind: "TypeError" }]);
});

it("does no harm where the server cannot be asked", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
  lib.tellOfPageError(named("TypeError"));
  vi.stubGlobal("fetch", () => { throw new Error("blocked"); });
  lib.tellOfPageError(named("RangeError"));
  await Promise.resolve();
});
