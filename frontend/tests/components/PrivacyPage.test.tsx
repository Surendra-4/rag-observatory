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
import { ANSWERED_WITHIN, COMPLAINT_DECIDED_WITHIN, MAKER, RUN_BY_MAKER } from "@/lib/site";
import { PUBLIC_PAGES, SENT_BY_PAGES } from "@/lib/usage";
import { COUNTED, COUNTED_WITH_PIPELINES } from "@/lib/usageWords";
import { calledNowhere, codeIn, namedIn } from "../setup/appCode";

const PARTS = [
  "In short", "Who runs this site", "Why it keeps this", "Who else gets your data", "What the admin sees", "How long it is kept", "Your rights", "What you can do yourself",
  "If you delete your account", "Questions and complaints", "If data is lost or stolen", "People under 18", "When this page changes",
  "Your account", "Your files", "Your indexes", "Your questions", "Your conversations", "New findings by mail", "Counting how you use the site",
  "The server’s log", "Limits", "In your browser", "Servers without sign-in",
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
const read = (file: string) => readFileSync(path.join(REPOSITORY, file), "utf8");
/** Whom the page speaks of: words it puts in “…” to explain them, and no buttons. */
const WHOM = ["I", "whoever runs this site", "The admin"];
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
    expect(screen.getByText("Last updated 2 January 2027.")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(PARTS);
  });

  it("lists what the code keeps in the browser: all of it, and nothing else", () => {
    render(<Privacy />);
    const listed = Array.from(document.querySelectorAll("#browser code"), (name) => name.textContent!.replace("…", ""));
    expect(listed.sort()).toEqual(keptByTheCode());
    expect(listed).toHaveLength(19);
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
    const controls = namedIn([document.body.textContent!]).filter((name) => !WHOM.includes(name));
    expect(controls.sort()).toEqual([
      "Clear my activity", "Count how I use the site", "Delete", "Delete all files", "Delete file", "Delete my account",
      "Delete them", "Delete your files first", "Look in", "Passages only", "Sign out everywhere", "Your conversations",
    ]);
    expect(calledNowhere(controls, appCode())).toEqual([]);
  });

  it("says that files are their owner’s alone, that nobody else can delete them in the app, and how to delete one or all of them", () => {
    render(<Privacy />);
    expect(screen.getByText("Files you add are private: only you can search them or see them in the app, and not even the admin can.")).toBeInTheDocument();
    expect(screen.getByText("Nobody else can delete your files in the app, not even the admin. Whoever runs the server can delete anything in its database.")).toBeInTheDocument();
    // The one case in which another person's file goes: it cannot be read any more. A member's own "Delete all files" takes
    // none of it that cannot be told to be theirs (src/rag_pipeline.py, _split; tests/test_own_files.py).
    expect(screen.getByText("One case is different. A stored file that can no longer be read, because the key it was encrypted with is lost or the stored data is damaged, goes when the admin deletes all files or adds files with “Delete your files first”, whoever it belongs to. When you delete all your files, any part of them that can no longer be read stays, unless the server can still tell that it is yours and remove it without touching anyone else’s.")).toBeInTheDocument();
    expect(screen.getByText("Delete a file: open it on the Files page and press “Delete”, then “Delete file”.")).toBeInTheDocument();
    expect(screen.getByText("Delete all your files: on the Files page press “Delete all files”, then “Delete them”.")).toBeInTheDocument();
  });

  it("nowhere says that a file can be added for everyone, or that the admin can delete another person’s", () => {
    render(<Privacy />);
    const page = document.body.textContent!;
    expect(page).not.toMatch(/for everyone with an account to search|shared with everyone|the shared ones|Everyone on this server can search/i);
    expect(page).not.toMatch(/The admin can (instead add|delete)/);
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
    expect(screen.getByText(/^To stop abuse, the server can limit how often people/)).toHaveTextContent("search, load passages to read or to build an index from, try other ways to cut a text, add files or delete all of them, and save conversations.");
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
    expect(screen.getByText(/^Some things it counts for the whole site at once/)).toHaveTextContent(
      "Some things it counts for the whole site at once: the sign-up codes, the links for a new password and the mails about how to start sent in a day, the mails that ask to confirm new findings by mail, the mails of findings, the admin’s tests of those to another address, the pages opened by people who are not signed in, the pages that stopped working and the emails about failures.",
    );
    const forTheSite = Array.from(codeIn("../src").matchAll(/\("(\w+)", \("server",\)\)/g), ([, rule]) => rule);
    expect(forTheSite.sort()).toEqual(["newsletter_confirm_mails_per_day", "newsletter_test_elsewhere_per_day", "page_errors", "reset_mails_per_day", "sign_up_codes_per_day", "usage_by_visitors", "welcome_mails_per_day"]);
    expect(codeIn("../src")).toMatch(/ratelimit\.take\("failure_mails", /);
    // The mails of findings are counted for the day under one name, whoever they go to.
    expect(read("src/newsletter/issues.py")).toMatch(/^DAY_COUNT = "newsletter_mails"$/m);
    expect(read("src/newsletter/issues.py")).toMatch(/ratelimit\.take\(DAY_COUNT, /);
  });

  it("says that a mail which bounces or is marked as spam takes the address off the list, just before what stopping does", () => {
    render(<Privacy />);
    const points = within(screen.getByRole("region", { name: "New findings by mail" })).getAllByRole("listitem").map((item) => item.textContent);
    const notice = points.indexOf(
      "If a mail to you cannot be delivered, or you mark it as spam, the mail service can tell the site. The site then takes your address off the list, as if you had stopped.",
    );
    expect(notice).toBeGreaterThan(-1);
    expect(points[notice + 1]).toMatch(/^When you stop, your address is deleted at once\./);
  });

  it("says that a notice from the mail service takes an address off the list, and is right that the server takes one", () => {
    render(<Privacy />);
    expect(screen.getByText(/^If a mail to you cannot be delivered/)).toHaveTextContent(
      "If a mail to you cannot be delivered, or you mark it as spam, the mail service can tell the site. The site then takes your address off the list, as if you had stopped.",
    );
    expect(read("src/api/routes/newsletter.py")).toMatch(/^@events_router\.post\("\/events",/m);
    expect(read("src/api/app.py")).toMatch(/app\.include_router\(newsletter_routes\.events_router, /);
    const notices = read("src/newsletter/events.py");
    expect(notices).toMatch(/^_STOPS = \{BOUNCED: stopping\.BOUNCED, COMPLAINED: stopping\.COMPLAINT, SUPPRESSED: stopping\.SUPPRESSED\}$/m);
    expect(notices).toMatch(/subscribers\.stop_address\(address, notice\.by\)/);
  });

  it("says of the admin’s test to another address that the site keeps nothing of it, after the mails loading no picture", () => {
    render(<Privacy />);
    const points = within(screen.getByRole("region", { name: "New findings by mail" })).getAllByRole("listitem").map((item) => item.textContent);
    const at = points.indexOf("The admin can send a test of such a mail to another address of their own. The site keeps nothing of that address.");
    expect(points[at - 1]).toMatch(/^The mails load no picture and nothing else from anywhere/);
    // The address comes in the body alone, and what stores anything of the route is the day's counts.
    expect(read("src/api/routes/admin_newsletter.py")).toMatch(/\{"email", "to"\} & set\(request\.query_params\)/);
    expect(read("src/api/ratelimit.py")).toMatch(/\("newsletter_test_elsewhere_per_day", \("server",\)\)/);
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
    const link = within(screen.getByRole("region", { name: "Who else gets your data" })).getByRole("link", { name: "Support page" });
    expect(link).toHaveAttribute("href", "/support");
    expect(link.closest("li")).toHaveTextContent(
      "The Support page says how to give something to the site. The site itself takes no payment, and learns nothing of a gift. The service you pay with has its own rules, and by those it may tell whoever gets the money who gave and how much.",
    );
  });

  it("shows the address set in NEXT_PUBLIC_CONTACT_EMAIL", () => {
    vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", ADDRESS);
    render(<Privacy />);
    for (const part of ["Who runs this site", "Questions and complaints"]) {
      expect(within(screen.getByRole("region", { name: part })).getByRole("link", { name: ADDRESS })).toHaveAttribute("href", `mailto:${ADDRESS}`);
    }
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

  /** Said after everything else of the mail server, whatever is set. */
  const LIST = " If a mail cannot be delivered, or someone marks it as spam, a mail service may keep that address on a list of its own, so that it is not written to again.";
  const SERVER = "A mail server, if one is set up, receives your email address, with the code when you sign up, with the link when you ask for a new password, with the mail about how to start, and with new findings if you asked for them." + LIST;
  const NAMED_ALONE = "A mail server, if one is set up, receives your email address and the mail itself, with the code when you sign up, with the link when you ask for a new password, with the mail about how to start, and with new findings if you asked for them. On this site that is Example Mail, a company in Norway.";
  const NAMED = NAMED_ALONE + LIST;
  const WRITE = `If you have a question about this page, write to ${ADDRESS}.`;

  it("says all of it where everything is set", () => {
    expect(said(EVERYTHING)).toEqual({
      server: `${NAMED_ALONE} It keeps a copy of each mail for 10 days. The code in it works for an hour at most, and so does the link, unless whoever runs the site set another time for the link.${LIST}`,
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

describe("what it says of who keeps this, why, and what a person can ask", () => {
  const server = codeIn("../src");
  const part = (name: string) => screen.getByRole("region", { name });
  /** A table of the page: what stands beside each of its names. */
  const table = (name: string) => Object.fromEntries(Array.from(part(name).querySelectorAll("dt"), (dt) => [dt.textContent!, dt.parentElement!.querySelector("dd")!.textContent!]));
  const withAddress = () => vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", ADDRESS);

  it("begins with all of it in short, with the way to each part", () => {
    withAddress();
    render(<Privacy />);
    const short = part("In short");
    expect(Array.from(short.querySelectorAll("b"), (b) => b.textContent)).toEqual(["Who", "What", "Why", "Who else", "The admin", "Mails", "Answers", "How long", "Your rights", "Your age"]);
    expect(short).toHaveTextContent("The admin: sees each account’s name and email address, and how much it is used. Never your questions, your answers or your files. See What the admin sees.");
    expect(short).toHaveTextContent("Mails: a code or a link when you ask for one, and one mail about how to start. New findings come by mail only if you ask, and no mail tracks you. See New findings by mail.");
    expect(short).toHaveTextContent("Who: ragobservatory.com is run by one person, Surendra.");
    expect(short).toHaveTextContent("the site keeps your account, the text of the files you add, what you ask, and the answers. It also counts how you use it, unless you turn that off.");
    expect(short).toHaveTextContent("To answer you, the site sends your question and the passages it found to the chat model. They can be in another country than you.");
    expect(short).toHaveTextContent("Answers: an AI model writes them, not a person. They can be wrong: check them against their passages before you rely on them.");
    expect(short).toHaveTextContent("You can also say no to some of it. If you ask me for any of this, I answer within four weeks.");
    expect(short).toHaveTextContent("Your age: the site is for people of 13 and over. Under 18, a parent or guardian has to agree. See People under 18.");
    expect(short.textContent!.split(/\s+/).length).toBeLessThanOrEqual(300);
    for (const link of within(short).getAllByRole("link")) expect(document.querySelector(link.getAttribute("href")!)).toBeInTheDocument();
    expect(document.querySelector("section")).toBe(short); // before every other part
  });

  it("says who runs the site by the one place that names them, from where if that is set, and that there is no officer", () => {
    withAddress();
    const { unmount } = render(<Privacy />);
    expect(part("Who runs this site")).toHaveTextContent(`At ${RUN_BY_MAKER} that is ${MAKER.name}, who also makes it. A copy at another address is run by whoever set it up.`);
    expect(part("Who runs this site")).toHaveTextContent(`I decide what is kept here and why, and I answer for it. To reach me, write to ${ADDRESS}. There is no separate data protection officer.`);
    expect(document.body).not.toHaveTextContent("This site is run from");
    expect(codeIn("src/components/privacy") + codeIn("src/app/privacy")).not.toMatch(/Surendra|ragobservatory/);
    unmount();
    vi.stubEnv("NEXT_PUBLIC_RUN_FROM", " Norway ");
    render(<Privacy />);
    expect(part("Who runs this site")).toHaveTextContent("run by whoever set it up. This site is run from Norway.");
  });

  it("gives the reason for everything that is kept, and that of the mails is right: the site sends no others", () => {
    withAddress();
    render(<Privacy />);
    const reasons = table("Why it keeps this");
    expect(Object.keys(reasons)).toEqual(["To do what you ask", "To send what you asked for", "To stay safe and working", "To get better", "To answer you"]);
    expect(reasons["To do what you ask"]).toContain("the mails with a code or a link, and one about how to start. You ask for this yourself, when you make an account under the Terms. The site cannot do it without them.");
    expect(reasons["To send what you asked for"]).toBe("Your email address, if you ask for new findings by mail. You agree to that when you press the button in the first mail, or turn the switch on in your account. You can take it back at any time.");
    for (const name of ["To stay safe and working", "To get better"]) expect(reasons[name]).toMatch(/legitimate interest/);
    expect(reasons["To get better"]).toMatch(/It is never what you typed or added, and you can turn it off\.$/);
    // The last of these goes to the admin alone.
    expect(Array.from(server.matchAll(/^def (send_\w+)\(/gm), ([, name]) => name).sort()).toEqual([
      "send_account_exists", "send_batch", "send_failure", "send_newsletter_confirm", "send_password_reset", "send_signup_code", "send_test", "send_welcome",
    ]);
  });

  it("is right about what an account needs, and that nobody is asked how old they are", () => {
    render(<Privacy />);
    expect(part("Why it keeps this")).toHaveTextContent("For an account the site needs an email address, and a password or a sign-in with Google or GitHub. Without those you cannot have one. Your name is up to you");
    expect(part("People under 18")).toHaveTextContent("The site does not ask how old you are, so I may not know. If you know of an account of someone under 13, write to me, and I delete it.");
    const asked = server.match(/^class SignupRequest\(BaseModel\):\n((?: {4}\w+: .*\n)+)/m)![1];
    expect(asked.trim().split("\n").map((line) => line.trim())).toEqual(["email: EmailStr", expect.stringMatching(/^password: str = /), expect.stringMatching(/^name: Optional\[str\] = Field\(default=None/)]);
  });

  it("is right that no program closes an account: the only one who can is its owner", () => {
    render(<Privacy />);
    expect(part("Why it keeps this")).toHaveTextContent("No program decides anything about you here, or works out what kind of person you are. By itself, the server only turns away what goes over a limit. Whether an account is closed, I decide.");
    expect(server.match(/delete\(User\)/g)).toHaveLength(1);
    expect(new Set(server.match(/(?<!def )\bdelete_account\([^)\n]*\)/g))).toEqual(new Set(["delete_account(db, user.id)"]));
  });

  it("says how long each thing is kept, each number as the code has it", () => {
    withAddress();
    render(<Privacy />);
    expect(table("How long it is kept")).toEqual({
      "Your account and what is in it": "Until you delete it. It has no end date, even if nobody uses it. Of your conversations the site keeps the 30 most recent.",
      "A sign-up you did not finish": "An hour. It goes the next time anyone signs up after that, or when the server starts.",
      "New findings by mail": "Your address until you stop the mails. A sign-up you do not confirm: 7 days. After you stop, a record that you had asked, with your address only as a keyed hash: 3 years. Whoever runs the site can set other times.",
      "A sign-in, and a link for a new password": "A sign-in works for a week, or until you sign out. The link works for an hour. Whoever runs the site can set another time for both.",
      "What is counted": "12 months. If you turn counting off, what was counted for you goes at once.",
      "What failed": "30 days.",
      "Recent searches": "Until the server restarts, and never more than the last 100. In a cache, if there is one, an hour to a day by default.",
      "Logs": "As long as whoever runs the site and its host keep them.",
      "Backups": "As long as whoever runs the site, or its database host, keeps them. What you delete stays in them until then.",
      "Mail you write to me": "In my mailbox until I delete it. You can ask me to.",
    });
    expect(read("src/conversations.py")).toMatch(/^KEEP = 30$/m);
    expect(server).toMatch(/^ {4}unconfirmed_days: int = Field\(default=7, ge=1\)$/m);
    expect(server).toMatch(/^ {4}proof_days: int = Field\(default=1095, ge=1\)$/m); // three years
    expect(read("src/auth/signups.py")).toMatch(/^CODE_MINUTES = 60$/m);
    expect(server).toMatch(/^ {4}jwt_expiry_minutes: int = 60 \* 24 \* 7\b/m);
    expect(server).toMatch(/^ {4}reset_token_expiry_minutes: int = 60$/m);
    expect(read("src/usage.py")).toMatch(/year_ago = today\.replace\(year=today\.year - 1,[\s\S]*?for table in \(UsageEvent, UsageDay, UsagePublicReads\):\n +db\.execute\(delete\(table\)\.where\(table\.day <= year_ago\)\)/);
    expect(read("src/failures.py")).toMatch(/^KEEP_DAYS = 30$/m);
    expect(server).toMatch(/trace_buffer_size: int = 100\b/);
    expect(server).toMatch(/^ {4}ttl_expansion_s: Optional\[int\] = 24 \* 3600$/m);
    expect(server).toMatch(/^ {4}ttl_retrieval_s: Optional\[int\] = 3600$/m);
  });

  it("names every right with the way to use it, and is right that there is no button to change a name or an address", () => {
    render(<Privacy />);
    const rights = within(part("Your rights")).getAllByRole("listitem");
    expect(rights.map((item) => item.querySelector("b")!.textContent)).toEqual([
      "See it.", "Correct it.", "Delete it", "Take it with you.", "Say no.", "Take back your agreement", "Name someone to act for you",
    ]);
    for (const item of rights) expect(item).toHaveTextContent(/write to me|What you can do yourself says where|delete your account/i);
    expect(part("Your rights")).toHaveTextContent("There is no button yet to change your name or your email address, so write to me and I change it.");
    // All that a person can do to their account by themselves. One more here, and the sentence above has to be looked at.
    expect(Array.from(read("src/api/routes/account.py").matchAll(/^@router\.\w+\("([^"]+)"/gm), ([, route]) => route)).toEqual(["/logout", "/sessions/end-all", "/password", "/delete"]);
    expect(Array.from(read("src/api/routes/auth.py").matchAll(/^@router\.(?:put|patch|delete)\(/gm))).toEqual([]);
  });

  it("says how soon an answer comes, and that it costs nothing, only where there is somebody to write to, and always where else to complain", () => {
    const COMPLAIN = "You can also complain to the data protection authority where you live, if there is one.";
    const { unmount } = render(<Privacy />);
    expect(part("Questions and complaints")).toHaveTextContent(COMPLAIN);
    expect(document.body).not.toHaveTextContent(`within ${ANSWERED_WITHIN}`);
    unmount();
    withAddress();
    render(<Privacy />);
    expect(part("Questions and complaints")).toHaveTextContent("Use the address of your account, so that I can see that it is yours. I answer within four weeks, and it costs you nothing. If I cannot do what you ask, I say why.");
    expect(part("Questions and complaints")).toHaveTextContent(
      `A complaint goes there too, about your data, the site or anything on it. Whoever runs the site takes complaints: at ${RUN_BY_MAKER} that is ${MAKER.name}. I tell you within 24 hours that I have yours, and I decide it within ${COMPLAINT_DECIDED_WITHIN}.`,
    );
    expect(part("Questions and complaints")).toHaveTextContent(COMPLAIN);
  });

  it("tells a younger reader in a few plain sentences what to ask, what to leave out, and how to see and undo what is kept", () => {
    render(<Privacy />);
    const young = part("People under 18");
    expect(young).toHaveTextContent("The site is for people of 13 and over. If you are younger, please do not make an account. If you are under 18, ask a parent or guardian first: they have to agree to the Terms for you.");
    expect(within(young).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Do not put your address, your school, your phone number or other private things into a file or a question.",
      "An AI writes the answers, not a person. It can be wrong, so check what it says against the passages.",
      "You can turn off the counting, and delete files, conversations or your account: What you can do yourself says how. Your parent can help you.",
      "To see what the site has about you, look on the Account page and in the app, or write to me. A parent or guardian can write too. I may ask them to show that the account is yours.",
      "There is no advertising here. Nothing about you is sold, no profile of you is built, and no other company’s tracking runs in your browser.",
      "New findings by mail are for people of 16 and over. If you are younger, a parent or guardian can ask for them with their own address.",
    ]);
    for (const link of within(young).getAllByRole("link").map((one) => one.getAttribute("href")!)) {
      if (link.startsWith("#")) expect(document.querySelector(link)).toBeInTheDocument();
      else expect(link).toBe("/account");
    }
    // No advertising and nothing of another company: the site is built of these alone.
    expect(Object.keys(JSON.parse(readFileSync(path.resolve(__dirname, "../../package.json"), "utf8")).dependencies).sort()).toEqual(["next", "react", "react-dom"]);
  });

  it("says that a Do Not Track signal changes nothing, which is so: nothing here reads it", () => {
    render(<Privacy />);
    expect(part("In your browser")).toHaveTextContent("The site follows nobody across other sites, so a Do Not Track signal from your browser changes nothing here. The counting has a switch of its own.");
    expect(codeIn("src", "PrivacyPage") + server).not.toMatch(/doNotTrack|\bDNT\b|Sec-GPC/i);
  });

  it("says what happens if data is lost or stolen, and that a new use is told first", () => {
    render(<Privacy />);
    expect(part("If data is lost or stolen")).toHaveTextContent("I tell you without delay, by mail to the address of your account. I say what happened, what it can mean for you, what I do about it, and what you can do. I also tell the authorities where the law asks for that.");
    expect(part("When this page changes")).toHaveTextContent("The date at the top is the day of the last change. Before I use what you have already given me for something new, I tell you.");
  });

  it("cites no law by its name, number or date, and names no authority", () => {
    withAddress();
    render(<Privacy />);
    expect(document.body.textContent).not.toMatch(/GDPR|DPDP|\bArt(?:icle|\.) ?\d|\bsection \d|\bAct,? (?:of )?\d{4}|Data Protection Board|Information Commissioner/i);
  });
});

describe("where accounts and answers are offered only in some countries", () => {
  const SAID = "New accounts, and answers, are offered only in the countries where the chat model’s company offers its service. The host of the site tells the server which country, and which part of it, a request comes from. The server uses that for this check alone and does not keep it. The pages to read are open everywhere.";
  const why = () => screen.getByRole("region", { name: "Why it keeps this" });

  it("says so, and what becomes of the country, where the site is built to say it", () => {
    vi.stubEnv("NEXT_PUBLIC_ROOMS_BY_COUNTRY", "true");
    render(<Privacy />);
    expect(why()).toHaveTextContent(SAID);
    expect(why()).toHaveTextContent("By itself, the server only turns away what goes over a limit, and what is not offered where you are. Whether an account is closed, I decide.");
  });

  it.each(["", "false", "1"])("says nothing of countries where the setting is %j", (value) => {
    vi.stubEnv("NEXT_PUBLIC_ROOMS_BY_COUNTRY", value);
    render(<Privacy />);
    expect(document.body).not.toHaveTextContent(/offered only|which country/);
  });
});

describe("what it says of the companies behind this copy of the site", () => {
  const ALL = {
    NEXT_PUBLIC_HOSTING_SERVICE: "Example Hosting, a company in Norway", NEXT_PUBLIC_HOSTING_SERVICE_KEEPS_LOGS_FOR: "two hours",
    NEXT_PUBLIC_DATABASE_SERVICE: "Example Data, a company in Iceland", NEXT_PUBLIC_DATA_KEPT_IN: "Finland", NEXT_PUBLIC_BACKUPS_KEPT_FOR: "nine nights",
    NEXT_PUBLIC_CHAT_SERVICE: "Example Models, a company in Peru", NEXT_PUBLIC_CHAT_SERVICE_KEEPS_FOR: "10 days at most",
  };
  /** All that is said of them, to the letter. */
  function said(settings: Record<string, string>) {
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    const { unmount } = render(<Privacy />);
    const beside = (name: string) => screen.getByText(name).closest("dl > div")!.querySelector("dd")!.textContent;
    const now = {
      host: screen.getByText(/^Hosting, and anything/).textContent, database: screen.getByText(/^The database holds/).textContent, chat: screen.getByText(/^The chat model receives/).textContent,
      abroad: screen.getByText(/^These companies can be/).textContent, short: screen.getByText("Who else").closest("li")!.textContent, logs: beside("Logs"), backups: beside("Backups"),
    };
    unmount();
    return now;
  }
  const NOTHING = {
    host: "Hosting, and anything the site is reached through, carries every request.",
    database: "The database holds the accounts, your conversations, what is counted of how you use the site and, on some setups, the passages of your files.",
    chat: "The chat model receives your questions and the passages they are answered from, as Your questions says.",
    abroad: "These companies can be in another country than you, and so can their computers. Your data then leaves your country, and the law there may protect it less. If you want to know what protects your data there, write to me.",
    short: "Who else: other companies may host the site, hold its database, send its mail and run its chat model. To answer you, the site sends your question and the passages it found to the chat model. They can be in another country than you. See Who else gets your data.",
    logs: "As long as whoever runs the site and its host keep them.",
    backups: "As long as whoever runs the site, or its database host, keeps them. What you delete stays in them until then.",
  };

  it("names each with its country, says where the data is and how long each keeps what it has, where all of it is set", () => {
    expect(said(ALL)).toEqual({
      host: `${NOTHING.host} On this site that is Example Hosting, a company in Norway.`,
      database: `${NOTHING.database} The database of this site is at Example Data, a company in Iceland.`,
      chat: `${NOTHING.chat} On this site that is the service of Example Models, a company in Peru. By its own rules it keeps them for 10 days at most.`,
      abroad: NOTHING.abroad.replace(" If you want", " The server and the database of this site are in Finland. If you want"),
      short: NOTHING.short.replace("to the chat model.", "to the chat model of Example Models, a company in Peru."),
      logs: "The company that hosts this site keeps the server’s log for two hours. What it logs for itself is up to that company.",
      backups: "Copies of the database are kept for nine nights, as a rule. What you delete stays in them until then, and goes with them.",
    });
  });

  it.each<[string, Record<string, string>]>([
    ["nothing", {}],
    ["only blanks", Object.fromEntries(Object.keys(ALL).map((name) => [name, " "]))],
    ["how long companies keep things, and not which", { NEXT_PUBLIC_HOSTING_SERVICE_KEEPS_LOGS_FOR: "two hours", NEXT_PUBLIC_CHAT_SERVICE_KEEPS_FOR: "10 days" }],
  ])("says no more than was set: %s", (_, settings) => {
    expect(said(settings)).toEqual(NOTHING);
  });

  it("has every setting it reads in the example file and in the guide, with the time that the nightly copies really stay", () => {
    const settings = Array.from(read("frontend/src/app/privacy/page.tsx").matchAll(/process\.env\.(NEXT_PUBLIC_\w+)/g), ([, name]) => name);
    expect(settings).toEqual(expect.arrayContaining(Object.keys(ALL)));
    for (const name of settings) expect(read("frontend/.env.example")).toContain(`# ${name}=`);
    for (const name of [...Object.keys(ALL), "NEXT_PUBLIC_RUN_FROM"]) expect(read("DEPLOYMENT.md")).toContain(`\`${name}\``);
    expect(read("scripts/backup.py")).toMatch(/^KEEP = 5$/m);
    expect(read("DEPLOYMENT.md")).toContain("how long you keep copies of the database: `five nights` once `backup.yml` is [switched on]");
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
    expect(screen.getByText(/^To stop abuse/)).toHaveTextContent("It can limit how often pages send what they count, and how often they say that they stopped working.");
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
      newsletter_deliveries: /For each finding that is mailed, the site keeps the mail, and whether it went to you, until you stop\./,
      newsletter_issues: /For each finding that is mailed, the site keeps the mail/,
      newsletter_proofs: /the site keeps a record for 3 years: when you asked, confirmed and stopped, how you stopped, which wording you saw, and your address only as a keyed hash/,
      newsletter_subscribers: /The site keeps your address, whether you asked with the form or with the switch, which wording you saw, and when you asked and confirmed/,
      passage_parts: /the server also keeps the passages made for it/,
      pending_signups: /Until then the server keeps what you typed/,
      pipelines: /Pipelines you save in Build are kept with your account/,
      rate_limits: /Each count is stored under a keyed hash/,
      session_cutoffs: /“Sign out everywhere” stores the time you pressed it/,
      site_errors: /When something fails on the server, or the chat model’s provider does not answer, the server also keeps that/,
      source_texts: /the server keeps the text it read from each file/,
      spent: /For each day it also counts how often the chat model was asked/,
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
    ["limits", /^To stop abuse/, "add files or delete all of them, and save conversations. The same goes for how often they work with pipelines and test questions, make passages for a pipeline, measure, and ask the chat model. Questions tried on an index count as searches."],
    ["limits", /^Some things it counts/, "and the emails about failures. For each day it also counts how often the chat model was asked, how much it read and wrote, and how many passages were made for pipelines."],
    ["limits", /^Each count is stored/, "whom it counted is never written down. The numbers for each day about the chat model and the passages stay: each is one number for everyone together and names nobody. Everyone with an account can see how much is left for today."],
    ["services", /^The database holds/, "The database holds the accounts, your conversations, your pipelines with the passages made for them, the text kept from your files, your test questions and measurements, what is counted of how you use the site and, on some setups, the passages of your files."],
    ["services", /^The chat model receives/, "The chat model receives your questions and the passages they are answered from, and what your pipelines and measurements send it, as Your questions says."],
    ["why", /^To do what you ask/, "Your account, your files, your questions and the answers, your pipelines and test questions, and the mails with a code or a link, and one about how to start."],
    ["kept", /^Your account and what is in it/, "Of your conversations the site keeps the 30 most recent. It keeps as many of your measurements, unless whoever runs the site set another number."],
    ["rights", /^Take it with you/, "Pipelines and measurements you can save as files in the app. For the rest, write to me, and I send it as a file that other programs can read."],
    ["deleting", /^The server deletes your account/, "your account, your conversations, your private files, the text kept from them, your pipelines with the passages made for them, your test questions and measurements, any file still on its way in,"],
  ])("puts right what is no longer the whole truth: %s, %s", (part, begins, said) => {
    open();
    expect(within(document.getElementById(part)!).getByText(begins).closest("li, dl > div")).toHaveTextContent(said);
  });

  it("says how to be rid of them, by the buttons that there are", () => {
    open();
    expect(screen.getByText("Delete a pipeline: under “Your pipelines” in Build, press “Delete”, then “Delete pipeline”.")).toBeInTheDocument();
    expect(screen.getByText("Delete a set of test questions, or a measurement: in Evaluate, press “Delete”, then “Delete set” or “Delete run”.")).toBeInTheDocument();
    const controls = namedIn([document.body.textContent!]).filter((name) => !WHOM.includes(name));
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

describe("what it says of the admin’s own page", () => {
  const admin = () => screen.getByRole("region", { name: "What the admin sees" });
  const points = () => Array.from(admin().querySelectorAll("li"), (li) => li.textContent);

  it("says who can open it, what it shows of an account, and what it never shows", () => {
    render(<Privacy />);
    expect(admin()).toHaveTextContent("Where people sign in, the admin has a page that nobody else can open. For every request the server checks that it is the admin’s account, and that its address is confirmed.");
    expect(points()).toEqual([
      "Of every account the admin sees there: its name and email address, when it was made, how it signs in, and whether its address is confirmed.",
      "The admin also sees when an account was last active, and how many questions, searches and added files are counted for it. These are the numbers of your own Dashboard.",
      "The admin never sees there what you asked or searched for, an answer, a conversation, the name or the text of a file, or which pages you opened.",
      "If you turn counting off, the admin sees your name, your email address, when your account was made, how you sign in and whether your address is confirmed, and nothing of what you do. You are then one of the accounts. What you keep here is in the totals of what the site holds, and in how many accounts have a file. You are in no number of what accounts did.",
      "The page also adds things up: how many accounts there are, how many are new, how they sign in, and how many were active now, today, this week and this month. By day it shows how many questions, searches and added files there were, and which pages were opened. These are exact numbers of what accounts did, and the admin’s own account is not in them.",
      "It shows three things for the whole site, every account included: how often the chat model was asked, how much failed, and how many files, passages and conversations the site holds.",
      "Of new findings by mail the admin sees how many people asked, confirmed and stopped, and how many mails of each finding were sent or failed. Not their addresses. The admin sends each finding from this page.",
      "Nothing new is kept for this page: it shows what the site kept already. One value is noted more often than before. When you were last active is now also noted while you use the site signed in, at most once a minute, and only while counting is on.",
      "What the page shows is sent to nobody else, and the server writes none of it to its log. What the admin types to find an account travels outside the address of the request, so that no log of addresses holds it.",
      "This is so since 29 December 2026. Before, the admin saw totals only.",
    ]);
    expect(within(admin()).getByRole("link", { name: "turn counting off" })).toHaveAttribute("href", "#usage");
  });

  it("names what the server gives of an account, and the server gives no more", () => {
    const server = (file: string) => readFileSync(path.resolve(__dirname, "../../../src", file), "utf8");
    const routes = server("api/routes/admin_view.py");
    const one = routes.slice(routes.indexOf("class AdminAccount(BaseModel):"), routes.indexOf("class AdminAccountList(BaseModel):"));
    expect(Array.from(one.matchAll(/^    (\w+): /gm), (m) => m[1])).toEqual([
      "id", "name", "email", "joined", "sign_in", "confirmed", "is_admin", "counted", "last_active", "questions", "searches", "files",
    ]);
    const view = server("admin_view.py");
    // An account with counting off is given without what it did.
    for (const field of ["last_active", "questions", "searches", "files"]) expect(view, field).toMatch(new RegExp(`"${field}": .* if counted else None`));
    // Neither file reads what the page says is never shown.
    for (const code of [routes, view]) expect(code).not.toMatch(/password_hash|avatar_url|reset_token|SavedConversation\.(title|turns)|Chunk\.(text|content)|SourceText\.text/);
    // Of a conversation it asks one thing: whether its words are still there, to count it. It never takes the words.
    expect(Array.from(view.matchAll(/SavedConversation\.body(\.\w+\([^)]*\))?/g), (m) => m[0])).toEqual(["SavedConversation.body.is_not(None)"]);
    // The guard is all three of what the page says.
    const guard = server("api/dependencies.py");
    const admin = guard.slice(guard.indexOf("def require_site_admin("), guard.indexOf("def ", guard.indexOf("def require_site_admin(") + 10));
    expect(admin).toMatch(/auth\.required/);
    expect(admin).toMatch(/is_admin\(user\)/);
    expect(admin).toMatch(/email_verified/);
    expect(server("api/app.py")).toMatch(/\(admin_view\.router, require_site_admin\)/);
    // When an account was last active: noted at most once a minute, and not with counting off.
    const service = server("auth/service.py");
    expect(service).toMatch(/NOTE_ACTIVE_EVERY = timedelta\(minutes=1\)/);
    const note = service.slice(service.indexOf("def note_active("), service.indexOf("\ndef ", service.indexOf("def note_active(")));
    expect(note).toMatch(/counted = ~exists\(\)\.where\(UsageOff\.user_id == user_id\)/);
    expect(note).toMatch(/\.where\(UserStats\.user_id == user_id, stale, counted\)/);
    // What is looked for is refused in the address, and the page does not put it there.
    expect(routes).toMatch(/if "q" in request\.query_params:[^\n]*\n\s+raise HTTPException\(status_code=422/);
    const asks = readFileSync(path.resolve(__dirname, "../../src/lib/api/admin.ts"), "utf8");
    expect(asks).toMatch(/new URLSearchParams\(\{ offset: String\(offset\), limit: String\(limit\), sort, order \}\)/);
    expect(asks).toMatch(/headers: q \? \{ \[FIND_HEADER\]: encodeURIComponent\(q\) \} : undefined/);
  });

  it("says the same where it speaks of the account, of the counts and of who the admin is", () => {
    render(<Privacy />);
    const account = screen.getByRole("region", { name: "Your account" });
    expect(account).toHaveTextContent("In the app, only you and the admin can see your account details. What the admin sees says which. Whoever runs the server can read them in its database.");
    expect(account).toHaveTextContent("notes when you were last active and when you last cleared the counts. The admin sees these counts and that time too, unless you have turned off counting how you use the site: What the admin sees.");
    expect(account).not.toHaveTextContent(/no one else can see your account details/);
    expect(screen.getByRole("region", { name: "Who runs this site" })).toHaveTextContent(`“The admin” is the account that is named to manage the site in the app, or else the first account created. At ${RUN_BY_MAKER} that is my own account.`);
    expect(screen.getByRole("region", { name: "Counting how you use the site" })).toHaveTextContent(
      "The admin’s own page adds the same lines up as exact numbers, today included: by day, by hour, by page and by feature, and how many accounts are behind each. It does not show which account a line belongs to. On a day when few accounts were active, the admin can still work that out from when each account was last active. These numbers are worked out afresh each time, so they fall when someone turns counting off or deletes their account.",
    );
  });
});
