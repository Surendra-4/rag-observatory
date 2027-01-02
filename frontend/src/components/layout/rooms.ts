/** The rooms of the app, in the order the header lists them. `about` is what each is for, in the menu that stands for the row on a phone. */
export const ROOMS = [
  { href: "/ask", label: "Ask", about: "Ask a question and see its sources" },
  { href: "/files", label: "Files", about: "Add the files you want to search" },
  { href: "/indexes", label: "Indexes", about: "Build indexes and compare them" },
  { href: "/learn", label: "How it works", about: "The course, step by step" },
  { href: "/findings", label: "Findings", about: "Experiments and their numbers" },
] as const;

/** Two more, behind Files, on a server that has pipelines: see `useRooms`. Once they are there for good, they go into the list above. */
export const WITH_PIPELINES = [
  { href: "/build", label: "Build", about: "Choose how files are cut and searched" },
  { href: "/evaluate", label: "Evaluate", about: "Measure search on your own questions" },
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
  { href: "/terms", label: "Terms" },
] as const;

/** The owner's page. First in the account menu of the admin, and named to nobody else: not there and not in a footer. */
export const ADMIN_PAGE = { href: "/admin", label: "Admin" } as const;

/** One sheet each, to come in by. Google and GitHub lead back to the last. */
const SIGN_IN = ["/login", "/signup", "/reset", "/auth/callback"];
/** One sheet each too: a link in a mail leads here, and there is one thing to press (components/newsletter/FromMail.tsx). */
const FROM_A_MAIL = ["/newsletter/confirm", "/newsletter/stop"];

/** They need an account. A new page of that sort is added here, or everyone may open it. */
const OWN: readonly string[] = ["/files", "/ask", "/indexes", "/build", "/evaluate", "/account", "/dashboard", "/settings", ADMIN_PAGE.href];
/** So does the page of a file. */
const OWN_FILE = /^\/files\/[^/]+$/;

/**
 * What the page at `pathname` is, for what stands around it under the header, which is the same on all of them: the home page,
 * a sheet to sign in on, a page to read, or one that needs an account.
 */
export type PageKind = "home" | "sign-in" | "reading" | "account";

/** Whether `pathname` is the page at `href` or one inside it, as /files/doc_1 is inside /files. */
export function isIn(href: string, pathname: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Whether the page at `pathname` is a working screen as tall as the window, with parts that scroll by themselves. The page has
 * what the header leaves of the window, from edge to edge: it stands in a column (`flex`), and fills it with `min-h-0 flex-1`.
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
  if (pathname === "/") return "home";
  if (SIGN_IN.includes(pathname) || FROM_A_MAIL.includes(pathname)) return "sign-in";
  return OWN.includes(pathname) || OWN_FILE.test(pathname) ? "account" : "reading";
}
