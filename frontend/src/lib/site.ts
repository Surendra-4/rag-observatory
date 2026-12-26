/*
 * Where this site lives and what it is called, for everything that must give a whole address: the canonical address
 * of a page, the sitemap, what a shared link shows, structured data, the files for crawlers.
 *
 * The address is one setting. Whoever runs a copy, or moves the site to a domain of its own, sets
 * NEXT_PUBLIC_SITE_URL when the site is built; without it this is the address of the public site. "https://" may be
 * left out, and whatever follows the name of the site is dropped.
 */
const given = (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim() || "https://ragobservatory.com";

/** The site's address, without a slash at its end. */
export const SITE_URL = new URL(/^https?:\/\//i.test(given) ? given : `https://${given}`).origin;

/** The name as a title, and as it stands inside a sentence. */
export const SITE_NAME = "The RAG Observatory";
export const SITE_NAME_IN_A_SENTENCE = "the RAG Observatory";
/** Under an icon, where there is little room. */
export const SITE_SHORT_NAME = "RAG Observatory";

/** What the site is, for a page that says nothing of its own about itself. */
export const SITE_DESCRIPTION = "Load your own files, ask them anything, and open every step that made the answer. Build your own indexes and benchmark them.";

/** Why there is a way to give something, on the Support page and where the home page leads there. No more than this is said of it anywhere. */
export const SITE_COSTS = `${SITE_NAME} is free to use, and running it costs money.`;

/** Who makes the site and writes the findings, with the page about them. No more than this is said of them anywhere: anything else is theirs to add. */
export const MAKER = { name: "Surendra", page: "/about", github: "https://github.com/Surendra-4", x: "https://x.com/initlayers" } as const;

/** The name that an account goes by, from its address. */
export const handleOf = (account: string): string => new URL(account).pathname.slice(1);

/** The whole address of a path of this site ("/findings/chunk-size"). */
export const absolute = (path = "/"): string => SITE_URL + (path === "/" ? "/" : path.startsWith("/") ? path : `/${path}`);
