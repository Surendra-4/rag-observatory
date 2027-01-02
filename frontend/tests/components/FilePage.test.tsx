import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FileRoute, { metadata } from "@/app/files/[id]/page";
import Loading from "@/app/files/[id]/loading";
import { ToastProvider } from "@/components/ui/Toast";
import { studyApi } from "@/lib/api";
import type { ChunkPreviewRequest } from "@/lib/api/study";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { PREVIEW_WAIT_MS } from "@/lib/hooks/useChunkPreview";
import { STEPS } from "@/lib/learn/steps";
import { learnHref } from "@/lib/learn/terms";
import { count } from "@/lib/usage";
import { signInAs } from "../setup/accountServer";
import { FilesServer, SETUP, plainPassages, type StoredFile } from "../setup/filesServer";

vi.mock("@/lib/usage", async (original) => ({ ...(await original<typeof import("@/lib/usage")>()), count: vi.fn() }));

const who = vi.hoisted(() => ({ user: { id: "", email: "sam@example.com", is_admin: false } }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => who }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/files/doc_memory" }));

const MEMORY: StoredFile = {
  id: "doc_memory", name: "How memory works.pdf", format: "pdf", added: 1_760_000_000,
  passages: [
    { page: 1, text: "Memory has three steps. Encoding comes first. Storage keeps it." },
    { page: 1, text: "first. Storage keeps it. Retrieval gets it back." },
    { page: 2, text: "it back. Sleep helps, and so does repetition." },
  ],
};
const BEGINNING = "Memory has three steps. Encoding comes first. Storage keeps it. Retrieval gets it back.\n\nit back. Sleep helps, and so does repetition.";
const SKILLS: StoredFile = { id: "doc_skills", name: "Study skills.md", format: "markdown", passages: plainPassages(1), shared: true };

let server: FilesServer;
let people = 0;
/** Whether the end of a list is in sight, as the browser would say. */
let inSight: boolean;
let watched: Array<() => void>;

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  who.user = { ...who.user, id: `person-${++people}`, is_admin: false };
  signInAs(who.user.id); // so that nothing the server told the person before is still kept
  server = new FilesServer([MEMORY, SKILLS]);
  [inSight, watched] = [false, []];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private tell: (seen: Array<{ isIntersecting: boolean }>) => void) {}
    private look = () => this.tell([{ isIntersecting: inSight }]);
    observe() { watched.push(this.look); this.look(); }
    unobserve() {} // which the links of Next call
    disconnect() { watched = watched.filter((w) => w !== this.look); }
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  router.push.mockClear();
  router.replace.mockClear();
});

function LookIn() {
  const { lookIn, setLookIn } = useAsk();
  return <button type="button" onClick={() => setLookIn("doc_skills")}>Looking in {lookIn ?? "all files"}</button>;
}

/** Lets everything come in that is due within `ms`. */
const settle = (ms = 20) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function open(id = "doc_memory") {
  const page = await FileRoute({ params: Promise.resolve({ id }) });
  const view = render(<ToastProvider><AskProvider>{page}<LookIn /></AskProvider></ToastProvider>);
  await settle();
  return view;
}

const button = (name: string) => screen.getByRole("button", { name });
const press = async (name: string) => { fireEvent.click(button(name)); await settle(); };
const title = () => screen.getByRole("heading", { level: 1 });
const step = (name: string) => screen.getByRole("heading", { level: 3, name }).closest("li")!;

describe("the top of a file's page", () => {
  it("says what the file is and who can search it", async () => {
    await open();
    expect(title()).toHaveTextContent("How memory works");
    expect(title().firstElementChild).toHaveAttribute("dir", "auto");
    expect(document.title).toBe("How memory works · The RAG Observatory");
    // Next puts a title of the route in place after the page, over the one the page gave.
    expect(metadata.title.absolute).toBe("");
    // The word "passages" explains itself, so the line is read as a whole.
    expect(screen.getByText((_, element) => element?.tagName === "P" && /^PDF · 3 passages · added /.test(element.textContent ?? ""))).toBeInTheDocument();
    expect(screen.getByText("Only you can search it.")).toBeInTheDocument();
  });

  it("asks about this file, from the top and from the last step", async () => {
    await open();
    await press("Store for searching");
    for (const ask of screen.getAllByRole("button", { name: "Ask about this file" })) {
      router.push.mockClear();
      fireEvent.click(screen.getByText(/^Looking in/)); // which chooses another file
      expect(screen.getByText("Looking in doc_skills")).toBeInTheDocument();
      fireEvent.click(ask);
      expect(router.push).toHaveBeenCalledWith("/ask");
      expect(screen.getByText("Looking in doc_memory")).toBeInTheDocument();
    }
  });

  it("stands as soon as the library knows the file, while its steps are still on their way", async () => {
    server.keepWaiting("GET /documents/doc_memory");
    await open();
    expect(title()).toHaveTextContent("How memory works");
    expect(screen.getByText("Loading what happened to this file")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "What happened to this file" })).toBeNull();
  });

  it("is there from the file's own answer when the library has not come", async () => {
    server.keepWaiting("GET /documents");
    await open();
    expect(title()).toHaveTextContent("How memory works");
    expect(screen.getByText("Only you can search it.")).toBeInTheDocument();
    expect(button("Delete")).toBeInTheDocument();
  });

  it.each([[false, 0], [true, 1]])("offers to delete a shared file to the admin alone, also when only the file itself has answered (%#)", async (isAdmin, buttons) => {
    who.user.is_admin = server.isAdmin = isAdmin;
    server.keepWaiting("GET /documents");
    await open("doc_skills");
    expect(screen.getByText(/^Everyone on this server can search it\./)).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: "Delete" })).toHaveLength(buttons);
  });
});

