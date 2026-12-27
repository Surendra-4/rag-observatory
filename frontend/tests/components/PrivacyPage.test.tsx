import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  path: "/privacy",
  replace: vi.fn(),
  getProviders: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.path,
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));

// A visitor who is not signed in.
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: "anonymous", ready: true, user: null, login: vi.fn(), signup: vi.fn(), logout: vi.fn() }),
}));

vi.mock("@/lib/api", async () => {
  const real = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...real,
    authApi: { ...real.authApi, getProviders: mocks.getProviders, oauthStartUrl: (p: string) => `http://b/${p}` },
  };
});

import HomePage from "@/app/page";
import LoginPage from "@/app/login/page";
import Privacy from "@/app/privacy/page";
import SignupPage from "@/app/signup/page";
import Terms from "@/app/terms/page";
import { AppFrame } from "@/components/layout/AppFrame";
import { setToken } from "@/lib/auth/token";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import { PUBLIC_PAGES, SENT_BY_PAGES } from "@/lib/usage";
import { COUNTED, COUNTED_WITH_PIPELINES } from "@/lib/usageWords";
import { calledNowhere, codeIn, namedIn } from "../setup/appCode";

const PARTS = [
  "Your account", "Your files", "Your indexes", "Your questions", "Your conversations", "Counting how you use the site",
  "The server’s log", "Limits", "In your browser",
  "Other services", "What you can do yourself", "If you delete your account", "Servers without sign-in", "Contact",
];

/** The app's code without this page's own words. */
const appCode = () => codeIn("src", "PrivacyPage");

