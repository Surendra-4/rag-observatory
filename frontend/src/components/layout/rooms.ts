/** The rooms of the app, in the order the header lists them. */
export const ROOMS = [
  { href: "/ask", label: "Ask" },
  { href: "/files", label: "Files" },
  { href: "/indexes", label: "Indexes" },
  { href: "/learn", label: "How it works" },
  { href: "/findings", label: "Findings" },
] as const;

/** Two more, behind Files, on a server that has pipelines: see `useRooms`. Once they are there for good, they go into the list above. */
export const WITH_PIPELINES = [
  { href: "/build", label: "Build" },
  { href: "/evaluate", label: "Evaluate" },
] as const;

export type Room = (typeof ROOMS)[number] | (typeof WITH_PIPELINES)[number];

/** The rooms there are, given whether the server has pipelines. */
export const roomsOf = (pipelines: boolean): readonly Room[] =>
  pipelines ? ROOMS.flatMap((room): readonly Room[] => (room.href === "/files" ? [room, ...WITH_PIPELINES] : [room])) : ROOMS;

/** What there is to read without an account. */
export const TO_READ = [
  { href: "/learn", label: "How it works" },
  { href: "/findings", label: "Findings" },
] as const;

/** The pages in the account menu. */
export const ACCOUNT_PAGES = [
  { href: "/account", label: "Account" },
  { href: "/dashboard", label: "Dashboard" },
  { href: "/settings", label: "Settings" },
  { href: "/about", label: "About" },
  { href: "/privacy", label: "Privacy" },
] as const;

/** Open to everyone, each with a top and a foot of its own. */
const PUBLIC = ["/", "/login", "/signup", "/reset"];

/** They need an account. A new page of that sort is added here, or everyone may open it. */
const OWN = ["/files", "/ask", "/indexes", "/build", "/evaluate", "/account", "/dashboard", "/settings"];
/** So does the page of a file. */
const OWN_FILE = /^\/files\/[^/]+$/;

/** What the page at `pathname` needs around it: nothing, a header for whoever reads it, or an account. */
export type PageKind = "public" | "reading" | "account";

/** Whether `pathname` is the page at `href` or one inside it, as /files/doc_1 is inside /files. */
export function isIn(href: string, pathname: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Whether the page at `pathname` is a working screen as tall as the window, with parts that scroll by themselves. Its header
 * is lower, and the page has the rest of the window from edge to edge: it stands in a column (`flex`), and fills it with
 * `min-h-0 flex-1`.
 */
export const fillsWindow = (pathname: string): boolean => pathname === "/ask";

/**
 * Who may open the page at `pathname`. This only lets people in: what a member
 * may not do on a page they can open is for that page to say. The rest is there
 * to read for everyone, also that there is no page at an address: nobody should
 * have to sign in to be told that. So Build and Evaluate are such an address on a server that has no `pipelines`, or has not
 * said yet that it has them.
 */
export function kindOf(pathname: string, pipelines = true): PageKind {
  if (!pipelines && WITH_PIPELINES.some(({ href }) => href === pathname)) return "reading";
  if (PUBLIC.includes(pathname) || isIn("/auth", pathname)) return "public";
  return OWN.includes(pathname) || OWN_FILE.test(pathname) ? "account" : "reading";
}