describe("a file that cannot be shown", () => {
  it("is not found when it does not exist or is someone else's, and the page leads back", async () => {
    await open("doc_of_someone_else");
    expect(title()).toHaveTextContent("File not found");
    expect(document.title).toBe("File not found · The RAG Observatory");
    expect(screen.getByText("It may have been deleted, or it belongs to someone else.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See your files" })).toHaveAttribute("href", "/files");
    expect(screen.queryByRole("button", { name: "Ask about this file" })).toBeNull();
  });

  it("is not found either when it was deleted elsewhere and this browser still lists it", async () => {
    server.refuse("GET /documents/doc_memory", "No such document.", 404);
    await open();
    expect(title()).toHaveTextContent("File not found");
  });

  it("says that it failed when the server did, and opens on another try", async () => {
    server.refuse("GET /documents", "The server is down.");
    server.refuse("GET /documents/doc_memory", "The server is down.");
    await open();
    expect(title()).toHaveTextContent("This file could not be opened");
    expect(screen.getByRole("alert")).toHaveTextContent("The server is down.");
    expect(screen.getByRole("link", { name: "See your files" })).toHaveAttribute("href", "/files");
    server.recover();
    await press("Try again");
    expect(title()).toHaveTextContent("How memory works");
  });

  it("keeps its name on the page when only its steps failed", async () => {
    server.refuse("GET /documents/doc_memory", "The server is busy.", 503);
    await open();
    expect(title()).toHaveTextContent("How memory works");
    expect(screen.getByRole("alert")).toHaveTextContent("What happened to this file could not be loaded");
    expect(screen.getByRole("alert")).toHaveTextContent("The server is busy.");
    server.recover();
    await press("Try again");
    expect(screen.getByRole("list", { name: "What happened to this file" })).toBeInTheDocument();
  });

  it("shows the shape of the page while nothing of it is known, from the moment it is pressed", async () => {
    server.keepWaiting("GET /documents");
    server.keepWaiting("GET /documents/doc_memory");
    const { unmount } = await open();
    expect(screen.getByText("Opening the file")).toBeInTheDocument();
    expect(screen.queryByRole("heading")).toBeNull();
    unmount();
    render(<Loading />);
    expect(screen.getByRole("status")).toHaveTextContent("Opening the file");
  });

  it("says the file's name once it is there, as the page was announced before it was known", async () => {
    const answers = [server.holdBack("GET /documents"), server.holdBack("GET /documents/doc_memory")];
    await open(); // the empty page, which is named "File"
    const heard = () => screen.getAllByRole("status").map((region) => region.textContent).join(" ");
    expect(heard()).not.toContain("How memory works.pdf");
    answers.forEach((answer) => answer());
    await settle();
    expect(heard()).toContain("How memory works.pdf");
  });
});

