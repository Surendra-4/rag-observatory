/** The home page: where people land after signing in, unless they were on their way to another page. */
export const AFTER_SIGN_IN = "/";

/** What a new account does first: it adds a file. */
export const FIRST_STEP = "/files";

/** The room to ask in. */
export const ASK_ROOM = "/ask";

/** Any site: `next` is read against it, and must still be on it afterwards. */
const THIS_SITE = "https://this.site";

/** The pages that sign someone in. Nobody is on the way to one: a link that says so may bring a token of its writer's. */
const SIGNS_IN = /^\/(login|signup|reset|auth)(\/|$)/;

/**
 * Only follow a `next` parameter that stays on this site. How it begins does not settle that: a browser takes tabs and
 * line breaks out of an address and reads a backslash as a slash, so "/<tab>/other.example" leads to another site. It is
 * read the way a browser reads it, and followed only if it is still on this site then. The path that comes out must not
 * begin with two slashes: "/.//other.example" is on this site, and its path, once the dot is gone, is another one.
 */
export function safeNext(next: string | null): string {
  if (!next || !next.startsWith("/")) return AFTER_SIGN_IN;
  let url: URL;
  try {
    url = new URL(next, THIS_SITE);
  } catch {
    return AFTER_SIGN_IN;
  }
  if (url.origin !== THIS_SITE || url.pathname.startsWith("//") || SIGNS_IN.test(url.pathname)) return AFTER_SIGN_IN;
  return url.pathname + url.search + url.hash;
}
