import { describe, expect, it } from "vitest";
import { LAND_IN_ASK } from "@/lib/landing";

interface Arrival {
  pathname?: string;
  hash?: string;
  signedIn?: boolean;
  /** How the browser says it came to the page; null: it does not say. */
  how?: "navigate" | "reload" | "back_forward" | null;
  referrer?: string;
}

/** Runs the line as a page does before its first paint, in the browser described. Gives where it was sent on to, or null. */
function lands({ pathname = "/", hash = "", signedIn = true, how = "navigate", referrer = "" }: Arrival = {}): string | null {
  let sent: string | null = null;
  const location = { origin: "https://site.example", pathname, hash, replace: (to: string) => { sent = to; } };
  const localStorage = { getItem: (name: string) => (signedIn && name === "rag_access_token" ? "yes" : null) };
  const performance = { getEntriesByType: () => (how === null ? [] : [{ type: how }]) };
  new Function("location", "localStorage", "performance", "document", LAND_IN_ASK)(location, localStorage, performance, { referrer });
  return sent;
}

describe("where someone who is signed in lands", () => {
  it("in Ask, when they come to the site's address from elsewhere", () => {
    expect(lands()).toBe("/ask");
    expect(lands({ referrer: "https://another.example/page" })).toBe("/ask");
    expect(lands({ how: null })).toBe("/ask");
  });

  it("on the home page, when the name at the top or another link of this site brought them", () => {
    expect(lands({ referrer: "https://site.example/ask" })).toBeNull();
    expect(lands({ referrer: "https://site.example/" })).toBeNull();
  });

  it("on the home page still after a reload, and on the way back", () => {
    expect(lands({ how: "reload" })).toBeNull();
    expect(lands({ how: "back_forward" })).toBeNull();
  });

  it("where they asked to be: another page, or a place on the home page", () => {
    expect(lands({ pathname: "/findings" })).toBeNull();
    expect(lands({ hash: "#example" })).toBeNull();
  });

  it("a site whose address only begins like this one counts as elsewhere", () => {
    expect(lands({ referrer: "https://site.example.other.example/" })).toBe("/ask");
  });
});

it("a visitor stays on the home page", () => {
  expect(lands({ signedIn: false })).toBeNull();
});
