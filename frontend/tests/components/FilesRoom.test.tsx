import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FilesRoute, { metadata } from "@/app/files/page";
import { ToastProvider } from "@/components/ui/Toast";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { STEPS } from "@/lib/learn/steps";
import { UploadsProvider } from "@/lib/uploads/UploadsContext";
import { FilesServer, plainPassages, type StoredFile } from "../setup/filesServer";
import { expectAccessible } from "../setup/accessible";

type Who = { id: string; email: string; is_admin: boolean; can_delete?: boolean };
const who = vi.hoisted(() => ({ user: { id: "sam", email: "sam@example.com", is_admin: false } as Who }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => who }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/files" }));

const MEMORY: StoredFile = { id: "doc_memory", name: "How memory works.pdf", format: "pdf", passages: plainPassages(7), added: 1_760_000_000 };
const SKILLS: StoredFile = { id: "doc_skills", name: "Study skills.md", format: "markdown", passages: plainPassages(3), added: 1_765_000_000, shared: true };
const NOTES: StoredFile = { id: "doc notes", name: "Old notes", format: null, passages: plainPassages(1), source: null };

const ADD_A_FILE = "Add a file. You can then watch it being read, cut into passages and turned into vectors.";
/** A paragraph by all that it says: a new word in it is an element of its own, which explains it. */
const paragraph = (said: string | RegExp) => (_: string, element: Element | null) =>
  element?.tagName === "P" && (typeof said === "string" ? element.textContent === said : said.test(element.textContent ?? ""));

let server: FilesServer;

beforeEach(() => {
  server = new FilesServer([MEMORY, SKILLS, NOTES]);
});

afterEach(() => {
  who.user = { id: "sam", email: "sam@example.com", is_admin: false };
  router.push.mockClear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/files");
});

/** What the rest of the app knows: the file that is searched, and how many there are to choose from. */
function App() {
  const { lookIn, library } = useAsk();
  return <p data-testid="app">Looks in {lookIn ?? "all"} of {library?.length ?? "?"}</p>;
}

async function open() {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<ToastProvider><UploadsProvider account="sam"><AskProvider><FilesRoute /><App /></AskProvider></UploadsProvider></ToastProvider>);
  });
  return view;
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const opened = () => screen.queryAllByRole("link", { name: /^Open / }).map((a) => a.textContent);
const row = (title: string) => screen.getByRole("link", { name: `Open ${title}` }).closest("tr")!;

