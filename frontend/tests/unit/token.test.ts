import { afterEach, describe, expect, it, vi } from "vitest";
import { dropRefusedToken, getToken, onAccountChange, onTokenChange, setToken, tokenAccount, tokenRanOut } from "@/lib/auth/token";

const KEY = "rag_access_token";

/** What this tab hears when another tab of the same site writes the token. */
function anotherTabStores(value: string | null, key: string | null = KEY) {
  if (key !== null) {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  }
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
}

describe("the token across tabs", () => {
  afterEach(() => setToken(null));

  it("uses the token another tab stored, so a password change there is not undone here", () => {
    setToken("old-token");
    const heard = vi.fn();
    const stop = onTokenChange(heard);
    anotherTabStores("new-token");
    expect(getToken()).toBe("new-token");
    expect(heard).toHaveBeenLastCalledWith("new-token", true, "old-token");
    stop();
  });

  it("is signed out when another tab signs out, or clears the browser's storage", () => {
    const heard = vi.fn();
    const stop = onTokenChange(heard);
    setToken("old-token");
    anotherTabStores(null);
    expect(getToken()).toBeNull();
    expect(heard).toHaveBeenLastCalledWith(null, true, "old-token");

    setToken("old-token");
    window.localStorage.clear();
    anotherTabStores(null, null);
    expect(getToken()).toBeNull();
    stop();
  });

  it("tells its own changes from another tab's, and ignores other keys", () => {
    const heard = vi.fn();
    const stop = onTokenChange(heard);
    setToken("mine");
    expect(heard).toHaveBeenLastCalledWith("mine", false, null);
    anotherTabStores("dark", "rag_theme");
    expect(getToken()).toBe("mine");
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe("what a token says about itself", () => {
  const part = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const made = (claims: object) => `${part({ alg: "HS256" })}.${part(claims)}.sig`;

  it("names its account and whether it has run out, and says nothing for text that is not a token", () => {
    const now = Date.now();
    expect(tokenAccount(made({ sub: "user-1", exp: 1 }))).toBe("user-1");
    expect(tokenRanOut(made({ sub: "u", exp: Math.floor(now / 1000) - 5 }), now)).toBe(true);
    expect(tokenRanOut(made({ sub: "u", exp: Math.floor(now / 1000) + 5 }), now)).toBe(false);
    for (const odd of [null, "", "old-token", "a.b.c", made({ sub: 7 })]) {
      expect(tokenAccount(odd)).toBeNull();
      expect(tokenRanOut(odd)).toBe(false);
    }
  });

  it("tells when nothing of the account before may stay: at a sign-out and for someone else, and not when a sign-in is renewed", () => {
    setToken(null);
    const heard = vi.fn();
    const stop = onAccountChange(heard);
    setToken(made({ sub: "user-1", exp: 1 }));
    expect(heard).toHaveBeenCalledTimes(1); // it was nobody's before
    setToken(made({ sub: "user-1", exp: 2 }));
    expect(heard).toHaveBeenCalledTimes(1);
    setToken(made({ sub: "user-2", exp: 2 }));
    expect(heard).toHaveBeenCalledTimes(2);
    setToken(null);
    expect(heard).toHaveBeenCalledTimes(3);
    stop();
    setToken(made({ sub: "user-1", exp: 1 }));
    expect(heard).toHaveBeenCalledTimes(3);
    setToken(null);
  });

  it("drops a refused token only if it is still the one that was sent", () => {
    setToken("newer");
    dropRefusedToken("Bearer older");
    expect(getToken()).toBe("newer");
    dropRefusedToken(undefined);
    expect(getToken()).toBe("newer");
    dropRefusedToken("Bearer newer");
    expect(getToken()).toBeNull();
  });
});