describe("deleting a file", () => {
  const foot = () => screen.getByRole("region", { name: "Delete this file" });

  it("says what goes with it, takes two presses, and then goes back to the files", async () => {
    await open();
    await press("Ask about this file");
    expect(foot()).toHaveTextContent("Its 3 passages go with it. This can’t be undone.");
    await press("Delete");
    expect(server.requests("DELETE", "/documents/doc_memory")).toHaveLength(0);
    fireEvent.keyDown(button("Delete file"), { key: "Escape" }); // it is kept after all
    expect(button("Delete")).toBeInTheDocument();
    expect(server.requests("DELETE", "/documents/doc_memory")).toHaveLength(0);

    const listed = server.requests("GET", "/documents").length;
    await press("Delete");
    await press("Delete file");
    expect(server.requests("DELETE", "/documents/doc_memory")).toHaveLength(1);
    expect(router.replace).toHaveBeenCalledWith("/files");
    expect(screen.getByText("File deleted")).toBeInTheDocument();
    expect(server.requests("GET", "/documents")).toHaveLength(listed + 1);
    expect(screen.getByText("Looking in all files")).toBeInTheDocument();
  });

  it("leaves the keyboard on the page that takes its place, not nowhere", async () => {
    document.body.insertAdjacentHTML("afterbegin", '<main id="main" tabindex="-1"></main>');
    await open();
    await press("Delete");
    button("Delete file").focus();
    await press("Delete file");
    expect(document.getElementById("main")).toHaveFocus();
    document.getElementById("main")!.remove();
  });

  it.each([[1, "1 place"], [2, "2 places"]])("says so when %i places on the server may still hold its text", async (left, those) => {
    server.notCleaned = left;
    await open();
    await press("Delete");
    await press("Delete file");
    expect(router.replace).toHaveBeenCalledWith("/files");
    expect(screen.getByText(`Deleted from the library. ${those} on the server could not be cleaned and may still hold its text. The server’s log says which.`)).toBeInTheDocument();
    expect(screen.queryByText("File deleted")).toBeNull();
  });

  it("goes back to the files once their list is without it, or could not be read", async () => {
    await open();
    await press("Delete");
    server.refuse("GET /documents", "The server is busy.", 503);
    const answerNow = server.holdBack("GET /documents");
    await press("Delete file");
    expect(server.requests("DELETE", "/documents/doc_memory")).toHaveLength(1);
    expect(router.replace).not.toHaveBeenCalled();
    answerNow();
    await settle();
    expect(router.replace).toHaveBeenCalledWith("/files");
    expect(screen.getByText("File deleted")).toBeInTheDocument();
  });

  it("leaves the search as it was when that looks in another file", async () => {
    await open();
    await press("Looking in all files");
    await press("Delete");
    await press("Delete file");
    expect(screen.getByText("Looking in doc_skills")).toBeInTheDocument();
  });

  it("says why it did not work, and can be tried again", async () => {
    server.refuse("DELETE /documents/doc_memory", "The index is being rebuilt.", 409);
    await open();
    await press("Delete");
    await press("Delete file");
    expect(within(foot()).getByRole("alert")).toHaveTextContent("The index is being rebuilt.");
    expect(router.replace).not.toHaveBeenCalled();
    server.recover();
    await press("Delete");
    await press("Delete file");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(router.replace).toHaveBeenCalledWith("/files");
  });

  it("says that it failed also when the page was left before the server answered", async () => {
    server.refuse("DELETE /documents/doc_memory", "The index is being rebuilt.", 409);
    const answerNow = server.holdBack("DELETE /documents/doc_memory");
    const { rerender } = await open();
    await press("Delete");
    await press("Delete file");
    rerender(<ToastProvider><AskProvider><p>Another room</p><LookIn /></AskProvider></ToastProvider>);
    answerNow();
    await settle();
    expect(screen.getByText("“How memory works” was not deleted. The index is being rebuilt.")).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("leaves someone where they have gone to meanwhile, and still says that the file is gone", async () => {
    const answerNow = server.holdBack("DELETE /documents/doc_memory");
    const { rerender } = await open();
    await press("Delete");
    await press("Delete file");
    rerender(<ToastProvider><AskProvider><p>Another room</p><LookIn /></AskProvider></ToastProvider>);
    const listed = server.requests("GET", "/documents").length;
    answerNow();
    await settle();
    expect(screen.getByText("File deleted")).toBeInTheDocument();
    expect(server.requests("GET", "/documents")).toHaveLength(listed + 1);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("is not for a member when the file is shared", async () => {
    await open("doc_skills");
    expect(screen.getByText("Everyone on this server can search it. Only the admin can delete it.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });

  it("tells the admin that a shared file goes for everyone", async () => {
    who.user.is_admin = server.isAdmin = true;
    await open("doc_skills");
    expect(screen.getByText("Everyone on this server can search it.")).toBeInTheDocument();
    expect(foot()).toHaveTextContent("Its 1 passage goes with it, for everyone. This can’t be undone.");
  });
});

describe("what happened to a file", () => {
  it("counts once that someone looked into its steps, however many they open, and not which file it was", async () => {
    vi.mocked(count).mockClear();
    await open();
    expect(count).not.toHaveBeenCalled();
    await press(STEPS.read.name);
    await press(STEPS.read.name);
    await press("Open every step");
    expect(vi.mocked(count).mock.calls).toEqual([["steps_opened", { kind: "file" }]]);
  });

  it("is four steps, each saying in a line what came out of it, closed until they are pressed", async () => {
    await open();
    const characters = MEMORY.passages.reduce((n, p) => n + p.text.length, 0);
    const steps = within(screen.getByRole("list", { name: "What happened to this file" })).getAllByRole("listitem");
    expect(steps.map((s) => within(s).getByRole("heading").textContent)).toEqual([STEPS.read.name, STEPS.cut.name, STEPS.embed.name, STEPS.store.name]);
    for (const { name } of [STEPS.read, STEPS.cut, STEPS.embed, STEPS.store]) expect(button(name)).toHaveAttribute("aria-expanded", "false");
    expect(steps[0]).toHaveTextContent(`2 pages gave text: ${characters} characters`);
    expect(steps[1]).toHaveTextContent("3 passages of 45 to 63 characters");
    expect(steps[2]).toHaveTextContent("Each passage became 384 numbers");
    expect(steps[3]).toHaveTextContent("Ready: it can be found by its words and by its meaning");
    // Nothing is fetched for a step that nobody has opened, nor for the map before it is asked for.
    expect(server.requests("GET", "/lab/vectors")).toHaveLength(0);
  });

  it.each(["read", "embed", "store"] as const)("has beside what the step “%s” does, in one sentence, a setting, something to try and the way to more", async (id) => {
    await open();
    await press(STEPS[id].name);
    const { name, what, how, look, inShort, tryThis } = STEPS[id];
    const does = within(step(name)).getByText(what);
    const [side, notes, ...more] = does.parentElement!.parentElement!.children;
    expect(side.firstElementChild).toBe(does);
    expect(more).toEqual([]);
    expect(notes.textContent!.startsWith(`Setting${inShort}`)).toBe(true);
    expect(notes).toHaveTextContent(`Try this${tryThis}`);
    expect(notes).toHaveTextContent(/How it works$/);
    expect(within(notes as HTMLElement).getByRole("link", { name: `How it works: ${name}` })).toHaveAttribute("href", learnHref(`step-${id}`));
    for (const elsewhere of [how, look]) expect(step(name)).not.toHaveTextContent(elsewhere);
  });

  it("says once what is missing when the server’s settings did not come, and has it after another try", async () => {
    server.refuse("GET /study/setup", "The server is busy.", 503);
    await open();
    for (const id of ["read", "embed", "store"] as const) await press(STEPS[id].name);
    expect(screen.getByRole("alert")).toHaveTextContent("This server’s settings could not be loaded, so its model and its limits are missing here");
    expect(screen.getByRole("alert")).toHaveTextContent("The server is busy.");
    server.recover();
    await press("Try again");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(step(STEPS.read.name)).toHaveTextContent("This server takes files up to 32 MB.");
    expect(step(STEPS.embed.name)).toHaveTextContent("Each passage became 384 numbers");
    expect(step(STEPS.store.name)).toHaveTextContent("This one allows 1,000 passages for each person and 3,000 in all.");
  });

  it("speaks of one passage, and of no pages, where that is what there is", async () => {
    await open("doc_skills");
    expect(step(STEPS.read.name)).toHaveTextContent("37 characters of text");
    expect(step(STEPS.cut.name)).toHaveTextContent("1 passage of 37 characters");
    expect(step(STEPS.embed.name)).toHaveTextContent("The passage became 384 numbers");
  });

  it("calls the sheets of a workbook sheets", async () => {
    server.files = [{ ...MEMORY, name: "Marks.xlsx", format: "xlsx" }];
    await open();
    expect(step(STEPS.read.name)).toHaveTextContent("2 sheets gave text");
    expect(within(screen.getByRole("list", { name: "The passages of this file" })).getAllByRole("listitem")[0]).toHaveTextContent("Sheet 1, 63 characters");
  });

  it("does not guess how many numbers there are before the server has said", async () => {
    server.keepWaiting("GET /study/setup");
    await open();
    expect(step(STEPS.embed.name)).toHaveTextContent("Each passage became a list of numbers");
  });

  it("comes up as it was left the last time, for every file", async () => {
    const { unmount } = await open();
    await press(STEPS.read.name);
    expect(window.localStorage.getItem("rag_steps_file")).toBe('{"read":true}'); // named on the Privacy page
    unmount();
    await open("doc_skills");
    expect(button(STEPS.read.name)).toHaveAttribute("aria-expanded", "true");
    expect(button(STEPS.cut.name)).toHaveAttribute("aria-expanded", "false");
  });
});

describe("reading the file", () => {
  const fact = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling;

  it("says how it was read and which pages are counted", async () => {
    await open();
    await press(STEPS.read.name);
    const read = step(STEPS.read.name);
    expect(read).toHaveTextContent("The text of each page was taken out. Pictures are not read, and neither is text inside them.");
    expect(fact("Pages that gave text")).toHaveTextContent("2Blank and scanned pages are not counted.");
    expect(fact("Characters")).toHaveTextContent("156Text that two passages share counts twice.");
    expect(fact("From")).toHaveTextContent("Uploaded");
    expect(fact("Added")).toHaveTextContent(/\d/);
    expect(fact("ID")).toHaveTextContent("doc_memory");
    expect(read).toHaveTextContent("This server takes files up to 32 MB.");
    expect(read).toHaveTextContent(STEPS.read.tryThis);
  });

  it("says that where it came from could not be loaded when the list of files fails, why, and asks again", async () => {
    server.refuse("GET /documents", "The server could not read its files.");
    await open();
    await press(STEPS.read.name);
    expect(fact("From")).toHaveTextContent("Could not be loaded. Try againThe server could not read its files.");
    server.recover();
    await press("Try again");
    expect(fact("From")).toHaveTextContent(/^Uploaded$/);
  });

  it("does not leave out where it came from while that is on its way", async () => {
    server.keepWaiting("GET /documents");
    await open();
    await press(STEPS.read.name);
    expect(fact("From")).toHaveTextContent("Loading");
  });

  it("says of pasted text that there was no file, and leaves out what only a file has", async () => {
    server.files = [{ id: "doc_memory", name: "My notes", format: null, passages: plainPassages(1), source: null }];
    await open();
    await press(STEPS.read.name);
    const read = step(STEPS.read.name);
    expect(read).toHaveTextContent("This was typed or pasted in, so there was no file to read.");
    expect(fact("From")).toHaveTextContent("Pasted text");
    expect(fact("Characters")).not.toHaveTextContent("counts twice"); // there is only one passage
    expect(screen.queryByText("Pages that gave text")).toBeNull();
    expect(screen.queryByText("Added", { selector: "dt" })).toBeNull();
    expect(read).not.toHaveTextContent(STEPS.read.tryThis);
  });
});

describe("the strip that shows how a file was cut", () => {
  const strip = () => screen.getByRole("slider", { name: "Passage" });
  const shown = () => within(screen.getByRole("list", { name: "The passages of this file" })).getAllByRole("listitem").map((passage) => passage.querySelector("p")!.textContent);
  /** Of the one that is filled in: where it begins and how wide it is, as shares of the strip. */
  const filled = () => {
    const svg = strip().querySelector("svg")!;
    const width = Number(svg.getAttribute("viewBox")!.split(" ")[2]);
    const bar = svg.querySelector("rect.fill-accent")!;
    return [Number(bar.getAttribute("x")) / width, Number(bar.getAttribute("width")) / width];
  };

  it("is divided true to scale, with the chosen passage filled in", async () => {
    await open();
    expect(screen.getByRole("heading", { level: 2, name: "How it was cut" })).toBeInTheDocument();
    expect(screen.getByRole("figure")).toHaveAccessibleName("3 passages of 45 to 63 characters, drawn to scale. Press one to read it.");
    const lengths = MEMORY.passages.map((p) => p.text.length);
    const all = lengths.reduce((n, length) => n + length, 0);
    expect(strip()).toHaveAttribute("aria-valuetext", "Passage 1 of 3, page 1, 63 characters");
    expect(filled()[1]).toBeCloseTo(lengths[0] / all, 2);
    fireEvent.keyDown(strip(), { key: "ArrowRight" });
    expect(strip()).toHaveAttribute("aria-valuetext", "Passage 2 of 3, page 1, 48 characters");
    expect(filled()[0]).toBeCloseTo(lengths[0] / all, 2);
    expect(filled()[1]).toBeCloseTo(lengths[1] / all, 2);
  });

  it("chooses the passage that is read, by the keys, the buttons and a press", async () => {
    server.files = [{ ...MEMORY, passages: plainPassages(30) }];
    await open();
    expect(shown()).toEqual(["Passage 1", "Passage 2"]);
    expect(button("Previous passage")).toBeDisabled();
    fireEvent.keyDown(strip(), { key: "PageUp" });
    await press("Next passage");
    expect(shown()).toEqual(["Passage 12", "Passage 13"]);
    fireEvent.keyDown(strip(), { key: "End" });
    expect(strip()).toHaveAttribute("aria-valuenow", "30");
    expect(shown()).toEqual(["Passage 29", "Passage 30"]); // there is none after it
    expect(button("Next passage")).toBeDisabled();
    fireEvent.pointerDown(strip(), { button: 0, clientX: 0 });
    expect(strip()).toHaveAttribute("aria-valuenow", "1");
    // Out of the whole list one press leads to the chosen one too.
    await press("Show all");
    expect(shown()).toHaveLength(30);
    await press("Next passage");
    expect(shown()).toEqual(["Passage 2", "Passage 3"]);
  });

  it("is there for all of a longer file, which takes few requests, and reads any of it at once", async () => {
    server.files = [{ ...MEMORY, passages: plainPassages(400) }];
    await open();
    expect(server.requests("GET", "/documents/doc_memory/passages").map((s) => `${s.query.get("offset")}/${s.query.get("limit")}`)).toEqual(["0/50", "50/200", "250/200"]);
    fireEvent.keyDown(strip(), { key: "End" });
    expect(shown()).toEqual(["Passage 399", "Passage 400"]);
  });

  it("says what it draws in one piece, and why, where the rest did not come", async () => {
    server.files = [{ ...MEMORY, passages: plainPassages(400) }];
    const ask = studyApi.getDocumentPassages;
    vi.spyOn(studyApi, "getDocumentPassages").mockImplementation((id, page, signal) =>
      page?.limit === 200 ? Promise.reject(new Error("Too many passages were asked for.")) : ask(id, page, signal));
    await open();
    expect(screen.getByText("Passages 51 to 400 are drawn in one piece, because their lengths did not come. Too many passages were asked for.")).toBeInTheDocument();
    expect(strip()).toHaveAttribute("aria-valuemax", "50");
    expect(shown()).toEqual(["Passage 1", "Passage 2"]);
  });

  it("is a plain picture where there is only one passage", async () => {
    await open("doc_skills");
    expect(screen.getByRole("figure")).toHaveAccessibleName("1 passage of 37 characters, drawn to scale.");
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.queryByRole("button", { name: "Next passage" })).toBeNull();
  });
});

describe("a file on the map", () => {
  it("comes only when it is asked for, since it takes every vector", async () => {
    await open();
    expect(server.requests("GET", "/lab/vectors")).toHaveLength(0);
    fireEvent.click(button("Show the map"));
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    await settle();
    expect(server.requests("GET", "/lab/vectors").length).toBeGreaterThan(0);
  });

  it("is not offered where another model made its vectors", async () => {
    server.files = [{ ...MEMORY, wordsOnly: true }];
    await open();
    expect(screen.queryByRole("button", { name: "Show the map" })).toBeNull();
  });
});

describe("the passages of a file", () => {
  const whole = () => screen.getByRole("list", { name: "The passages of this file" });
  const list = () => within(whole()).getAllByRole("listitem");
  const text = (at: number) => list()[at].querySelector('p[dir="auto"]')!;
  /** Of the pages that the list has asked for. What the strip needs of a longer file comes in larger pieces. */
  const offsets = (id: string) => server.requests("GET", `/documents/${id}/passages`).filter((s) => s.query.get("limit") === "50").map((s) => s.query.get("offset"));

  it("are in order, each whole, with its number, its page and its length", async () => {
    await open();
    expect(list()).toHaveLength(3);
    expect(list()[0]).toHaveTextContent("Passage 1Page 1, 63 charactersMemory has three steps. Encoding comes first. Storage keeps it.");
    expect(list()[2]).toHaveTextContent("Passage 3Page 2, 45 charactersit back. Sleep helps, and so does repetition.");
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull(); // nothing is left out
  });

  it("say how much of a very long one is shown, of which the server sends only the beginning", async () => {
    const long = "All work and no play. ".repeat(1500);
    server.files = [{ ...MEMORY, passages: [{ page: 3, text: long }, { page: null, text: long }] }];
    await open();
    expect(list()[0]).toHaveTextContent(/^Passage 1Page 3, the first 20,000 of 33,000 characters/);
    expect(list()[1]).toHaveTextContent(/^Passage 2the first 20,000 of 33,000 characters/);
    expect(text(1).textContent).toHaveLength(20_000);
  });

  it("are two at first, with how many there are, until someone asks for all of them", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    server.files = [{ ...MEMORY, passages: plainPassages(7) }];
    await open();
    expect(list().map((passage) => passage.querySelector("p")!.textContent)).toEqual(["Passage 1", "Passage 2"]);
    expect(screen.getByText("2 of 7 passages are shown.")).toBeInTheDocument();
    await press("Show all");
    expect(list()).toHaveLength(7);
    expect(screen.getByText("All 7 passages are shown.")).toBeInTheDocument();
    expect(scrolled).not.toHaveBeenCalled();
    // Whoever is at the end of a long list goes back to its start, or the page would jump to somewhere below it.
    await press("Show fewer");
    expect(list()).toHaveLength(2);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled.mock.contexts[0]).toContainElement(whole());
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest", behavior: "smooth" });
  });

  it("scroll with the page, not in a frame of their own", async () => {
    await open();
    for (let element: Element | null = whole(); element; element = element.parentElement) {
      expect(element).not.toHaveAttribute("tabindex");
      expect(element.className).not.toMatch(/overflow-(y-)?(auto|scroll)/);
    }
  });

  it("are read without the line breaks of their page, and can be had as they are stored", async () => {
    const first = "Learning something is only the first step. To use it later you have to keep it, and\nthen find it again. Storage is keeping it.";
    const second = "Storage is keeping it. New memories pass through working memory, which holds only about\nfour things at a time.";
    server.files = [{ ...MEMORY, passages: [{ page: 1, text: first }, { page: 1, text: second }] }];
    await open();
    const repeated = () => within(list()[1]).getByText("Storage is keeping it.");
    expect(screen.getByRole("radio", { name: "For reading" })).toHaveAttribute("aria-checked", "true");
    expect(text(0).textContent).toBe(first.replace("\n", " "));
    expect(repeated()).toHaveClass("text-fg-muted");
    expect(screen.getByText(/^Line breaks that come from the width of the page are left out\./)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "As stored" }));
    expect(text(0).textContent).toBe(first);
    expect(text(0)).toHaveClass("whitespace-pre-wrap");
    expect(repeated()).toHaveClass("text-fg-muted");
    expect(text(1).textContent).toContain("New from here:  New memories pass through working memory, which holds only about\nfour things at a time.");
    expect(screen.queryByText(/^Line breaks that come/)).toBeNull();
  });

  it("have no such choice where every line was meant to be one", async () => {
    server.files = [{ ...MEMORY, format: "csv", passages: [{ page: null, text: "Biology,Paper 1,2027-05-11,09:00,105,Sports Hall,Yes\nChemistry,Paper 1,2027-05-18,09:00,105,Sports Hall,Yes" }] }];
    await open();
    expect(text(0).textContent).toContain("Yes\nChemistry");
    expect(screen.queryByRole("radiogroup", { name: "Line breaks" })).toBeNull();
  });

  it("draw what a passage repeats from the one before lighter, say so in words, and say why it is there", async () => {
    await open();
    const repeated = within(list()[1]).getByText("first. Storage keeps it.");
    expect(repeated).toHaveClass("text-fg-muted");
    expect(repeated).toHaveTextContent("Repeated from the passage before: first. Storage keeps it. New from here:");
    expect(repeated.parentElement).toHaveTextContent(/New from here: Retrieval gets it back\.$/);
    expect(repeated.parentElement).not.toHaveClass("text-fg-muted");
    // The next page starts afresh, even with the same words.
    expect(list()[2]).not.toHaveTextContent("Repeated from");
    expect(screen.getByText("Gray text is repeated from the passage before, so that what follows a cut keeps some of what came before it.")).toBeInTheDocument();
  });

  it("have nothing to say of repeated text when there is only one", async () => {
    await open("doc_skills");
    expect(list()).toHaveLength(1);
    expect(screen.queryByText(/^Gray text/)).toBeNull();
  });

  it("read in the direction of their own text, whatever is said beside it for a screen reader", async () => {
    await open();
    const text = within(list()[1]).getByText("first. Storage keeps it.").parentElement!;
    expect(text).toHaveAttribute("dir", "auto");
    for (const words of text.querySelectorAll(".sr-only")) expect(words).toHaveAttribute("dir", "ltr");
  });

  it("come with the sizes in force, and with the word that they are today's", async () => {
    server.sizes = { chunk_size: 800, overlap: 120 };
    await open();
    await press(STEPS.cut.name);
    const cut = step(STEPS.cut.name);
    expect(within(cut).getByText("Passage size", { selector: "dt" }).nextElementSibling).toHaveTextContent("800 characters");
    expect(within(cut).getByText("Overlap", { selector: "dt" }).nextElementSibling).toHaveTextContent("120 characters");
    expect(cut).toHaveTextContent("These are the sizes this server uses now. The ones used when this file was added are not stored.");
  });

  it("load as one scrolls, once all of them are asked for", async () => {
    server.files = [{ id: "doc_long", name: "Lessons.txt", format: "text", passages: plainPassages(120) }];
    inSight = true;
    await open("doc_long");
    expect(offsets("doc_long")).toEqual(["0"]);
    inSight = false;
    await press("Show all");
    expect(list()).toHaveLength(50);
    expect(screen.getByText("50 of 120 passages are shown.")).toBeInTheDocument();
    inSight = true;
    act(() => { for (const look of [...watched]) look(); });
    await settle();
    expect(list()).toHaveLength(120);
    expect(offsets("doc_long")).toEqual(["0", "50", "100"]);
  });

  it("say why they did not come, and come on another try", async () => {
    server.refuse("GET /documents/doc_memory/passages", "Too many requests. Try again in 20 seconds.", 429);
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("Too many requests. Try again in 20 seconds.");
    expect(screen.queryByText(/^Gray text/)).toBeNull(); // there is no text at all
    server.recover();
    await press("Try again");
    expect(list()).toHaveLength(3);
  });
});

describe("trying another cut", () => {
  const slider = (name: string) => screen.getByRole("slider", { name });
  const box = () => screen.getByRole("textbox", { name: "Text to cut" });
  const cuts = () => screen.getByRole("group", { name: "The text with its cuts" });
  const asked = () => server.requests("POST", "/study/chunk-preview").map((s) => s.body as ChunkPreviewRequest);
  /** The text as it is drawn, without the numbers and the words for a screen reader. */
  const withoutMarks = () => {
    const text = cuts().querySelector("p")!.cloneNode(true) as HTMLElement;
    for (const added of text.querySelectorAll(".sr-only, .bg-ink")) added.remove();
    return text.textContent;
  };
  const slide = async (name: string, value: number) => {
    fireEvent.change(slider(name), { target: { value: String(value) } });
    await settle(PREVIEW_WAIT_MS);
  };
  const write = async (text: string) => {
    fireEvent.change(box(), { target: { value: text } });
    await settle(PREVIEW_WAIT_MS);
  };

  async function openTrial() {
    await open();
    await press(STEPS.cut.name);
    await press("Try another cut");
    await settle(PREVIEW_WAIT_MS);
  }

  it("starts with the beginning of this file and today's sizes, and says that nothing stored changes", async () => {
    await openTrial();
    expect(screen.getByText("This is a trial. The stored file does not change, and nothing you write here is kept.")).toBeVisible();
    expect(box()).toHaveValue(BEGINNING);
    expect(slider("Passage size")).toHaveValue("500");
    expect(slider("Overlap")).toHaveValue("50");
    expect(asked()).toEqual([{ text: BEGINNING, chunk_size: 500, overlap: 50 }]);
    expect(screen.getByText("1 passage")).toBeInTheDocument();
    expect(screen.queryByText("Shaded text")).toBeNull(); // one passage shares nothing
    expect(cuts()).not.toHaveAttribute("tabindex"); // it scrolls with the page
  });

  it("says why the stored passages have other numbers, at their sizes and on their text only", async () => {
    const said = () => screen.queryByText(/^The stored passages have other numbers/)?.textContent;
    await openTrial(); // three passages on two pages, which make one here
    expect(said()).toBe("The stored passages have other numbers, because each page of the file was cut on its own.");
    await slide("Passage size", 100);
    expect(said()).toBeUndefined();
    await slide("Passage size", 500);
    await write("A text of my own.");
    expect(said()).toBeUndefined();
  });

  it("does not call an empty box the beginning of the file while that is on its way", async () => {
    server.keepWaiting("GET /documents/doc_memory/passages");
    await openTrial();
    expect(box()).toHaveValue("");
    expect(screen.queryByText(/^The beginning of this file\./)).toBeNull();
    expect(screen.getByText("Loading the beginning of this file")).toBeInTheDocument();
    expect(screen.queryByText("Write or paste a text to see how it would be cut.")).toBeNull();
  });

  it("says why the beginning of the file did not come, tries again, and cuts another text all the same", async () => {
    server.refuse("GET /documents/doc_memory/passages", "The server is busy.", 503);
    await openTrial();
    const trial = within(document.getElementById(button("Try another cut").getAttribute("aria-controls")!)!);
    expect(trial.getByRole("alert")).toHaveTextContent("The beginning of this file could not be loadedThe server is busy.");
    expect(screen.queryByText(/^The beginning of this file\./)).toBeNull();
    await write("A text of my own.");
    expect(trial.queryByRole("alert")).toBeNull();
    expect(screen.getByText("1 passage")).toBeInTheDocument();
    await write("");
    server.recover();
    fireEvent.click(trial.getByRole("button", { name: "Try again" }));
    await settle();
    await press("Use this file again");
    expect(box()).toHaveValue(BEGINNING);
  });

  it("opens only when it is pressed, and is brought into sight", async () => {
    const shown = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    await open();
    await press(STEPS.cut.name);
    expect(button("Try another cut")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("slider", { name: "Passage size" })).toBeNull();
    expect(shown).not.toHaveBeenCalled();
    await press("Try another cut");
    expect(button("Try another cut")).toHaveAttribute("aria-expanded", "true");
    expect(shown.mock.contexts).toEqual([document.getElementById(button("Try another cut").getAttribute("aria-controls")!)]);
    expect(shown).toHaveBeenCalledWith({ block: "nearest", behavior: "smooth" });
  });

  it("does not glide there for someone who asked for less motion", async () => {
    const shown = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query.includes("reduce"), media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
    await openTrial();
    expect(shown).toHaveBeenCalledWith({ block: "nearest", behavior: "auto" });
  });

  it("shows how many passages there would be, and the whole text with a number at every cut", async () => {
    await openTrial();
    await slide("Passage size", 50);
    await slide("Overlap", 10);
    expect(asked().at(-1)).toEqual({ text: BEGINNING, chunk_size: 50, overlap: 10 });
    expect(screen.getByText("3 passages")).toBeInTheDocument();
    expect(within(cuts()).getAllByText(/^\d+$/).map((mark) => mark.textContent)).toEqual(["Passage 1", "Passage 2", "Passage 3"]);
    // What two passages share is shaded, and said in words.
    const shared = within(cuts()).getAllByText("In the next one too:").map((words) => words.parentElement!);
    expect(shared).toHaveLength(2);
    expect(BEGINNING.slice(0, 50).trim().endsWith(shared[0].lastChild!.textContent!)).toBe(true);

    expect(withoutMarks()).toBe(BEGINNING);

    const spaced = "Ten chars ".repeat(15).trim(); // every cut falls on a space, which no passage has
    await write(spaced);
    expect(withoutMarks()).toBe(spaced);
  });

  it("sends the text as it is stored, and shows it without the line breaks of its page", async () => {
    const stored = "Learning something is only the first step. To use it later you have to keep it, and\nthen find it again. Storage is keeping it.";
    server.files = [{ ...MEMORY, passages: [{ page: 1, text: stored }] }];
    await openTrial();
    await slide("Passage size", 50);
    expect(box()).toHaveValue(stored);
    expect(asked().at(-1)).toMatchObject({ text: stored, chunk_size: 50 });
    expect(within(cuts()).getAllByText(/^\d+$/).length).toBeGreaterThan(2);
    expect(withoutMarks()).toBe(stored.replace("\n", " "));
  });

  it("shades nothing, and explains no shading, without an overlap", async () => {
    await openTrial();
    await slide("Passage size", 50);
    expect(screen.getByText("Shaded text")).toBeInTheDocument();
    await slide("Overlap", 0);
    expect(within(cuts()).queryByText("In the next one too:")).toBeNull();
    expect(screen.queryByText("Shaded text")).toBeNull();
  });

  it("holds the overlap at half of the passage size, and gives it back when there is room again", async () => {
    server.sizes = { chunk_size: 500, overlap: 200 };
    await openTrial();
    await slide("Passage size", 100);
    expect(slider("Overlap")).toHaveValue("50");
    expect(slider("Overlap")).toHaveAttribute("max", "50");
    expect(asked().at(-1)).toMatchObject({ chunk_size: 100, overlap: 50 });
    await slide("Passage size", 1000);
    expect(asked().at(-1)).toMatchObject({ chunk_size: 1000, overlap: 200 });
  });

  it("goes as far as the server allows, and reaches sizes that are not round", async () => {
    server.sizes = { chunk_size: 512, overlap: 64 };
    await openTrial();
    expect(slider("Passage size")).toHaveAttribute("min", "50");
    expect(slider("Passage size")).toHaveAttribute("max", "4000");
    expect(asked().at(-1)).toMatchObject({ chunk_size: 512, overlap: 64 });
    await slide("Passage size", 1000);
    await slide("Overlap", 100);
    for (const suggested of ["Suggested: 512 characters", "Suggested: 64 characters"]) await press(suggested);
    await settle(PREVIEW_WAIT_MS);
    expect(asked().at(-1)).toMatchObject({ chunk_size: 512, overlap: 64 });
  });

  it("takes another text, and goes back to the one of this file", async () => {
    await openTrial();
    expect(screen.queryByRole("button", { name: "Use this file again" })).toBeNull();
    expect(screen.getByText("The beginning of this file. Change it, or paste another text.")).toBeInTheDocument();
    await write("A text of my own.");
    expect(screen.queryByText(/^The beginning of this file/)).toBeNull();
    expect(asked().at(-1)).toMatchObject({ text: "A text of my own." });
    expect(cuts()).toHaveTextContent("A text of my own.");
    await press("Use this file again");
    expect(box()).toHaveValue(BEGINNING);
    // It went to the server once, to be cut, and nowhere else.
    expect(server.sent.filter((s) => JSON.stringify(s.body ?? "").includes("A text of my own.")).map((s) => s.path)).toEqual(["/api/v1/study/chunk-preview"]);
  });

  it("asks for a text when there is none", async () => {
    await openTrial();
    const before = asked().length;
    await write("");
    expect(screen.getByText("Write or paste a text to see how it would be cut.")).toBeInTheDocument();
    expect(asked()).toHaveLength(before);
  });

  it("does not send a text that is too long, and says how long it may be", async () => {
    await openTrial();
    const before = asked().length;
    await write("a".repeat(200_001));
    expect(screen.getByText("This text has 200,001 characters. The most that can be tried is 200,000.")).toBeInTheDocument();
    expect(box()).toBeInvalid();
    expect(asked()).toHaveLength(before);
  });

  it("draws the first passages of a long text, and all of them for whoever asks", async () => {
    await openTrial();
    await write("Ten chars ".repeat(500).trim());
    await slide("Passage size", 50);
    const marks = () => within(cuts()).getAllByText(/^\d+$/).length;
    expect(screen.getByText("100 passages")).toBeInTheDocument();
    expect(marks()).toBe(17);
    expect(screen.getByText("17 of 100 passages are shown.")).toBeInTheDocument();
    await press("Show all");
    expect(marks()).toBe(100);
    expect(screen.getByText("All 100 passages are shown.")).toBeInTheDocument();
    // However long the passages are, there is a cut to see.
    await press("Show fewer");
    await slide("Passage size", 2000);
    expect(marks()).toBe(3); // of three: a button for one more would be of no use
    await slide("Passage size", 1000);
    expect(marks()).toBe(2);
    expect(screen.getByText("2 of 5 passages are shown.")).toBeInTheDocument();
  });

  it("says why it was refused, and tries again when told to", async () => {
    server.refuse("POST /study/chunk-preview", "Too many previews. Try again in 20 seconds.", 429);
    await openTrial();
    expect(screen.getByRole("alert")).toHaveTextContent("Too many previews. Try again in 20 seconds.");
    server.recover();
    await press("Try again");
    await settle(PREVIEW_WAIT_MS);
    expect(screen.getByText("1 passage")).toBeInTheDocument();
  });

  it("is as it was left when it is closed and opened again", async () => {
    await openTrial();
    await slide("Passage size", 200);
    await press("Try another cut");
    expect(screen.getByLabelText("Passage size")).not.toBeVisible();
    await press("Try another cut");
    expect(slider("Passage size")).toHaveValue("200");
  });
});

describe("the vectors of a file", () => {
  const strip = () => screen.getByRole("figure", { name: /^The vector/ });
  const wanted = () => server.requests("GET", "/lab/vectors").map((s) => `${s.query.get("document_ids")} ${s.query.get("offset")}/${s.query.get("limit")}`);

  it("are drawn one at a time, with the passage each stands for", async () => {
    await open();
    await press(STEPS.embed.name);
    expect(strip()).toHaveAccessibleName("The vector of passage 1");
    expect(strip()).toHaveTextContent(/^4 numbers/);
    expect(step(STEPS.embed.name)).toHaveTextContent("Memory has three steps. Encodi…");
    expect(button("The passage before")).toBeDisabled();

    await press("The next passage");
    expect(strip()).toHaveAccessibleName("The vector of passage 2");
    expect(step(STEPS.embed.name)).toHaveTextContent("2 of 3");
    await press("The next passage");
    expect(button("The next passage")).toBeDisabled();
    await press("The passage before");
    expect(strip()).toHaveAccessibleName("The vector of passage 2");
    expect(wanted()).toEqual(["doc_memory 0/1", "doc_memory 1/1", "doc_memory 2/1", "doc_memory 1/1"]);
  });

  it("come with the model that made them, and a way to the map", async () => {
    await open();
    await press(STEPS.embed.name);
    const embed = step(STEPS.embed.name);
    expect(within(embed).getByText("Model", { selector: "dt" }).nextElementSibling).toHaveTextContent("all-MiniLM-L6-v2");
    expect(within(embed).getByText("Numbers per vector").nextElementSibling).toHaveTextContent("384");
    // With this file in colour there.
    expect(within(embed).getByRole("link", { name: "See them on the map" })).toHaveAttribute("href", "/indexes?file=doc_memory");
  });

  it("lead to the map also from a file whose id is no plain word", async () => {
    server.files = [{ ...MEMORY, id: "a file & more" }];
    await open("a file & more");
    await press(STEPS.embed.name);
    expect(screen.getByRole("link", { name: "See them on the map" })).toHaveAttribute("href", "/indexes?file=a%20file%20%26%20more");
  });

  it("keep their place until the next one has come", async () => {
    await open();
    await press(STEPS.embed.name);
    server.keepWaiting("GET /lab/vectors");
    await press("The next passage");
    expect(strip()).toHaveAccessibleName("The vector of passage 1");
    expect(step(STEPS.embed.name)).toHaveTextContent("The vector of passage 12 of 3Memory has three steps.");
  });

  it("have nothing to step through in a file of one passage", async () => {
    server.files = [{ ...SKILLS, passages: [{ text: "Read it aloud.", page: null }] }];
    await open("doc_skills");
    await press(STEPS.embed.name);
    expect(strip()).toHaveAccessibleName("The vector of passage 1");
    expect(within(step(STEPS.embed.name)).getByText("Read it aloud.")).toBeInTheDocument(); // whole, so without three dots
    expect(screen.queryByRole("button", { name: "The next passage" })).toBeNull();
  });

  it("say plainly why one did not come, while the rest of the page stays", async () => {
    server.refuse("GET /lab/vectors", "Not Found", 404);
    await open();
    await press(STEPS.embed.name);
    expect(screen.getByRole("alert")).toHaveTextContent("The vector could not be loadedNot Found");
    expect(title()).toHaveTextContent("How memory works");
    server.recover();
    await press("Try again");
    expect(strip()).toBeInTheDocument();
  });

  it("say so when the file has no such passage any more", async () => {
    await open();
    server.files = [];
    await press(STEPS.embed.name);
    expect(screen.getByRole("alert")).toHaveTextContent("The server has no vector for this passage. The file may have been deleted.");
  });
});

describe("a file whose vectors another embedding model made", () => {
  const SAID = "This file was added with another embedding model, so a search finds it by its words only. Add it again to have its meaning searched too.";
  const text = () => document.body.textContent;
  /** The server is asked for its status once it has said that this is such a file. */
  const openAndAsk = async (id?: string) => { await open(id); await settle(); };
  beforeEach(() => { server.files = [{ ...MEMORY, wordsOnly: true }, SKILLS]; });

  it("says that a search finds it by its words only, and what to do", async () => {
    await openAndAsk();
    expect(screen.getByText(SAID)).toBeInTheDocument();
    expect(text()).toContain("Ready: it can be found by its words, but not by its meaning");
  });

  it("does not say so while searches go through an index of the server, which finds it by its meaning too", async () => {
    server.indexInUse = "all files";
    await openAndAsk();
    expect(screen.queryByText(SAID)).toBeNull();
    expect(text()).toContain("Ready: it can be found by its words and by its meaning");
  });

  it("does not say so before it is known whether there is such an index", async () => {
    server.keepWaiting("GET /status");
    await openAndAsk();
    expect(screen.queryByText(SAID)).toBeNull();
  });

  it("says that this could not be checked when the server does not answer, promises nothing, and asks again", async () => {
    server.refuse("GET /status", "The server is restarting.", 503);
    await openAndAsk();
    expect(screen.getByRole("alert")).toHaveTextContent("so a search may find it by its words only. This could not be checked");
    expect(screen.getByRole("alert")).toHaveTextContent("The server is restarting.");
    expect(screen.queryByText(SAID)).toBeNull();
    expect(text()).not.toContain("and by its meaning");
    server.recover();
    await press("Try again");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(SAID)).toBeInTheDocument();
  });

  it("asks for no vector that would not come, and leads to no map without the file", async () => {
    await openAndAsk();
    fireEvent.click(button(STEPS.embed.name));
    await settle();
    expect(screen.getByText(/^Another embedding model than the one in use now made the vectors of this file\./)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "See them on the map" })).toBeNull();
    for (const about of [STEPS.embed.look, STEPS.embed.tryThis]) expect(screen.queryByText(about)).toBeNull();
    expect(server.requests("GET", "/lab/vectors")).toEqual([]);
  });

  it("is only asked about where there is one", async () => {
    await openAndAsk("doc_skills");
    expect(screen.queryByText(SAID)).toBeNull();
    expect(server.requests("GET", "/status")).toEqual([]);
  });
});