describe("the Files page", () => {
  it("has its name from the route, so that the tab says it before the page is there", () => {
    expect(metadata.title).toBe("Files");
  });

  it("says of each file how many passages it became and who can search it, and opens it at an address of its own", async () => {
    await open();
    const cells = (title: string) => [...row(title).cells].slice(1, 5).map((cell) => cell.textContent);
    expect(screen.getAllByRole("columnheader").slice(1, 5).map((heading) => heading.textContent)).toEqual(["Type", "Passages", "Added", "Who can search it"]);
    expect(cells("How memory works")).toEqual(["PDF", "7", expect.stringMatching(/\d/), "Only you"]);
    expect(cells("Study skills")).toEqual(["Notes", "3", expect.stringMatching(/\d/), "Shared with Everyone"]);
    expect(cells("Old notes")).toEqual(["Text", "1", "Not known", "Only you"]);
    expect(screen.getByRole("link", { name: "Open How memory works" })).toHaveAttribute("href", "/files/doc_memory");
    expect(screen.getByRole("link", { name: "Open Old notes" })).toHaveAttribute("href", "/files/doc%20notes");
  });

  it.each([
    [[MEMORY, SKILLS, NOTES], "3 files, 11 passages. 1 is shared with everyone; only you can search the rest."],
    [[MEMORY, NOTES], "2 files, 8 passages. Only you can search them."],
    [[SKILLS], "1 file, 3 passages. It is shared with everyone on this server."],
    [[SKILLS, { ...MEMORY, shared: true }], "2 files, 10 passages. They are shared with everyone on this server."],
  ])("adds up the files and says who can search them (%#)", async (files, sentence) => {
    server.files = files;
    await open();
    expect(screen.getByText(paragraph(sentence))).toBeInTheDocument();
  });

  it("marks a file that is found by its words only, unless searches go through an index of the server", async () => {
    const MARK = "Found by words only";
    server.files = [{ ...MEMORY, wordsOnly: true }, SKILLS];
    const { unmount } = await open();
    expect(within(row("How memory works")).getByText(MARK)).toBeInTheDocument();
    expect(screen.getAllByText(MARK)).toHaveLength(1);
    unmount();
    server.indexInUse = "all files";
    await open();
    expect(screen.queryByText(MARK)).toBeNull();
  });

  it("has what was added since the app was opened, on another device too", async () => {
    const Site = ({ here }: { here: boolean }) => <ToastProvider><UploadsProvider account="sam"><AskProvider>{here && <FilesRoute />}</AskProvider></UploadsProvider></ToastProvider>;
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<Site here={false} />); });
    server.files = [...server.files, { id: "doc_new", name: "New lesson.txt", format: "text", passages: plainPassages(2) }];
    await act(async () => view.rerender(<Site here />));
    expect(opened()).toContain("Open New lesson");
  });

  it("has the way on to Ask as its main button: about all the files, or about the one that there is", async () => {
    await open();
    press("Ask your files");
    expect(router.push).toHaveBeenCalledWith("/ask");
    expect(screen.getByTestId("app")).toHaveTextContent("Looks in all");
    server.files = [MEMORY];
    await act(async () => press("Refresh"));
    press("Ask about this file");
    expect(screen.getByTestId("app")).toHaveTextContent("Looks in doc_memory");
  });

  it("asks about one file from its line", async () => {
    await open();
    press("Ask about How memory works");
    expect(router.push).toHaveBeenCalledWith("/ask");
    expect(screen.getByTestId("app")).toHaveTextContent("Looks in doc_memory");
  });

  it("shows one type at a time, and all of them again once the last file of that type is gone", async () => {
    await open();
    press("PDF");
    expect(opened()).toEqual(["Open How memory works"]);

    server.files = [SKILLS, NOTES];
    await act(async () => press("Refresh"));
    expect(opened()).toEqual(["Open Study skills", "Open Old notes"]);
    expect(screen.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
  });

  it("says that it is up to date only when the server has answered", async () => {
    await open();
    server.refuse("GET /documents", "The server is restarting.", 503);
    await act(async () => press("Refresh"));
    expect(screen.getByText("The server is restarting.")).toBeInTheDocument();
    expect(screen.queryByText("Up to date")).toBeNull();
    expect(opened()).toHaveLength(3);

    server.recover();
    await act(async () => press("Refresh"));
    expect(screen.getByText("Up to date")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks for the list once when it is refreshed", async () => {
    await open();
    const before = server.requests("GET", "/documents").length;
    const answerNow = server.holdBack("GET /documents");
    await act(async () => press("Refresh"));
    expect(screen.queryByText("Up to date")).toBeNull();
    await act(async () => answerNow());
    expect(screen.getByText("Up to date")).toBeInTheDocument();
    expect(server.requests("GET", "/documents")).toHaveLength(before + 1);
  });

  it("has the files that are new, and tells the rest of the app of them, when it is refreshed", async () => {
    await open();
    server.files = [...server.files, { id: "doc_new", name: "New lesson.txt", format: "text", passages: plainPassages(2) }];
    await act(async () => press("Refresh"));
    expect(opened()).toContain("Open New lesson");
    expect(screen.getByTestId("app")).toHaveTextContent("of 4");
  });
});