/** What the code keeps in a browser: names such as "rag_theme" and `rag_steps_…`, but for those it only removes, and the server's cookies. */
function keptByTheCode(): string[] {
  const names = [...appCode().matchAll(/(removeItem\()?["'`](rag_[a-z_]+:?)/g)].filter(([, removed]) => !removed).map(([, , name]) => name);
  const cookies = [...codeIn("../src").matchAll(/COOKIE = "(\w+)"/g)].map(([, name]) => name);
  return [...new Set([...names, ...cookies])].sort();
}
const ADDRESS = "privacy@example.org";
const REPOSITORY = path.resolve(__dirname, "../../..");
const NO_ADDRESS = "Whoever runs this copy of the site has not given an address for questions. Its code is public, so what this page says can be checked there.";

function providers(auth_required: boolean) {
  return { password: true, google: false, github: false, auth_required, request_id: "r" };
}

beforeEach(() => {
  mocks.path = "/privacy";
  mocks.replace.mockReset();
  mocks.getProviders.mockReset();
  mocks.getProviders.mockResolvedValue(providers(true));
  // What the server said of counting goes with the sign-in.
  setToken("someone else");
  setToken(null);
});

afterEach(() => {
  vi.unstubAllEnvs();
  act(() => noteWhatTheServerSays({})); // no pipelines, as in most of what follows
});

describe("the privacy page", () => {
  it("has a title, a fixed date and every part", () => {
    render(<Privacy />);
    expect(screen.getByRole("heading", { level: 1, name: "Privacy" })).toBeInTheDocument();
    expect(screen.getByText("Last updated 27 December 2026.")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(PARTS);
  });

  it("lists what the code keeps in the browser: all of it, and nothing else", () => {
    render(<Privacy />);
    const listed = Array.from(document.querySelectorAll("#browser code"), (name) => name.textContent!.replace("…", ""));
    expect(listed.sort()).toEqual(keptByTheCode());
    expect(listed).toHaveLength(18);
    expect(screen.getByText(/^Which steps you opened or closed on a page/)).toHaveTextContent(/It holds only the names of the steps, and stays after you sign out/);
  });

  it("is right that there is one cookie, and no other place in the browser", () => {
    render(<Privacy />);
    expect(screen.getByText(/^The app sets no other cookies\./)).toBeInTheDocument();
    expect(codeIn("../src").match(/\.set_cookie\(\s*\w+/g)).toEqual([expect.stringMatching(/_OAUTH_STATE_COOKIE$/)]);
    expect(appCode()).not.toMatch(/document\.cookie|indexedDB|caches\.open/);
  });

  it("says that nothing of it is there to follow anyone, why nobody is asked to agree, and how to be rid of it", () => {
    render(<Privacy />);
    expect(within(screen.getByRole("region", { name: "In your browser" })).getByText(/^Nothing in this list is there to follow you/)).toHaveTextContent(
      "so the site does not ask you to agree to cookies. Reading alone leaves nothing there: each of these comes from something you did on the site, such as choosing a theme, opening a step or signing in. To be rid of all of them, clear this site’s data in your browser. That also signs you out there.",
    );
  });

  it("is right that a visitor who only reads leaves with an empty browser, and that a theme is kept once it is chosen", async () => {
    const kept = () => [window.localStorage, window.sessionStorage].flatMap((storage) => Array.from({ length: storage.length }, (_, i) => storage.key(i)));
    window.localStorage.clear();
    window.sessionStorage.clear();
    for (const [address, Page] of [["/", HomePage], ["/privacy", Privacy], ["/terms", Terms], ["/login", LoginPage], ["/signup", SignupPage]] as const) {
      mocks.path = address;
      const { unmount } = render(<AppFrame><Page /></AppFrame>);
      await act(async () => {});
      unmount();
      expect(kept(), address).toEqual([]);
    }
    expect(document.cookie).toBe("");
    mocks.path = "/terms";
    render(<AppFrame><Terms /></AppFrame>);
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(kept()).toEqual(["rag_theme"]);
    fireEvent.click(screen.getByRole("radio", { name: "Match my device" }));
    window.localStorage.clear();
  });

  it("says that the ticks beside the experiments are kept for each account, and until when", () => {
    render(<Privacy />);
    expect(screen.getByText(/^Which experiments in How it works you ticked as done/)).toHaveTextContent(
      "whether the next one is shown in Ask and Indexes, apart for each account. Stays after you sign out, until you delete your account in this browser.",
    );
  });

  it("names every button and label as the app does", () => {
    render(<Privacy />);
    const controls = namedIn([document.body.textContent!]).filter((name) => !["Whoever runs this site", "The admin"].includes(name)); // words the page explains
    expect(controls.sort()).toEqual([
      "Clear my activity", "Count how I use the site", "Delete", "Delete file", "Delete my account", "Everyone on this server can search it", "Look in", "Only you can search it",
      "Passages only", "Sign out everywhere", "Your conversations",
    ]);
    expect(calledNowhere(controls, appCode())).toEqual([]);
  });

  it("says how a file is marked as private or shared, and how to delete one", () => {
    render(<Privacy />);
    expect(screen.getByText(/^The admin can instead add a file for everyone/)).toHaveTextContent(
      "The page of a file says which kind it is: “Only you can search it” or “Everyone on this server can search it”.",
    );
    expect(screen.getByText("Delete a file: open it on the Files page and press “Delete”, then “Delete file”.")).toBeInTheDocument();
  });

  it("says what is kept of the passages behind an answer: of each, and not only of the last", () => {
    render(<Privacy />);
    expect(screen.getByText(/^It keeps your questions, the answers/)).toHaveTextContent(
      "Of the passages behind each answer it keeps which ones they were and how they were found, not their words.",
    );
  });

  it("sends people to Settings to see which chat model gets their questions", () => {
    render(<Privacy />);
    expect(screen.getByText(/^It then sends your question and those passages to the chat model/)).toHaveTextContent("once you are signed in, Settings says which.");
  });

  it("says that the steps of an answer go to the person who asked, with the exact text for the chat model, and are not kept", () => {
    render(<Privacy />);
    expect(screen.getByText(/^With each answer and each search, the server sends you the steps it took/)).toHaveTextContent(
      "what it searched for, your question as numbers, the passages each search found with their scores, and the exact text it sent to the chat model. Only you get them. The server does not keep them, and they are gone once you ask the next question or reload the page.",
    );
  });

  it("says who is told how long the steps took, and why nobody else is", () => {
    render(<Privacy />);
    expect(screen.getByText(/^Only the admin is told how long each step took/)).toHaveTextContent(
      "exact times could hint at how much other people have added. For the same reason, the times of your answers are rounded up to the next 0.05 seconds.",
    );
  });

  it("says what building an index sends to the browser, and that the server gets and keeps nothing of it", () => {
    render(<Privacy />);
    expect(screen.getByText(/^To build an index, or to draw your passages on a map, your browser needs the passages themselves/)).toHaveTextContent(
      "the numbers made from each passage, the name of its file, its page and place in the file, how long it is, and up to 160 characters of its start.",
    );
    expect(screen.getByText(/^Your browser builds, searches and measures the indexes itself/)).toHaveTextContent("They are not sent to the server or stored on it.");
  });

  it("says which questions of an index go to the server, and what becomes of them there", () => {
    render(<Privacy />);
    expect(screen.getByText(/^A question you try on an index goes to the server, which sends it back as numbers\./)).toHaveTextContent(
      "So do your past questions when you benchmark with them. Passages used as questions do not: their numbers are in your browser already.",
    );
    expect(screen.getByText(/^The server does not store those questions/)).toHaveTextContent(
      "send them to the chat model, keep them with the recent searches or count them on your Dashboard. If it has a cache, their numbers stay in it for a while.",
    );
  });

  it("says that the recent searches hold the words of a reworded one too", () => {
    render(<Privacy />);
    expect(screen.getByText(/^Each running server keeps the last 100 searches/)).toHaveTextContent(
      "those words include the other wordings and the start of any answer the chat model imagined. They are gone when the server restarts.",
    );
  });

  it("says which indexes do stay on a server, whose files they hold, and when they go", () => {
    render(<Privacy />);
    expect(screen.getByText(/^The admin of a server with its own disk can also make indexes/)).toHaveTextContent(
      "kept there, from every file on it, yours included. Deleting a file deletes the indexes it is in.",
    );
  });

  it("says that a text tried in another cut is neither stored nor logged, and that such tries are limited", () => {
    render(<Privacy />);
    expect(screen.getByText(/^When you try another way to cut a text/)).toHaveTextContent("It does not store the text or the passages, and is written not to log them.");
    expect(screen.getByText(/^To stop abuse, the server can limit how often people/)).toHaveTextContent("search, load passages to read or to build an index from, try other ways to cut a text, add files");
    expect(screen.getByText(/^To stop abuse/)).toHaveTextContent("Questions tried on an index count as searches.");
  });

  it("says what the server remembers of adding files, of clearing the counts, and what it logs of an account", () => {
    render(<Privacy />);
    expect(screen.getByText(/^A server that adds files in the background remembers/)).toHaveTextContent("Only you are shown them, and they are gone when the server restarts or you delete your account.");
    expect(screen.getByText(/^For your Dashboard, the server counts/)).toHaveTextContent("when you were last active and when you last cleared the counts.");
    expect(screen.getByText(/^When a password is changed or an account is deleted/)).toHaveTextContent("it logs the account’s reference number, not whose it is.");
    expect(screen.getByText(/^A copy of the RAG Observatory can be run without requiring sign-in/)).toHaveTextContent("a link for a new password is written to its log, without the email address it is for.");
  });

  it("says that the home page shows only an example", () => {
    render(<Privacy />);
    expect(screen.getByText("The home page, which anyone can open, shows an example made for it. Nothing there comes from what people add.")).toBeInTheDocument();
  });

  it("says that a cache keeps the numbers made from passages and questions too", () => {
    render(<Privacy />);
    expect(screen.getByText(/^Whoever runs the site can turn on a cache/)).toHaveTextContent("reworded searches and the numbers made from passages and questions for a while");
    expect(screen.getByText(/^A cache server, if one is set up/)).toHaveTextContent("the numbers made from passages and questions.");
  });

  it("names none of the services a copy may use: whoever runs it chooses them", () => {
    render(<Privacy />);
    const data = document.querySelector('script[type="application/ld+json"]')!.textContent!; // no one reads it, and it holds the address of this site
    expect(document.body.textContent!.replace(data, "")).not.toMatch(/vercel|neon|postgres|groq|openai|anthropic|gemini|openrouter|ollama|gmail|redis|resend|cloudflare/i);
  });

  it("gives no contact address unless one was set when the site was built, and says so", () => {
    render(<Privacy />);
    expect(screen.queryByRole("link", { name: /@/ })).toBeNull();
    expect(document.querySelector("#contact p")).toHaveTextContent(NO_ADDRESS);
  });

  it("says what is kept of a sign-up that waits for its code", () => {
    render(<Privacy />);
    expect(screen.getByText(/it first emails a code to that address, and makes the account when you type the code/)).toBeInTheDocument();
    expect(screen.getByText(/A sign-up that is never finished is deleted once it is an hour old/)).toBeInTheDocument();
    expect(screen.getByText(/^If the site has a mail server/)).toHaveTextContent("If the address has an account already, it emails that instead.");
    expect(codeIn("../src")).toMatch(/sent = send_account_exists\(/);
  });

  it("says when parts of a file that was never finished go", () => {
    render(<Privacy />);
    expect(screen.getByText(/^The file itself is not kept/)).toHaveTextContent(
      "Parts of a file that was never finished are deleted once nothing more of it has come for an hour, the next time anyone sends a large file, or after two minutes if somebody needs the room.",
    );
    expect(codeIn("../src")).toMatch(/^KEEP_SECONDS = 60 \* 60$/m);
    expect(codeIn("../src")).toMatch(/^SILENT_SECONDS = 2 \* 60$/m);
  });

  it("says that the log holds no address, and an unexpected error without its text", () => {
    render(<Privacy />);
    expect(screen.getByText(/^It also logs when an account is made/)).toHaveTextContent("It logs an account’s reference number, never its email address. When it sends an email, it logs that without the address.");
    expect(screen.getByText(/^It is written not to log questions/)).toHaveTextContent("An unexpected error is logged by its kind and place in the code, without its text.");
    // No line of the log is given an address.
    expect(codeIn("../src").match(/logger\.\w+\([^\n]*,\s*(\w+\.)*email\b/g)).toBeNull();
    expect(codeIn("../src")).toMatch(/_request_id\(request\), where_it_failed\(exc\)/);
  });

  it("says what is kept of a failure, for how long, and that there is no place in it for anything of a person", () => {
    render(<Privacy />);
    const server = codeIn("../src");
    expect(screen.getByText(/^When something fails on the server/)).toHaveTextContent(
      "When something fails on the server, or the chat model’s provider does not answer, the server also keeps that in the site’s own database, for 30 days. " +
      "A line there says what kind of error it was and where in the code, how often it happened that day, and when first and last. " +
      "Of the last time it also has what the request was for (such as /ask), the result, its reference number and which version of the code ran. " +
      "It has no place for the text of an error, for anything you typed or added, for your account or for your network address.",
    );
    expect(server).toMatch(/^KEEP_DAYS = 30$/m);
    // Every column of the table, and the word for it here. tests/test_failures.py holds what may be in each.
    const said: Record<string, RegExp> = {
      day: /that day/, kind: /what kind of error/, place: /where in the code/, times: /how often/, first_at: /when first/, last_at: /and last/,
      route: /what the request was for/, method: /what the request was for/, status: /the result/, request_id: /its reference number/, version: /which version of the code/,
    };
    const table = server.match(/^class SiteError\(Base\):\n([\s\S]*?)\n\n\n/m)![1];
    expect(Array.from(table.matchAll(/^ {4}(\w+): Mapped/gm), ([, name]) => name)).toEqual(Object.keys(said));
    for (const words of Object.values(said)) expect(screen.getByText(/^When something fails on the server/)).toHaveTextContent(words);
  });

  it("says what a page that stopped working sends, and that it goes without the sign-in", () => {
    render(<Privacy />);
    expect(screen.getByText(/^If a page of this site stops working in your browser/)).toHaveTextContent(
      "the page tells the server so once, whether you are signed in or not: which page it was (for a file or a post, not which one), the kind of error, and which version of the site it came from. " +
      "It does not send the text of the error or your sign-in. The server keeps it in the same way.",
    );
    // Three words and no more, and the server takes no other.
    expect(appCode()).toMatch(/body: JSON\.stringify\(\{ page, kind, \.\.\.\(version && \{ version \}\) \}\)/);
    expect(appCode()).toMatch(/headers\.delete\("Authorization"\);/);
    expect(codeIn("../src")).toMatch(/^class PageError\(BaseModel\):[\s\S]*?extra="forbid"[\s\S]*?^ {4}page: Literal\[[\s\S]*?^ {4}kind: Literal\[[\s\S]*?^ {4}version: Optional\[str\][^\n]*\n\n\n/m);
  });

  it("says who sees what failed, and what a mail about it says", () => {
    render(<Privacy />);
    expect(screen.getByText(/^The admin sees these lines on the Dashboard\./)).toHaveTextContent(
      "Whoever runs the site can choose to get an email about the first failure of a kind on a day. It says what the Dashboard says, and nothing else.",
    );
    expect(codeIn("../src")).toMatch(/"\/dashboard\/errors", response_model=SiteErrors, dependencies=\[Depends\(require_admin_if_enabled\)\]/);
    expect(screen.getByText(/^That something failed is kept apart from this/)).toHaveTextContent("without your account, whether counting is on or off: see The server’s log.");
  });

  it("says that whom a limit counted is not written down of people who are not signed in", () => {
    render(<Privacy />);
    expect(screen.getByText(/^Each count is stored under a keyed hash/)).toHaveTextContent("For pages opened by people who are not signed in, and for pages that stopped working, that is in the server’s memory only: whom it counted is never written down.");
    expect(codeIn("../src")).toMatch(/ratelimit\.fits_here\(request, "usage_by_visitors"/);
    expect(codeIn("../src")).toMatch(/ratelimit\.fits_here\(request, "page_errors"/);
  });

  it("says all that is counted for the whole site at once", () => {
    render(<Privacy />);
    expect(screen.getByText(/^To stop abuse/)).toHaveTextContent(
      "For the whole site at once, it also counts the sign-up codes and the links for a new password sent in a day, the pages opened by people who are not signed in, the pages that stopped working and the emails about failures.",
    );
    const forTheSite = Array.from(codeIn("../src").matchAll(/\("(\w+)", \("server",\)\)/g), ([, rule]) => rule);
    expect(forTheSite.sort()).toEqual(["page_errors", "reset_mails_per_day", "sign_up_codes_per_day", "usage_by_visitors"]);
    expect(codeIn("../src")).toMatch(/ratelimit\.take\("failure_mails", /);
  });

  it("says that conversations are saved on the server, who can read them, and what deleting one leaves", () => {
    render(<Privacy />);
    expect(screen.getByText(/^The server saves your conversations with your account/)).toBeInTheDocument();
    expect(screen.getByText(/^Whoever runs the server can read them in its database/)).toBeInTheDocument();
    expect(screen.getByText(/It keeps only its reference number and when you deleted it/)).toBeInTheDocument();
    expect(screen.getByText(/^The server deletes your account, your conversations, your private files/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/does not save your questions/);
  });

  it("says that people can delete their own account, and what that does not reach", () => {
    render(<Privacy />);
    expect(screen.getByText(/^Delete your account:/)).toHaveTextContent("Delete your account: “Delete my account” on the Account page.");
    expect(screen.getByText(/It does not reach the server’s log, or backups/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/no way to do this/);
  });

  it("says that the site takes no payment and learns nothing of a gift, where there is a way to give, and speaks of none where there is not", () => {
    vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", "");
    const { unmount } = render(<Privacy />);
    expect(document.body).not.toHaveTextContent(/Support page|a gift/);
    unmount();
    vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", "https://github.com/sponsors/Surendra-4");
    render(<Privacy />);
    const link = within(screen.getByRole("region", { name: "Other services" })).getByRole("link", { name: "Support page" });
    expect(link).toHaveAttribute("href", "/support");
    expect(link.closest("li")).toHaveTextContent(
      "The Support page says how to give something to the site. The site itself takes no payment, and learns nothing of a gift. The service you pay with has its own rules, and by those it may tell whoever gets the money who gave and how much.",
    );
  });

  it("shows the address set in NEXT_PUBLIC_CONTACT_EMAIL", () => {
    vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", ADDRESS);
    render(<Privacy />);
    expect(screen.getByRole("link", { name: ADDRESS })).toHaveAttribute("href", `mailto:${ADDRESS}`);
    expect(screen.getByText(/^If you have a question about this page, write to/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(NO_ADDRESS);
  });

  it("takes a blank address for none", () => {
    vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", "  ");
    render(<Privacy />);
    expect(screen.queryByRole("link", { name: /@/ })).toBeNull();
    expect(document.querySelector("#contact p")).toHaveTextContent(NO_ADDRESS);
  });

  it.each([
    [true, "This server requires sign-in."],
    [false, "This server does not require sign-in."],
  ])("says what the server says about sign-in (required: %s)", async (required, said) => {
    mocks.getProviders.mockResolvedValue(providers(required));
    render(<Privacy />);
    expect(await screen.findByText(said)).toBeInTheDocument();
  });

  it("says so when the server cannot be asked about sign-in, and asks it again", async () => {
    mocks.getProviders.mockRejectedValue(new Error("offline"));
    render(<Privacy />);
    expect(await screen.findByText(/^This page could not ask the server whether it requires sign-in\./)).toBeInTheDocument();
    expect(screen.queryByText(/^This server (does not )?require/)).toBeNull();
    mocks.getProviders.mockResolvedValue(providers(true));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("This server requires sign-in.")).toBeInTheDocument();
    expect(screen.queryByText(/could not ask/)).toBeNull();
  });

  it("lists its parts beside the text, each leading to its place", () => {
    render(<Privacy />);
    const links = within(screen.getByRole("navigation", { name: "Contents" })).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(PARTS);
    for (const link of links) expect(document.querySelector(link.getAttribute("href")!)).toHaveAccessibleName(link.textContent!);
  });
});

describe("what it says of the companies that carry this copy's mail", () => {
  const SERVICE = { NEXT_PUBLIC_MAIL_SERVICE: "Example Mail, a company in Norway" };
  const KEEPS = { NEXT_PUBLIC_MAIL_SERVICE_KEEPS_FOR: "10 days" };
  const CONTACT = { NEXT_PUBLIC_CONTACT_EMAIL: ADDRESS };
  const PASSED_ON = { NEXT_PUBLIC_CONTACT_PASSED_ON_BY: "Example Domains" };
  const KEPT = { NEXT_PUBLIC_CONTACT_KEPT_AT: "Example Post" };
  const ANSWERED = { NEXT_PUBLIC_CONTACT_ANSWERED_THROUGH: "Example Mail" };
  const EVERYTHING = { ...SERVICE, ...KEEPS, ...CONTACT, ...PASSED_ON, ...KEPT, ...ANSWERED };

  /** What the page says of its mail server and of its contact address, to the letter. */
  function said(settings: Record<string, string>) {
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    render(<Privacy />);
    return { server: screen.getByText(/^A mail server, if one is set up/).textContent, contact: document.querySelector("#contact p")!.textContent };
  }

  const SERVER = "A mail server, if one is set up, receives your email address, with the code when you sign up and with the link when you ask for a new password.";
  const NAMED = "A mail server, if one is set up, receives your email address and the mail itself, with the code when you sign up and with the link when you ask for a new password. On this site that is Example Mail, a company in Norway.";
  const WRITE = `If you have a question about this page, write to ${ADDRESS}.`;

  it("says all of it where everything is set", () => {
    expect(said(EVERYTHING)).toEqual({
      server: `${NAMED} It keeps a copy of each mail for 10 days. The code in it works for an hour at most, and so does the link, unless whoever runs the site set another time for the link.`,
      contact: `${WRITE} Mail to this address is passed on by Example Domains and kept in a mailbox at Example Post. Answers go out through Example Mail.`,
    });
  });

  it.each<[string, Record<string, string>, string, string]>([
    ["nothing", {}, SERVER, NO_ADDRESS],
    ["only blanks", Object.fromEntries(Object.keys(EVERYTHING).map((name) => [name, " "])), SERVER, NO_ADDRESS],
    ["only an address", CONTACT, SERVER, WRITE],
    ["only the mail service", SERVICE, NAMED, NO_ADDRESS],
    ["how long a service keeps mail, and not which", KEEPS, SERVER, NO_ADDRESS],
    ["what becomes of mail to an address, and no address", { ...PASSED_ON, ...KEPT, ...ANSWERED }, SERVER, NO_ADDRESS],
    ["who passes mail on", { ...CONTACT, ...PASSED_ON }, SERVER, `${WRITE} Mail to this address is passed on by Example Domains.`],
    ["where mail is kept", { ...CONTACT, ...KEPT }, SERVER, `${WRITE} Mail to this address is kept in a mailbox at Example Post.`],
    ["through whom answers go", { ...CONTACT, ...ANSWERED }, SERVER, `${WRITE} Answers go out through Example Mail.`],
  ])("says no more than was set: %s", (_, settings, server, contact) => {
    expect(said(settings)).toEqual({ server, contact });
  });

  it("is right about how long the code and the link in a mail work", () => {
    const server = codeIn("../src");
    expect(server).toMatch(/^CODE_MINUTES = 60$/m);
    expect(server).toMatch(/^ {4}reset_token_expiry_minutes: int = 60$/m);
  });

});

describe("what it says of counting how the site is used", () => {
  /** The section, open to read. */
  const section = () => { render(<Privacy />); return within(screen.getByRole("region", { name: "Counting how you use the site" })); };
  /** Each thing that is counted, by its name on the server, with what is said to be kept beside it. */
  const listed = () => new Map([...document.querySelectorAll("#usage dt")].map((dt) => [dt.querySelector("code")!.textContent!, dt.parentElement!.querySelector("dd")!.textContent!]));
  /** EVENTS of the server's src/usage.py: the name, who sends it, and its words. */
  const onTheServer = [...codeIn("../src").matchAll(/^ {4}"(\w+)": Event\(\s*"(server|page)"(?:,\s*\(([^)]*)\))?/gm)]
    .map(([, name, sentBy, words = ""]) => ({ name, sentBy, words: Array.from(words.matchAll(/"(\w+)"/g), ([, word]) => word) }));

  it("lists everything that a page can send, and beyond that only what the server counts itself", () => {
    section();
    const names = [...listed().keys()];
    expect(names).toEqual(Object.keys(COUNTED));
    expect(names.filter((name) => Object.hasOwn(SENT_BY_PAGES, name)).sort()).toEqual(Object.keys(SENT_BY_PAGES).sort());
    expect(names.filter((name) => !Object.hasOwn(SENT_BY_PAGES, name)).sort()).toEqual(["asked", "cut_tried", "file_added", "file_deleted", "setting_changed", "signed_in"]);
  });

  it("lists what the server's own list has: all of it, sent by the same side, with every word", () => {
    section();
    expect([...listed().keys()].sort()).toEqual(onTheServer.map(({ name }) => name).sort());
    expect(onTheServer.filter(({ sentBy }) => sentBy === "page").map(({ name }) => name).sort()).toEqual(Object.keys(SENT_BY_PAGES).sort());
    for (const { name, words } of onTheServer.filter(({ name }) => name !== "file_added")) {
      for (const word of words) expect(listed().get(name)!.toLowerCase()).toContain(word.replaceAll("_", " "));
    }
  });

  it("sends the server only words and numbers that it takes, or an event would be dropped without a sign", () => {
    const server = codeIn("../src");
    const wordsIn = (text: string | undefined) => Array.from((text ?? "").matchAll(/"(\w+)"/g), ([, word]) => word);
    const listOf = (name: string) => wordsIn(server.match(new RegExp(`^${name} = \\(([^)]*)\\)`, "m"))?.[1]);
    expect(PUBLIC_PAGES).toEqual(listOf("PUBLIC_PAGES"));
    expect(SENT_BY_PAGES.page_read.kinds).toEqual([...listOf("PUBLIC_PAGES"), ...listOf("PAGES")]);
    expect(SENT_BY_PAGES.index_built.kinds).toEqual(listOf("INDEX_KINDS"));
    expect(SENT_BY_PAGES.question_tried.kinds).toEqual(listOf("INDEX_KINDS"));
    for (const [name, { numbers }] of Object.entries(SENT_BY_PAGES)) {
      expect([name, wordsIn(server.match(new RegExp(`"${name}": Event\\(.*frozenset\\(\\{(.*)\\}\\)`))?.[1])]).toEqual([name, numbers]);
    }
  });

  it("says of a question and of a file what the server really writes down", () => {
    section();
    expect(listed().get("asked")).toBe(
      "How it ended (answered, passages only, nothing to read, failed, stopped or cut short), how many passages were found for it, and how long it took. A search with “Passages only” counts as one.",
    );
    expect(listed().get("file_added")).toBe(
      "The type of the file, such as PDF, or text for what you pasted in. If it was sent to the server on its own, also how many passages it added and how long that took. Not its name.",
    );
  });

  it("has a word for every fact that a page sends beside an event", () => {
    section();
    const said = { answer: "an answer", file: "a file", learn: "How it works", post: "a post" } as Record<string, string>;
    const word = (kind: string) => said[kind] ?? kind;
    for (const kind of [...SENT_BY_PAGES.steps_opened.kinds, ...SENT_BY_PAGES.page_read.kinds]) {
      const name = kind === "answer" ? "steps_opened" : "page_read";
      expect(listed().get(name)!.toLowerCase()).toContain(word(kind).toLowerCase());
    }
    for (const [name, { numbers }] of Object.entries(SENT_BY_PAGES)) {
      expect(/how many/i.test(listed().get(name)!)).toBe((numbers as readonly string[]).includes("n"));
      expect(/how long/i.test(listed().get(name)!)).toBe((numbers as readonly string[]).includes("ms"));
    }
  });

  it("says that it is on from the start, what a line holds, and what is never in one", () => {
    const { getByText } = section();
    expect(getByText(/^To see which parts of it people use, and to improve it, the site counts how it is used\./)).toHaveTextContent("This is on from the start for every account. You can turn it off for yours.");
    expect(getByText(/^Each time you do one of the things below/)).toHaveTextContent("in the site’s own database: a random reference of its own, your account, what was done, the day and the hour (not the minute), and the few facts named here.");
    expect(getByText("Never counted").closest("li")).toHaveTextContent(
      "Never counted: anything you type or add. No question, answer, passage, file name, conversation title or search words are part of it, and not your name or email address. Your network address, the browser you use and cookies are not kept with it either.",
    );
  });

  it("says what is never counted and how to turn it off before anything else, with the way to the switch", () => {
    const { getByText, getByRole, getAllByRole } = section();
    expect(getAllByRole("listitem").slice(0, 2).map((item) => item.querySelector("b")!.textContent)).toEqual(["Never counted", "To turn it off"]);
    expect(getByText("To turn it off").compareDocumentPosition(document.querySelector("#usage dl")!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(getByRole("link", { name: "Account page" })).toHaveAttribute("href", "/account#usage");
    // The switch is there, under that name.
    expect(codeIn("src", "PrivacyPage")).toMatch(/id="usage" title="Counting how you use the site"/);
  });

  it("says who sees it, that no other company gets it, how long it is kept and how to turn it off", () => {
    const { getByText } = section();
    expect(getByText(/^The admin sees it on the Dashboard as totals over all accounts/)).toHaveTextContent(
      "The admin sees it on the Dashboard as totals over all accounts but the admin’s own, for days that are over, and never whose they are. Where fewer than 3 accounts are behind a number, the Dashboard says that instead of the number. " +
      "A day’s totals are worked out once and then stay as they are, also when someone turns counting off or deletes their account: if they fell, they would tell what that person did. " +
      "The Dashboard also shows how many accounts were made, how many of those have added a file, asked a question or built an index, and how many have turned counting off. An admin who knows what the others behind a small number did can still work out the rest.",
    );
    expect(getByText(/^Whoever runs the server can read the lines in its database/)).toHaveTextContent("with the account each belongs to");
    expect(getByText(/^It is not sent to an analytics company or any other/)).toHaveTextContent("The database itself may be one that a company runs for this site");
    expect(getByText(/^Each line is kept for 12 months\./)).toBeInTheDocument();
    expect(getByText("To turn it off").closest("li")).toHaveTextContent("To turn it off, use “Count how I use the site” on the Account page. The server then deletes what it had counted for you, and counts nothing more for your account while it is off.");
    expect(getByText(/“Clear my activity” clears those, and not these\.$/)).toBeInTheDocument();
  });

  it("is right that no code of another company is loaded", () => {
    render(<Privacy />);
    expect(screen.getByText(/^The app sets no other cookies\./)).toHaveTextContent("It has no advertising or tracking code, and no analytics code of another company. It does count how it is used, and keeps none of the counts in your browser.");
    expect(appCode()).not.toMatch(/next\/script|<script[^>]+src=|sendBeacon|gtag|googletagmanager|plausible|posthog|segment\.com|@vercel\/(analytics|speed-insights)/);
    expect(Object.keys(JSON.parse(readFileSync(path.resolve(__dirname, "../../package.json"), "utf8")).dependencies).sort()).toEqual(["next", "react", "react-dom"]);
  });

  it("names the pages that are counted for someone who is not signed in", () => {
    const { getByText } = section();
    expect(PUBLIC_PAGES).toEqual(["home", "learn", "findings", "post", "privacy"]);
    expect(getByText(/^For someone who is not signed in/)).toHaveTextContent(
      "only how often its public pages are opened: home, How it works, Findings, a post and this page. It keeps one number for each page and day, for 12 months too, and nothing that tells one visitor from another. These numbers are rough: they wait in the server’s memory before they are written down, and are lost if it stops without warning.",
    );
  });

  it("goes through the rest of the page: what is stored, what limits count, and what goes with the switch and with the account", () => {
    render(<Privacy />);
    expect(screen.getByText(/^It also stores when the account was made/)).toHaveTextContent("and whether you have turned off counting how you use the site.");
    expect(screen.getByText(/^Your browser builds, searches and measures the indexes itself/)).toHaveTextContent("That you built, measured or tried one is counted.");
    expect(screen.getByText(/^To stop abuse/)).toHaveTextContent("how often pages send what they count, and how often they say that they stopped working.");
    expect(screen.getByText(/^The database holds the accounts/)).toHaveTextContent("what is counted of how you use the site");
    expect(screen.getByText(/^Turn off counting how you use the site/)).toHaveTextContent("“Count how I use the site” on the Account page.");
    expect(screen.getByText(/^The server deletes your account/)).toHaveTextContent("what was counted of how you use the site");
  });

  it.each([
    [{ usage_counted: true }, "This server counts how it is used."],
    [{ usage_counted: false }, "This server does not count how it is used."],
    [{}, "This server does not count how it is used."],
  ])("ends with what this server says (%j)", async (says, said) => {
    mocks.getProviders.mockResolvedValue({ ...providers(true), ...says });
    expect(await section().findByText(said)).toBeInTheDocument();
  });
});

describe("what the page says of its server before a browser has asked it", () => {
  const LINES = /This server (?:requires|does not require|counts|does not count)[^.]*\./g;
  const served = () => renderToString(<Privacy />).replace(/<!-- -->/g, "").match(LINES) ?? [];

  it("is what the server is set to, where the two are built together as on the hosted site", () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/");
    expect(served()).toEqual(["This server counts how it is used.", "This server requires sign-in."]);
    // Those are what the server itself starts with there.
    expect(readFileSync(path.join(REPOSITORY, "vercel.json"), "utf8")).toContain("NEXT_PUBLIC_API_BASE_URL=/ npm run build");
    expect(readFileSync(path.join(REPOSITORY, "src/api/hosted.py"), "utf8")).toContain(`"RAG_AUTH__REQUIRED": "true"`);
    expect(readFileSync(path.join(REPOSITORY, "src/config.py"), "utf8")).toMatch(/^ {4}counted: bool = True$/m);
  });

  it.each(["RAG_", "VFR_"])("follows the server’s own settings, by the names it reads: %s", (prefix) => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/");
    vi.stubEnv(`${prefix}USAGE__COUNTED`, "false");
    vi.stubEnv(`${prefix}AUTH__REQUIRED`, "0");
    expect(served()).toEqual(["This server does not count how it is used.", "This server does not require sign-in."]);
  });

  it("is nothing where the site is built without its server", () => {
    expect(served()).toEqual([]);
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://server.example");
    expect(served()).toEqual([]);
  });

  it("gives way to what the server says", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/");
    mocks.getProviders.mockResolvedValue({ ...providers(false), usage_counted: false });
    render(<Privacy />);
    expect(await screen.findByText("This server does not require sign-in.")).toBeInTheDocument();
    expect(await screen.findByText("This server does not count how it is used.")).toBeInTheDocument();
    expect(screen.queryByText(/^This server (?:requires|counts)/)).toBeNull();
  });
});

describe("what it says where the server has pipelines", () => {
  const OF_PIPELINES = "Your pipelines and test questions";
  const WITH_THEM = PARTS.flatMap((part) => (part === "Your conversations" ? [part, OF_PIPELINES] : [part]));
  /** As the hosted site is built: together with its server, which has them. */
  const have = () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/");
    vi.stubEnv("RAG_PIPELINES__ENABLED", "true");
    act(() => noteWhatTheServerSays({ pipelines: true }));
  };
  const open = () => { have(); return render(<Privacy />); };
  const server = codeIn("../src");
  const words = (html: string) => html.replace(/<script[^>]*>.*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  /** All that names them. That one can build an index and measure it stands on every page. */
  const ABOUT_THEM = /[Pp]ipeline|\bBuild\b|\bEvaluate\b|[Tt]est question|[Mm]easurement|\bjudge/;

  /** Every sentence of the new part, to the letter, in its order. */
  const SAID = [
    "Pipelines you save in Build are kept with your account: their names, every setting, and what you typed into them, such as instructions for an answer, abbreviations or labels. If a pipeline is kept to certain files, it holds their reference numbers. The server also notes which one you use in Ask.",
    "So that a pipeline can cut a file another way, the server keeps the text it read from each file or pasted text you add, page by page, with its headings, and the title, author and date that a Word file gives itself (of a PDF, the title and author). The file itself is still deleted.",
    "For a pipeline that cuts files in its own way, the server also keeps the passages made for it, each with its place in the file, its headings and the numbers made from it, and what it knows of the file: its name, title, author, date and kind, when it was added, and labels if it has any. They go when you delete the file, or when no pipeline of yours needs them any more because you deleted it or had it cut another way.",
    "A hosted server also deletes such passages once nobody has searched them for 30 days, unless whoever runs the site set another time. It looks for them when somebody opens Ask, Build or Evaluate, once an hour at most. They can be made again.",
    "Passages that a pipeline makes of a file shared with everyone are kept once, for everyone whose pipelines cut it the same way, and go when nobody has such a pipeline any more.",
    "If a changed file takes the place of an earlier one, the text of the earlier one goes, and so do the passages made of it, but for those whose words are all still in the new one.",
    "If a pipeline hides personal details, the email addresses, phone numbers and card numbers it recognizes are left out of the passages made for it, and so of those that the chat model gets from it in Ask. It does not recognize all of them. They stay in the text kept from your file, in the file’s name and in the passages that every other search reads.",
    "Asked through a pipeline, a question goes to the chat model with the passages the pipeline chooses and the instructions you added. If you chose so, each passage comes with the name of its file, its page, its headings and its date.",
    "A pipeline can have the chat model help with a search as well. It does so with “Passages only” too, and when you try a question in Build. For other words, or to hear whether a search is needed, it sends your question. To have passages sorted, it sends your question and the first 1,000 characters of each of the best ones, at most 20 on a hosted server. To go on searching in several steps, it sends your question and, in some of these ways, up to 6,000 characters of the passages found so far.",
    "Test questions you save in Evaluate are kept with your account: the names of their sets, the questions, the right answers, and the words you marked in your files. Those words stay in your test questions when you delete the file.",
    "A measurement keeps the pipeline and the test questions as they were and, for each question, the places in your files where passages were found, the answer, what the chat model said of it, the scores, the time and the tokens. The words of the passages are not in it: they are looked up when you open it. While a question waits for the chat model, what the chat model has said to its search is kept too, until the question is done.",
    "The server keeps your 30 most recent measurements, unless whoever runs the site set another number. Deleting a set of test questions deletes what was measured with it.",
    "To measure answers, the server asks the chat model your test questions as if you had asked them through that pipeline. To have an answer judged, it sends the question, the passages, the answer and your right answer. To have test questions suggested, it sends passages chosen at random from the files you can search, or from those you name.",
    "A link to a pipeline holds its settings in the address itself, behind a #. A browser does not send that part, so the server is not told what is in it and keeps no copy, and a link cannot be taken back. What you typed is in it only if you tick the box for that. It never holds your files, a day or the pipeline’s name.",
    "To take a pipeline or a measurement elsewhere, the server makes a file of it and keeps no copy. When you open a file with a pipeline in it, or import a table of test questions, the server reads it, adds what is in it to yours, and does not keep the file.",
    "In the app, no one else can see any of this, the admin included. All of it is in the server’s database, also where the passages of your files are on its disk, and whoever runs the server can read it there. If the server has a secret key, as a hosted one must, it is encrypted, whatever was chosen for the other passages. That does not hide it from whoever runs the site, who holds the key.",
    "Deleting does not reach backups made by whoever runs the site or its database host.",
  ];

  it("has a part of its own for them, after the conversations, and in the list beside the text", () => {
    open();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(WITH_THEM);
    const links = within(screen.getByRole("navigation", { name: "Contents" })).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(WITH_THEM);
    for (const link of links) expect(document.querySelector(link.getAttribute("href")!)).toHaveAccessibleName(link.textContent!);
    expect(Array.from(document.querySelectorAll("#pipelines li"), (item) => item.textContent)).toEqual(SAID);
  });

  it("says of every table of the server what is in it, so that none is added in silence", () => {
    open();
    const said: Record<string, RegExp> = {
      app_state: /^/, // which version the stored files have, the day of the last sweep, what the chat model's provider allows: nothing about a person
      chunks: /It keeps each passage, a list of numbers made from it/,
      conversations: /The server saves your conversations with your account/,
      ended_sessions: /the server stores a hash of the token/,
      passage_parts: /the server also keeps the passages made for it/,
      pending_signups: /Until then the server keeps what you typed/,
      pipelines: /Pipelines you save in Build are kept with your account/,
      rate_limits: /Each count is stored under a keyed hash/,
      session_cutoffs: /“Sign out everywhere” stores the time you pressed it/,
      site_errors: /When something fails on the server, or the chat model’s provider does not answer, the server also keeps that/,
      source_texts: /the server keeps the text it read from each file/,
      spent: /for each day, how often the chat model was asked/,
      test_runs: /A measurement keeps the pipeline and the test questions as they were/,
      test_sets: /Test questions you save in Evaluate are kept with your account/,
      upload_parts: /A large file is sent in parts, which wait in the database/,
      uploads: /which wait in the database, with the file’s name/,
      usage_days: /A day’s totals are worked out once and then stay as they are/,
      usage_events: /the server keeps a line about it in the site’s own database/,
      usage_off: /whether you have turned off counting how you use the site/,
      usage_public_reads: /It keeps one number for each page and day/,
      user_stats: /the server counts your searches, your questions and the files and passages you add/,
      users: /the server stores the address, your name and a bcrypt hash of your password/,
    };
    const tables = Array.from(server.matchAll(/^ {4}__tablename__ = "(\w+)"$/gm), ([, name]) => name);
    expect(tables.sort()).toEqual(Object.keys(said));
    for (const name of tables) expect(document.body, name).toHaveTextContent(said[name]);
  });

  it("says of every kind of call to the chat model what goes along", () => {
    open();
    const said: Record<string, RegExp> = {
      answer: /Asked through a pipeline, a question goes to the chat model with the passages the pipeline chooses/,
      follow_up: /A follow-up also sends up to four earlier questions and answers/,
      question: /For other words, or to hear whether a search is needed, it sends your question\./,
      rereading: /To have passages sorted, it sends your question and the first 1,000 characters of each of the best ones/,
      steps: /To go on searching in several steps, it sends your question and, in some of these ways/,
      judging: /To have an answer judged, it sends the question, the passages, the answer and your right answer\./,
      suggesting: /To have test questions suggested, it sends passages chosen at random/,
    };
    const purposes = Array.from(server.match(/^Purpose = Literal\[(.*)\]$/m)![1].matchAll(/"(\w+)"/g), ([, name]) => name);
    expect(purposes).toEqual(Object.keys(said));
    for (const name of purposes) expect(document.body, name).toHaveTextContent(said[name]);
  });

  it("is right in every number it names", () => {
    expect(server).toMatch(/^ {4}"RAG_PIPELINES__UNUSED_DAYS": "30",$/m);
    expect(server).toMatch(/^ {4}unused_days: Optional\[int\] = Field\(default=None/m); // and only a hosted one deletes them
    expect(server).toMatch(/^SWEEP_EVERY_S = 60 \* 60$/m);
    expect(server).toMatch(/^ {4}runs_per_account: int = Field\(default=30/m);
    expect(server).toMatch(/^READ_CHARS = 1000$/m);
    expect(server.match(/most_hosted=\(\("second_reading\.reads", (\d+)\),\)/g)).toEqual(Array(3).fill('most_hosted=(("second_reading.reads", 20),)'));
    expect(server).toMatch(/^SHOWN = 6000$/m);
    expect(server).toMatch(/follow_up_turns: int = Field\(default=4, ge=0, le=4\)/);
  });

  it("speaks of all that a person can type into a pipeline, and leaves it out of a link as the app does", () => {
    const typed = Array.from(server.match(/^TYPED = \((.*)\)$/m)![1].matchAll(/"([\w.]+)"/g), ([, path]) => path);
    expect(typed).toEqual(["question.abbreviations", "searching.only.documents", "searching.only.labels", "searching.only.added_after", "answer.add"]);
    expect(codeIn("src", "PrivacyPage")).toMatch(/NEVER: ReadonlySet<string> = new Set\(\["searching\.only\.documents", "searching\.only\.added_after"\]\)/);
  });

  it.each([
    ["files", /^When you add a file/, "which account added it, and when. It also keeps the text it read, for your pipelines."],
    ["files", /^Deleting a file removes its passages/, "from the server’s library, the text kept from it and the passages made of it for pipelines. What answers say of it stays in your conversations and measurements, and words you marked in it stay in your test questions and in what was measured with them, until you delete those. It also does not reach copies kept elsewhere: passages your browser keeps with a conversation,"],
    ["questions", /^To answer a question/, "This search runs on the server itself, unless a pipeline of yours has the chat model help with it."],
    ["questions", /^It then sends your question/, "from the same conversation. What a pipeline of yours sends is under Your pipelines and test questions."],
    ["questions", /^“Passages only”/, "sends nothing to the chat model, unless rewording of searches has been turned on in the server’s settings or you search through a pipeline that has the chat model help. Then your search words are sent too, and by some pipelines also passages that were found."],
    ["questions", /^With each answer and each search/, "with their scores, and the exact text it sent to the chat model for the answer. Only you get them."],
    ["questions", /^Only the admin is told/, "Only the admin is told exactly how long each step took."],
    ["questions", /^Each running server keeps/, "Where searches are reworded, those words include the other wordings, any answer the chat model imagined and what a pipeline searched for next. They are gone when the server restarts."],
    ["conversations", /^It keeps your questions/, "not their words. If you asked through a pipeline, it keeps the pipeline’s name and reference number too, also after you delete the pipeline."],
    ["usage", /^Never counted/, "No question, answer, passage, file name, conversation title, name or setting of a pipeline, or search words are part of it"],
    ["usage", /^For someone who is not signed in/, "home, How it works, Findings, a post, this page and the page that opens a link to a pipeline."],
    ["limits", /^To stop abuse/, "try other ways to cut a text, add files, save conversations, work with pipelines and test questions, make passages for a pipeline, measure, and ask the chat model, how often pages send what they count, and how often they say that they stopped working."],
    ["limits", /^To stop abuse/, "a new password sent in a day, the pages opened by people who are not signed in, the pages that stopped working, the emails about failures and, for each day, how often the chat model was asked, how much it read and wrote, and how many passages were made for pipelines."],
    ["limits", /^Each count is stored/, "whom it counted is never written down. The numbers for each day about the chat model and the passages stay: each is one number for everyone together and names nobody. Everyone with an account can see how much is left for today."],
    ["services", /^The database holds/, "The database holds the accounts, your conversations, your pipelines with the passages made for them, the text kept from your files, your test questions and measurements, what is counted of how you use the site and, on some setups, the passages of your files."],
    ["services", /^The chat model receives/, "The chat model receives your questions and the passages they are answered from, and what your pipelines and measurements send it, as above."],
    ["deleting", /^The server deletes your account/, "your account, your conversations, your private files, the text kept from them, your pipelines with the passages made for them, your test questions and measurements, any file still on its way in,"],
  ])("puts right what is no longer the whole truth: %s, %s", (part, begins, said) => {
    open();
    expect(within(document.getElementById(part)!).getByText(begins).closest("li")).toHaveTextContent(said);
  });

  it("says how to be rid of them, by the buttons that there are", () => {
    open();
    expect(screen.getByText("Delete a pipeline: under “Your pipelines” in Build, press “Delete”, then “Delete pipeline”.")).toBeInTheDocument();
    expect(screen.getByText("Delete a set of test questions, or a measurement: in Evaluate, press “Delete”, then “Delete set” or “Delete run”.")).toBeInTheDocument();
    const controls = namedIn([document.body.textContent!]).filter((name) => !["Whoever runs this site", "The admin"].includes(name));
    expect(controls).toEqual(expect.arrayContaining(["Your pipelines", "Delete pipeline", "Delete set", "Delete run"]));
    expect(calledNowhere(controls, appCode())).toEqual([]);
  });

  it("lists what is counted there besides, with every word, and nothing that is not", () => {
    open();
    const listed = new Map([...document.querySelectorAll("#usage dt")].map((dt) => [dt.querySelector("code")!.textContent!, dt.parentElement!.querySelector("dd")!.textContent!]));
    // WITH_PIPELINES of the server's src/usage.py. pipelinesCounted.test.ts holds the words to its lists.
    const besides = Array.from(server.matchAll(/^ {4}(\w+)=Event\("(?:server|page)"/gm), ([, name]) => name);
    expect(besides).toHaveLength(5);
    expect([...listed.keys()].sort()).toEqual([...Object.keys(COUNTED), ...besides].sort());
    for (const [name, { facts }] of Object.entries({ ...COUNTED, ...COUNTED_WITH_PIPELINES })) expect(listed.get(name)).toBe(facts);
  });

  it("names every number that is kept for everyone together", () => {
    const kept = Array.from(server.matchAll(/^((?:CALLS|TOKENS|PASSAGES)_\w+(?:, \w+)?) = ("[\w", ]+")$/gm), ([, , names]) => names.replaceAll('"', "").split(", ")).flat();
    expect([...new Set(kept)].sort()).toEqual(["calls_for_measuring", "calls_for_questions", "passages_made", "tokens_read", "tokens_written"]);
  });

  it("finds nothing more in the browser and no other cookie, and still names no service", () => {
    open();
    expect(Array.from(document.querySelectorAll("#browser code"), (name) => name.textContent!.replace("…", "")).sort()).toEqual(keptByTheCode());
    expect(document.body.textContent!.replace(document.querySelector('script[type="application/ld+json"]')!.textContent!, "")).not.toMatch(/vercel|neon|postgres|groq|openai|anthropic|gemini|openrouter|ollama|gmail|redis|resend|cloudflare/i);
  });

  it("is in the page as it is sent, where the two are built together", () => {
    have();
    act(() => noteWhatTheServerSays({ pipelines: true }));
    expect(words(renderToString(<Privacy />))).toContain("Pipelines you save in Build are kept with your account");
  });

  it("says nothing of them, not even in what is sent, where the server has none", () => {
    const nobodyKnows = words(renderToString(<Privacy />));
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/");
    vi.stubEnv("RAG_PIPELINES__ENABLED", "false");
    const none = renderToString(<Privacy />);
    for (const page of [nobodyKnows, none]) expect(page).not.toMatch(ABOUT_THEM);
    // But for the two lines on the server itself, both are one page.
    const same = (page: string) => page.replace(/This server (?:requires|counts)[^.]*\./g, "").replace(/\s+/g, " ");
    expect(same(words(none))).toBe(same(nobodyKnows));
  });

  it("goes by what the server says, once it has said it", () => {
    const about = () => screen.queryByRole("heading", { level: 2, name: OF_PIPELINES });
    // Built without its server, or with another setting than its server has now.
    render(<Privacy />);
    expect(about()).toBeNull();
    act(() => noteWhatTheServerSays({ pipelines: true }));
    expect(about()).toBeInTheDocument();
    act(() => noteWhatTheServerSays({}));
    expect(about()).toBeNull();
    expect(document.querySelector("#log")!.parentElement!.textContent).not.toMatch(ABOUT_THEM);
  });
});

describe("getting to it", () => {
  it("is open to visitors who are not signed in", () => {
    render(<AppFrame>privacy text</AppFrame>);
    expect(screen.getByText("privacy text")).toBeInTheDocument();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("while app pages still send them to sign in", () => {
    mocks.path = "/files";
    render(<AppFrame>files</AppFrame>);
    expect(screen.queryByText("files")).toBeNull();
    expect(mocks.replace).toHaveBeenCalledWith("/login?next=%2Ffiles");
  });

  it.each([
    ["the home page", "/", HomePage],
    ["sign-in", "/login", LoginPage],
    ["sign-up", "/signup", SignupPage],
  ])("is linked from %s", (_, path, Page) => {
    mocks.path = path;
    render(<Page />);
    expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
  });
});