describe("a file that is ready for search", () => {
  it("can be found by its words and by its meaning, each explained", async () => {
    await open();
    await press(STEPS.store.name);
    const store = step(STEPS.store.name);
    expect(store).toHaveTextContent("A question finds the passages that have its words in them. Rare words count for more.");
    expect(store).toHaveTextContent("A question finds the passages whose vectors are most like its own, also when they say it in other words.");
    expect(within(store).getByRole("button", { name: "BM25: what it means" })).toBeInTheDocument();
    expect(within(store).getByRole("button", { name: "vector search: what it means" })).toBeInTheDocument();
  });

  it.each([
    [{ passages_per_account: 1000, passages_in_all: 3000 }, "This one allows 1,000 passages for each person and 3,000 in all."],
    [{ passages_per_account: null, passages_in_all: 3000 }, "This one allows 3,000 in all."],
    [{ passages_per_account: null, passages_in_all: null }, "This one has none."],
  ])("comes with how much this server stores (%#)", async (limits, sentence) => {
    server.setup = { ...SETUP, limits: { ...SETUP.limits, ...limits } };
    await open();
    await press(STEPS.store.name);
    expect(step(STEPS.store.name)).toHaveTextContent(sentence);
  });
});

describe("the way to another cut", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("stands beside the cut that the file has, opens the trial inside its step, and says what comes after", async () => {
    await open();
    expect(screen.queryByRole("link", { name: /^Next: / })).toBeNull();
    await press("Cut it another way");
    await settle(300);
    expect(button("Try another cut")).toHaveAttribute("aria-expanded", "true");
    expect(step("Cut into passages")).toContainElement(button("Try another cut"));
    expect(screen.getByRole("link", { name: "Next: build an index over your passages" })).toHaveAttribute("href", "/indexes");
  });

  it("is open at once for whoever was sent to it", async () => {
    window.history.replaceState(null, "", "/files/doc_memory?cut=try");
    await open();
    await settle(300);
    expect(button("Try another cut")).toHaveAttribute("aria-expanded", "true");
  });
});