describe("the order of the files", () => {
  const order = () => screen.getByRole("combobox", { name: "Order of the files" });

  it("is newest first, and that of the heading that is pressed", async () => {
    await open();
    expect(opened()).toEqual(["Open Study skills", "Open How memory works", "Open Old notes"]);
    press(/^Passages/);
    expect(opened()).toEqual(["Open How memory works", "Open Study skills", "Open Old notes"]);
    press(/^File/);
    expect(opened()).toEqual(["Open How memory works", "Open Old notes", "Open Study skills"]);
  });

  it("is kept in the address with the type, and is as it was left after a visit to one of them", async () => {
    server.files = [MEMORY, SKILLS, NOTES, { ...MEMORY, id: "doc_sleep", name: "About sleep.pdf", added: 1_750_000_000 }];
    const { unmount } = await open();
    expect(window.location.search).toBe("");
    press("PDF");
    press(/^File/);
    expect(opened()).toEqual(["Open About sleep", "Open How memory works"]);
    expect(window.location.search).toBe("?type=PDF&sort=name");
    press(/^File/);
    expect(window.location.search).toBe("?type=PDF&sort=-name");

    unmount();
    await open();
    expect(screen.getByRole("button", { name: "PDF" })).toHaveAttribute("aria-pressed", "true");
    expect(opened()).toEqual(["Open How memory works", "Open About sleep"]);
    expect(screen.getByRole("columnheader", { name: /^File/ })).toHaveAttribute("aria-sort", "descending");
  });

  it("can be chosen from a list too, for a phone, which has no room for the headings", async () => {
    await open();
    expect(order()).toHaveDisplayValue("Newest first");
    fireEvent.change(order(), { target: { value: "passages" } });
    expect(opened()).toEqual(["Open Old notes", "Open Study skills", "Open How memory works"]);
    expect(window.location.search).toBe("?sort=passages");
    press(/^File/);
    expect(order()).toHaveDisplayValue("Title, A to Z");
  });

  it("leaves the address as it was when everything is as at first", async () => {
    await open();
    press("PDF");
    press("All");
    expect(window.location.pathname + window.location.search).toBe("/files");
  });

  it("is as at first where the address says something that there is not", async () => {
    window.history.replaceState(null, "", "/files?type=Sound&sort=toString");
    await open();
    expect(opened()).toEqual(["Open Study skills", "Open How memory works", "Open Old notes"]);
  });
});

describe("a file on a phone", () => {
  it("is its title, and under it on one line all that is said of it", async () => {
    await open();
    // jsdom has no sizes: what is left out on a phone, and what is there only on one, says so itself.
    const onAPhone = [...row("Study skills").cells].filter((cell) => !cell.classList.contains("max-sm:hidden"));
    expect(onAPhone).toHaveLength(2);
    expect(onAPhone[0].querySelector(".sm\\:hidden")).toHaveTextContent(/^Notes · 3 passages · .*\d.* · Shared with Everyone$/);
    expect(onAPhone[1]).toHaveTextContent("Ask");
  });
});

describe("a library without files", () => {
  beforeEach(() => { server.files = []; });

  it("says what to do and what will happen to a file, step by step", async () => {
    await open();
    expect(screen.getByText(paragraph(ADD_A_FILE))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Drop files here/ })).toHaveTextContent("Drop files here or click to browse");
    const steps = within(screen.getByRole("list", { name: "What happens to a file" })).getAllByRole("listitem");
    expect(steps.map((s) => within(s).getByRole("heading").textContent)).toEqual([STEPS.read.name, STEPS.cut.name, STEPS.embed.name, STEPS.store.name]);
    expect(steps[1]).toHaveTextContent(STEPS.cut.what);
    fireEvent.click(within(steps[1]).getByRole("button", { name: STEPS.cut.name }));
    expect(steps[1]).toHaveTextContent(STEPS.cut.how);
  });

  it("has its first file as soon as a text is pasted in", async () => {
    await open();
    press("Paste text instead");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Lecture 3" } });
    fireEvent.change(screen.getByLabelText("Text"), { target: { value: "Enzymes speed up reactions." } });
    await act(async () => press("Add to the library"));
    expect(opened()).toEqual(["Open Lecture 3"]);
    expect(screen.getByText(paragraph("1 file, 1 passage. Only you can search them."))).toBeInTheDocument();
  });

  it("is not taken for empty before the server has said so", async () => {
    server.keepWaiting("GET /documents");
    await open();
    expect(screen.getByText("Loading your files")).toBeInTheDocument();
    expect(screen.queryByText(paragraph(ADD_A_FILE))).toBeNull();
    expect(screen.queryByRole("button", { name: /^Drop files here|^Add files$/ })).toBeNull();
  });
});

