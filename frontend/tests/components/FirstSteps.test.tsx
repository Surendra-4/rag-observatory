import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import questionsFile from "@/content/example/questions.json";
import type { ExampleQuestion } from "@/lib/example/types";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { STEPS } from "@/lib/learn/steps";

// The first steps of someone new: the example read at reading size, what is said of accounts before a link is pressed, the
// sheet that makes one, and the first line a new account meets.

const mocks = vi.hoisted(() => ({
  status: "anonymous",
  path: "/",
  query: "",
  user: { id: "u", email: "sam@example.com", name: "Sam" } as Record<string, unknown>,
  library: [] as unknown[],
  replace: vi.fn(),
  login: vi.fn(),
  signup: vi.fn(),
  confirmSignup: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.path,
  useRouter: () => ({ push: () => {}, replace: mocks.replace }),
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    status: mocks.status, ready: true, user: mocks.status === "authenticated" ? mocks.user : null, accountDeleted: false,
    logout: () => {}, login: mocks.login, signup: mocks.signup, confirmSignup: mocks.confirmSignup,
  }),
}));
vi.mock("@/components/layout/useCountedPages", () => ({ useCountedPages: () => {} }));
vi.mock("@/components/layout/UsageNotice", () => ({ UsageNotice: () => null }));
vi.mock("@/lib/ask/AskContext", async (original) => ({
  ...(await original<typeof import("@/lib/ask/AskContext")>()),
  useAsk: () => ({ library: mocks.library }),
}));

import HomePage from "@/app/page";
import { AuthCard } from "@/components/auth/AuthCard";
import { whyAccount } from "@/components/auth/whyAccount";
import { NewHere } from "@/components/files/NewHere";
import { AppFrame } from "@/components/layout/AppFrame";
import { RoomLinks } from "@/components/layout/RoomLinks";
import { ChapterList } from "@/components/learn/course/ChapterList";
import { Tick } from "@/components/learn/course/Tick";
import { Experiments } from "@/components/learn/Experiments";
import { authApi } from "@/lib/api";
import { forgetSignIn, noteSignIn, signedInHereBefore } from "@/lib/auth/beenHere";
import { setToken } from "@/lib/auth/token";
import { signInAs } from "../setup/accountServer";

const questions = questionsFile as unknown as ExampleQuestion[];

beforeAll(async () => { await import("@/components/home/ExampleThread"); }, 60_000);

