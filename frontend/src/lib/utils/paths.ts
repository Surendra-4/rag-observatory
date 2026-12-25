/** Where people land after signing in. */
export const APP_HOME = "/ask";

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
  if (!next || !next.startsWith("/")) return APP_HOME;
  let url: URL;
  try {
    url = new URL(next, THIS_SITE);
  } catch {
    return APP_HOME;
  }
  if (url.origin !== THIS_SITE || url.pathname.startsWith("//") || SIGNS_IN.test(url.pathname)) return APP_HOME;
  return url.pathname + url.search + url.hash;
}