describe("a load that failed", () => {
  it("is shown as a failure, not as an empty library, and can be tried again", async () => {
    server.refuse("GET /documents", "The server could not read its files.");
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("Your files could not be loaded");
    expect(screen.getByRole("alert")).toHaveTextContent("The server could not read its files.");
    expect(screen.queryByText(paragraph(ADD_A_FILE))).toBeNull();
    expect(screen.queryByRole("list", { name: "What happens to a file" })).toBeNull();

    await act(async () => press("Try again"));
    expect(screen.getByRole("alert")).toHaveTextContent("The server could not read its files.");

    server.keepWaiting("GET /documents");
    await act(async () => press("Try again"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Loading your files")).toBeInTheDocument();
  });

  it("gives way to the files once the server is back", async () => {
    server.refuse("GET /documents", "The server could not read its files.");
    await open();

    server.recover();
    await act(async () => press("Try again"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(opened()).toHaveLength(3);
  });

  it("is a failure too when the answer breaks off on its way", async () => {
    server.breakOff("GET /documents");
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("The connection broke before everything arrived. Check it, then try again.");
  });

  it("goes unnoticed when the server answers a moment later", async () => {
    // The app and the page each ask once as they open.
    server.refuse("GET /documents", "The server is starting.", 503, 1);
    await open();
    await waitFor(() => expect(opened()).toHaveLength(3));
    expect(screen.queryByRole("alert")).toBeNull();
    // The rest of the app has them too.
    await waitFor(() => expect(screen.getByTestId("app")).toHaveTextContent("of 3"));
  });
});

describe("a status that did not come", () => {
  const SAID = "The library could not be checked, so files may be missing here";

  it("is said of an empty library, which may only look empty, and asked for again", async () => {
    server.files = [];
    server.refuse("GET /status", "The server is starting.", 503);
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent(`${SAID}The server is starting.`);
    expect(screen.getByText(paragraph(ADD_A_FILE))).toBeInTheDocument(); // adding works all the same

    server.recover();
    await act(async () => press("Try again"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is said over the files too, and only once the last request for it has failed", async () => {
    server.refuse("GET /status", "The server is starting.", 503, 1);
    const { unmount } = await open();
    await waitFor(() => expect(opened()).toHaveLength(3));
    expect(screen.queryByText(SAID)).toBeNull();
    unmount();
    server.refuse("GET /status", "The server is starting.", 503);
    await open();
    expect(screen.getByText(SAID)).toBeInTheDocument();
    expect(opened()).toHaveLength(3);
  });

  it("is not a second problem beside a list that could not be read", async () => {
    await open();
    server.refuse("GET /status", "The server is starting.", 503);
    server.refuse("GET /documents", "The server is starting.", 503);
    await act(async () => press("Refresh"));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
});

describe("deleting every file", () => {
  it("is not there for someone who is not signed in", async () => {
    who.user = null as unknown as Who;
    await open();
    expect(opened()).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Delete all files" })).toBeNull();
  });

  const panel = () => screen.getByRole("region", { name: /^Delete (all|every) files?$/ });

  // The same panel, in the same words, for a member and for the admin: only their own files go, and other people's stay.
  describe.each<[string, { is_admin: boolean; can_delete?: boolean }]>([
    ["a member", { is_admin: false }],
    ["the admin", { is_admin: true, can_delete: false }],
  ])("by %s of a server people sign in to", (_, role) => {
    const [MINE, AS_IT_IS] = [[MEMORY, NOTES], "Removes every file of yours. Other people’s files stay. This can’t be undone."];

    beforeEach(() => {
      who.user = { ...who.user, ...role };
      server.isAdmin = role.is_admin;
      server.others = 5;
      server.files = [...MINE];
    });

    it("speaks of their own files only, says how many go, and takes a second press", async () => {
      await open();
      expect(panel()).toHaveAccessibleName("Delete all files");
      expect(panel()).toHaveTextContent(AS_IT_IS);
      press("Delete all files");
      expect(screen.getByText("Delete your 2 files?")).toBeInTheDocument();
      expect(panel().textContent).not.toMatch(/on this server|belongs? to other people|shared/);
      press("Keep them");
      expect(screen.queryByRole("button", { name: "Delete them" })).toBeNull();
      expect(server.requests("DELETE", "/index")).toHaveLength(0);

      press("Ask about How memory works");
      press("Delete all files");
      await act(async () => press("Delete them"));
      expect(server.requests("DELETE", "/index").map((s) => s.query.get("confirm"))).toEqual(["true"]);
      expect(screen.getByText("Your files were deleted")).toBeInTheDocument();
      expect(screen.getByTestId("app")).toHaveTextContent("Looks in all of 0");
      expect(screen.getByText(paragraph(ADD_A_FILE))).toBeInTheDocument();
    });

    it("puts the question as the name of a group, the keyboard on the safe answer, and gives it back", async () => {
      await open();
      press("Delete all files");
      expect(screen.getByRole("group", { name: "Delete your 2 files?" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Keep them" })).toHaveFocus();
      fireEvent.keyDown(screen.getByRole("button", { name: "Keep them" }), { key: "Escape" });
      expect(screen.queryByRole("group", { name: "Delete your 2 files?" })).toBeNull();
      expect(screen.getByRole("button", { name: "Delete all files" })).toHaveFocus();
    });

    it("leaves the keyboard on the page when the panel goes with the last file", async () => {
      document.body.insertAdjacentHTML("afterbegin", '<main id="main" tabindex="-1"></main>');
      await open();
      press("Delete all files");
      screen.getByRole("button", { name: "Delete them" }).focus();
      await act(async () => press("Delete them"));
      expect(document.getElementById("main")).toHaveFocus();
      document.getElementById("main")!.remove();
    });

    it("says one file as one", async () => {
      server.files = [MEMORY];
      await open();
      press("Delete all files");
      expect(screen.getByText("Delete your 1 file?")).toBeInTheDocument();
    });

    it("says so when stored indexes may still hold their text", async () => {
      server.notCleaned = 2;
      await open();
      press("Delete all files");
      await act(async () => press("Delete them"));
      expect(screen.getByText("Your files were deleted. 2 places on the server could not be cleaned and may still hold their text. The server’s log says which.")).toBeInTheDocument();
      expect(screen.queryByText("Your files were deleted")).toBeNull();
    });
  });

  describe("by the admin where nobody signs in", () => {
    beforeEach(() => {
      who.user = { ...who.user, is_admin: true, can_delete: true };
      server.isAdmin = true;
      server.others = 5;
    });

    it("says that everything on the server goes, how many files and whose they are, and takes a second press", async () => {
      await open();
      expect(panel()).toHaveAccessibleName("Delete every file");
      expect(panel()).toHaveTextContent("Removes every file on this server, other people’s too. This can’t be undone.");
      press("Delete all files");
      expect(screen.getByText(/^Delete all 8 files on this server\?/)).toHaveTextContent("5 files of those belong to other people.");
      press("Keep them");
      expect(screen.queryByRole("button", { name: "Delete everything" })).toBeNull();
      expect(server.requests("DELETE", "/index")).toHaveLength(0);

      press("Ask about How memory works");
      press("Delete all files");
      await act(async () => press("Delete everything"));
      expect(server.requests("DELETE", "/index").map((s) => s.query.get("confirm"))).toEqual(["true"]);
      expect(screen.getByText("Every file was deleted")).toBeInTheDocument();
      expect(screen.getByTestId("app")).toHaveTextContent("Looks in all of 0");
      expect(screen.getByText(paragraph(ADD_A_FILE))).toBeInTheDocument();
    });

    it("says so when stored indexes may still hold their text", async () => {
      server.notCleaned = 2;
      await open();
      press("Delete all files");
      await act(async () => press("Delete everything"));
      expect(screen.getByText("Every file was deleted from the library. 2 places on the server could not be cleaned and may still hold their text. The server’s log says which.")).toBeInTheDocument();
      expect(screen.queryByText("Every file was deleted")).toBeNull();
    });

    it("says that they are gone once the list is empty", async () => {
      await open();
      press("Delete all files");
      const answerNow = server.holdBack("GET /documents");
      await act(async () => press("Delete everything"));
      expect(server.requests("DELETE", "/index")).toHaveLength(1);
      expect(screen.queryByText("Every file was deleted")).toBeNull();
      answerNow();
      expect(await screen.findByText("Every file was deleted")).toBeInTheDocument();
      expect(screen.getByText(paragraph(ADD_A_FILE))).toBeInTheDocument();
    });

    it("keeps the files on the page and says why when it did not work", async () => {
      server.refuse("DELETE /index", "The index is being rebuilt.", 409);
      await open();
      press("Delete all files");
      await act(async () => press("Delete everything"));
      expect(screen.getByText("The index is being rebuilt.")).toBeInTheDocument();
      expect(opened()).toHaveLength(3);
    });
  });
});

it("breaks none of the rules of accessibility that a program can tell, with files and without", async () => {
  const { unmount } = await open();
  await expectAccessible();
  unmount();
  server.files = [];
  await open();
  await expectAccessible();
});