beforeEach(() => {
  mocks.status = "anonymous";
  mocks.path = "/";
  mocks.query = "";
  mocks.library = [];
  mocks.user = { id: "u", email: "sam@example.com", name: "Sam" };
  Object.values(mocks).forEach((m) => { if (typeof m === "function") (m as ReturnType<typeof vi.fn>).mockReset(); });
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no server")));
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const card = () => within(document.getElementById("example") as HTMLElement);
const whatNext = () => screen.getByRole("list", { name: "What to do next" });
const nextItems = (list: HTMLElement) => within(list).getAllByRole("listitem").map((item) => item.textContent);
const onShow = () => card().getByRole("heading", { level: 2 }).textContent?.replace(/\u00a0/g, " ");
const arrive = () => { window.history.replaceState(null, "", "/#example"); return render(<HomePage />); };

describe("the example, before anyone sets out to read it", () => {
  it("stands as it did: the topic words to press, the way to the steps, and no list of what to do next", () => {
    render(<HomePage />);
    expect(within(card().getByRole("group", { name: "Questions to try" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["Food", "Sleep", "Voyager", "Water", "Stars"]);
    expect(card().getByRole("button", { name: "How this answer was made" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list", { name: "What to do next" })).toBeNull();
    expect(screen.queryByText(/work without an account/)).toBeNull();
  });
});

describe("the example, once someone sets out to read it", () => {
  it("has the five questions in full to press, and after the answer three next steps in order", () => {
    arrive();
    const buttons = within(card().getByRole("group", { name: "Questions to try" })).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(questions.map(({ question }) => question));
    expect(buttons[0]).toHaveAttribute("aria-pressed", "true");
    expect(card().getByText("Press a question. These five work without an account:")).toBeInTheDocument();
    expect(nextItems(whatNext())).toEqual(["How this answer was made", "Try another question", "Ask your own file"]);
    expect(within(whatNext()).getByRole("link", { name: "Ask your own file" })).toHaveAttribute("href", "/signup?next=%2Ffiles");
    expect(card().getByText("To ask a question of your own, add a file. That needs an account, which costs nothing.")).toBeInTheDocument();
    // One of each, not one beside the card and one on it.
    expect(card().getAllByRole("group", { name: "Questions to try" })).toHaveLength(1);
    expect(card().getAllByRole("button", { name: "How this answer was made" })).toHaveLength(1);
  });

  it("grows as well when the address comes to name it while the page is up", () => {
    render(<HomePage />);
    expect(screen.queryByRole("list", { name: "What to do next" })).toBeNull();
    act(() => {
      window.history.replaceState(null, "", "/#example");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(whatNext()).toBeInTheDocument();
  });

  it("goes on to the next of the five with one press, and from the last to the first", async () => {
    arrive();
    for (const { question } of [...questions.slice(1), questions[0]]) {
      fireEvent.click(within(whatNext()).getByRole("button", { name: "Try another question" }));
      await waitFor(() => expect(onShow()).toBe(question));
    }
  });

  it("opens the steps from the first of the three, and they end with what to do next", async () => {
    arrive();
    const see = () => within(card().getAllByRole("list", { name: "What to do next" })[0]).getByRole("button", { name: "How this answer was made" });
    expect(see()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(see());
    await waitFor(() => expect(card().getByRole("button", { name: STEPS.merge.name })).toBeInTheDocument(), { timeout: 20_000 });
    expect(see()).toHaveAttribute("aria-expanded", "true");
    expect(card().getByRole("heading", { level: 3, name: "How this answer was made" })).toBeInTheDocument();
    const lists = card().getAllByRole("list", { name: "What to do next" });
    expect(lists).toHaveLength(2);
    expect(nextItems(lists[1])).toEqual(["Try another question", "Ask your own file"]);
  });

  it("leads a member to Ask, and says nothing of accounts", () => {
    mocks.status = "authenticated";
    arrive();
    expect(within(whatNext()).getByRole("link", { name: "Ask your own file" })).toHaveAttribute("href", "/ask");
    expect(card().getByText("Press a question to see its answer:")).toBeInTheDocument();
    expect(card().queryByText(/account/i)).toBeNull();
  });

  it("is where a question of one's own leads when it is one of the five, whichever way it is chosen", async () => {
    render(<HomePage />);
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "How long is my lease?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    const named = within(screen.getByRole("group", { name: "Questions that work here" })).getAllByRole("button");
    fireEvent.click(named[3]);
    await waitFor(() => expect(onShow()).toBe(questions[3].question));
    expect(whatNext()).toBeInTheDocument();
    expect(document.getElementById("example")).toHaveFocus();
    expect(screen.queryByText(/Only the example’s five questions/)).toBeNull();
  });
});

describe("what needs an account says so before it is pressed", () => {
  const unit = (name: RegExp) => within(screen.getByRole("region", { name: "Where to start" })).getByRole("link", { name });

  it("is said under the first two buttons, and on the two parts of the course that need one", () => {
    render(<HomePage />);
    expect(screen.getByText("The example needs no account. Your own files need one.")).toBeInTheDocument();
    expect(unit(/Use your own files/)).toHaveTextContent("needs an account");
    expect(unit(/Build and compare indexes/)).toHaveTextContent("needs an account");
    for (const open of [/Ask a question/, /See how the answer was made/, /Read the experiments/]) expect(unit(open)).not.toHaveTextContent("needs an account");
  });

  it("is not said to a member", () => {
    mocks.status = "authenticated";
    render(<HomePage />);
    expect(screen.queryByText(/needs? an account/)).toBeNull();
  });

  it("names the six experiments of the course, which stand far down a chapter", () => {
    render(<HomePage />);
    expect(screen.getByRole("link", { name: `${LAB_GUIDE.length} short experiments` })).toHaveAttribute("href", "/learn#experiments");
  });

  it("marks the rooms of the header that need one, for a visitor alone", () => {
    const titled = () => screen.getAllByRole("link").filter((link) => link.title === "Needs an account").map((link) => link.textContent);
    const { unmount } = render(<RoomLinks />);
    expect(titled()).toEqual(["Ask", "Files", "Indexes"]);
    unmount();
    mocks.status = "authenticated";
    render(<RoomLinks />);
    expect(titled()).toEqual([]);
  });
});

describe("someone who is not signed in and asks for a room", () => {
  async function open(path: string) {
    mocks.path = path;
    window.history.replaceState(null, "", path);
    await act(async () => { render(<AppFrame>the room</AppFrame>); });
    return mocks.replace.mock.calls.at(-1)?.[0];
  }

  it("is led to make an account if they have never signed in on this browser", async () => {
    expect(await open("/ask")).toBe("/signup?next=%2Fask");
  });

  it("is led to sign in if they have, also after signing out or being signed out", async () => {
    signInAs("someone");
    setToken(null);
    expect(await open("/indexes")).toBe("/login?next=%2Findexes");
  });

  it("is led to sign in where an account of theirs left something in this browser before the site kept that they had", async () => {
    window.localStorage.setItem("rag_lab_guide_u1", "{}");
    expect(await open("/ask")).toBe("/login?next=%2Fask");
  });
});

describe("that someone has signed in on this browser", () => {
  it("is not so in a new one, and is from the first sign-in on, until the account is deleted", () => {
    expect(signedInHereBefore()).toBe(false);
    signInAs("someone");
    expect(signedInHereBefore()).toBe(true);
    expect(window.localStorage.getItem("rag_signed_in_here")).toBe("yes"); // and nothing of who
    setToken(null);
    expect(signedInHereBefore()).toBe(true);
    forgetSignIn();
    expect(signedInHereBefore()).toBe(false);
  });

  it("is not so for clearing a sign-in that was never there", () => {
    setToken(null);
    expect(signedInHereBefore()).toBe(false);
  });

  it("is not asked for in vain where the browser keeps nothing", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
    expect(() => noteSignIn()).not.toThrow();
    expect(signedInHereBefore()).toBe(false);
  });
});

describe("the sheet that makes an account, for someone who was on their way to a room", () => {
  beforeEach(() => {
    vi.spyOn(authApi, "getProviders").mockResolvedValue({ google: false, github: false, password: true, auth_required: true } as never);
    mocks.signup.mockResolvedValue(null);
  });
  const signIn = () => screen.queryAllByRole("link", { name: "Sign in" });
  const fill = (button: string) => {
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.click(screen.getByRole("button", { name: button }));
  };

  it.each([
    ["/ask", "Ask works on your own files, so it needs an account."],
    ["/files", "The Files page holds your own files, so it needs an account."],
    ["/files/doc_1", "The Files page holds your own files, so it needs an account."],
    ["/indexes", "Indexes are built from your own files, so they need an account."],
    ["/build", "Build works on your own files, so it needs an account."],
    ["/evaluate", "Evaluate measures searches over your own files, so it needs an account."],
  ])("says why %s needs one, over the form, with the way back to one", (next, why) => {
    mocks.query = `next=${encodeURIComponent(next)}`;
    render(<AuthCard mode="signup" />);
    expect(screen.getByText((_, element) => element?.tagName === "P" && element.textContent === `${why} It costs nothing. Already have an account? Sign in`)).toBeInTheDocument();
    expect(signIn()).toHaveLength(1);
    expect(signIn()[0]).toHaveAttribute("href", `/login?next=${encodeURIComponent(next)}`);
  });

  it("says nothing of it to someone who was on their way nowhere, or on the sheet to sign in on", () => {
    const { unmount } = render(<AuthCard mode="signup" />);
    expect(screen.queryByText(/It costs nothing/)).toBeNull();
    expect(signIn()).toHaveLength(1);
    unmount();
    mocks.query = "next=%2Fask";
    render(<AuthCard mode="login" />);
    expect(screen.queryByText(/needs an account/)).toBeNull(); // that line is for the sheet that makes one
  });

  it("has no reason for a page that is open to everyone, or for an address that is none of this site's", () => {
    expect([whyAccount("/learn"), whyAccount("/"), whyAccount(null), whyAccount("https://other.example/ask"), whyAccount("//other.example/files")]).toEqual([null, null, null, null, null]);
  });

  it.each([
    ["", "signup", "Create account", "/files"],
    ["next=%2Fask", "signup", "Create account", "/ask"],
    ["", "login", "Sign in", "/"],
  ] as const)("leads a new account with nowhere to go to where its first file is added (%j, %s)", async (query, mode, button, to) => {
    mocks.query = query;
    mocks.login.mockResolvedValue(undefined);
    render(<AuthCard mode={mode} />);
    fill(button);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith(to));
  });
});

describe("the sheet to sign in on, for someone who has never signed in here", () => {
  beforeEach(() => { vi.spyOn(authApi, "getProviders").mockResolvedValue({ google: false, github: false, password: true, auth_required: true } as never); });

  it("does not greet them as one who is back, and has the way to an account at the top", () => {
    mocks.query = "next=%2Ffiles";
    render(<AuthCard mode="login" />);
    expect(screen.getByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Welcome back" })).toBeNull();
    // Over the form in the place of the line that speaks to someone with an account, and under it as on every such sheet.
    const ways = screen.getAllByRole("link", { name: "Create an account" });
    expect(ways.map((way) => way.getAttribute("href"))).toEqual(["/signup?next=%2Ffiles", "/signup?next=%2Ffiles"]);
    expect(ways[0].closest("p")).toHaveTextContent("New here? Create an account. It costs nothing.");
    expect(screen.queryByText("Sign in to work with your own files.")).toBeNull();
    // Over the form, not under it.
    expect(ways[0].compareDocumentPosition(screen.getByLabelText("Email"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("greets one who has signed in here as before", () => {
    noteSignIn();
    render(<AuthCard mode="login" />);
    expect(screen.getByRole("heading", { level: 1, name: "Welcome back" })).toBeInTheDocument();
    expect(screen.getByText("Sign in to work with your own files.")).toBeInTheDocument();
    expect(screen.queryByText(/New here/)).toBeNull();
  });
});

describe("the first line a new account meets over its files", () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
  beforeEach(() => { mocks.status = "authenticated"; });

  it("says that the account is there and what to do first", () => {
    mocks.user = { id: "u", created_at: ago(0) };
    render(<NewHere />);
    expect(screen.getByText("Your account is ready")).toBeInTheDocument();
    expect(screen.getByText("One thing first: add a file. Then ask it something.")).toBeInTheDocument();
  });

  it.each([
    ["an account with a file", 0, [{ doc_id: "d" }]],
    ["an account of last week", 170, []],
    ["a library not yet read", 0, null],
  ])("is not there for %s", (_, hours, library) => {
    mocks.user = { id: "u", created_at: ago(hours) };
    mocks.library = library as unknown[];
    const { container } = render(<NewHere />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("the course marks where to begin, and what comes after an experiment", () => {
  it("marks the first of the chapters, and no other", () => {
    render(<ChapterList />);
    const chapters = screen.getAllByRole("listitem");
    expect(chapters[0]).toHaveTextContent("Begin here");
    expect(chapters.slice(1).filter((chapter) => chapter.textContent?.includes("Begin here"))).toEqual([]);
  });

  it("leads from a ticked experiment to the next, and says when all are done", () => {
    mocks.status = "authenticated";
    signInAs("someone");
    render(<Tick id={LAB_GUIDE[0].id} />);
    const box = () => screen.getByRole("checkbox", { name: "I have done this" });
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(box());
    expect(screen.getByRole("link")).toHaveTextContent(`Next, experiment 2 of ${LAB_GUIDE.length}: ${LAB_GUIDE[1].title}`);
    expect(screen.getByRole("link").getAttribute("href")).toMatch(new RegExp(`#experiment-${LAB_GUIDE[1].id}$`));
    fireEvent.click(box());
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("marks the one to take next in the list, and the first for a visitor", () => {
    const marked = (text: string) => screen.getAllByRole("listitem").filter((item) => item.textContent?.includes(text)).map((item) => item.id);
    const { unmount } = render(<Experiments />);
    expect(marked("Begin here")).toEqual([`experiment-${LAB_GUIDE[0].id}`]);
    unmount();
    mocks.status = "authenticated";
    signInAs("someone");
    window.localStorage.setItem("rag_lab_guide_someone", JSON.stringify({ done: [LAB_GUIDE[0].id] }));
    render(<Experiments />);
    expect(marked("Next")).toEqual([`experiment-${LAB_GUIDE[1].id}`]);
  });
});
