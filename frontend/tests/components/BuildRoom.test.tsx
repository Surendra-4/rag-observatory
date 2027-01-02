import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BuildRoute, { metadata } from "@/app/build/page";
import { RoomLinks } from "@/components/layout/RoomLinks";
import { ToastProvider } from "@/components/ui/Toast";
import { DEFAULTS, STAGES } from "@/content/pipelines";
import { AskProvider } from "@/lib/ask/AskContext";
import { room } from "@/lib/pipelines/room";
import { toTheCourse } from "@/lib/learn/inTheCourse";
import { STAGE_WORDS } from "@/lib/pipelines/words";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import { signInAs } from "../setup/accountServer";
import { OF_THE_CHAT_MODEL, PipelinesServer, file, having, pipelineIn, saved } from "../setup/pipelinesServer";
import { setWindow } from "../setup/window";
import { held, json } from "../unit/studyServer";
import { expectAccessible } from "../setup/accessible";

const who = vi.hoisted(() => ({ user: { id: "", email: "sam@example.com", is_admin: false } }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const gone = vi.hoisted(() => vi.fn(() => { throw new Error("there is no page here"); }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => who }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/build", notFound: gone }));

let server: PipelinesServer;
let people = 0;

beforeEach(() => {
  setWindow(1440);
  window.history.replaceState(null, "", "/build");
  who.user = { ...who.user, id: `person-${++people}` };
  signInAs(who.user.id); // so that nothing of the person before is still in the room
  noteWhatTheServerSays({ pipelines: true });
  server = new PipelinesServer();
});

afterEach(() => {
  room.forget();
  noteWhatTheServerSays({});
  router.push.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = () => render(<ToastProvider><AskProvider><main id="main" tabIndex={-1}><BuildRoute /></main></AskProvider></ToastProvider>);
async function open() {
  const view = show();
  await screen.findByRole("heading", { name: "Stage by stage" });
  return view;
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => fireEvent.click(button(name));
const tab = (id: string) => screen.getByRole("tab", { name: new RegExp(`${STAGE_WORDS[id].name}`) });
const stage = (id: string) => { fireEvent.click(tab(id)); return screen.getByRole("tabpanel"); };
const choose = (name: string) => fireEvent.click(screen.getByLabelText(name, { selector: "input" }));
const slide = (name: string, value: number) => fireEvent.change(screen.getByRole("slider", { name }), { target: { value } });
const bar = () => screen.getByRole("region", { name: "This pipeline" });
/** What a screen reader hears of what was done. */
const told = () => screen.getAllByRole("status").map((one) => one.textContent).join(" ");
/** Everything that was sent and changes or tries something. The frame of every room keeps the conversations in step by itself. */
const acted = () => server.sent.filter(({ method, path }) => method !== "GET" && !path.startsWith("/api/v1/conversations")).map(({ method, path }) => `${method} ${path.replace("/api/v1", "")}`);

describe("the way into the Build room", () => {
  it("is there only on a server that has pipelines", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    act(() => noteWhatTheServerSays({ pipelines: false }));
    render(<RoomLinks />);
    expect(screen.queryByRole("link", { name: "Build" })).toBeNull();
    expect(show).toThrow("there is no page here");
    expect(server.sent.filter(({ path }) => path.includes("pipelines"))).toEqual([]);
  });

  it("has its name from the route", () => {
    expect(metadata.title).toBe("Build");
    expect(metadata.robots).toEqual({ index: false, follow: true });
  });
});

describe("the first screen", () => {
  it("says in one line what Ask goes through now, and offers four presets with what each changes", async () => {
    await open();
    expect(screen.getByText("In use in Ask:").parentElement).toHaveTextContent("In use in Ask:As the site does it");
    expect(screen.getByText("In use in Ask:").parentElement!.parentElement).toHaveTextContent("Whole sentences of 500 characters, both searches, three passages sent.");
    expect(within(screen.getByRole("list", { name: "What Facts changes" })).getAllByRole("listitem").map((one) => one.textContent)).toEqual([
      "Whole sentences of 300 characters", "The best ten read again", "One neighbor on each side sent too",
    ]);
    expect(screen.getAllByRole("button", { name: /^Start from it/ })).toHaveLength(3);
    expect(screen.queryByText("Your pipelines")).toBeNull();
    // Nothing is changed, so there is nothing to save.
    expect(screen.queryByRole("region", { name: "This pipeline" })).toBeNull();
  });

  it("says on a first visit what to do first and what comes of it, and to whoever has no file to add one", async () => {
    server.files = [file("handbook", "Handbook.txt")];
    await open();
    expect(await screen.findByText("Start with one of the four below")).toBeInTheDocument();
    cleanup();
    room.forget();
    server.files = [];
    await open();
    expect(await screen.findByText("Start by adding a file")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add a file" })).toHaveAttribute("href", "/files");
  });

  it("says nothing of a first visit once a pipeline is saved", async () => {
    server.files = [file("handbook", "Handbook.txt")];
    server.pipelines = [saved("a", "Mine")];
    await open();
    await screen.findByRole("list", { name: "Your pipelines" });
    expect(screen.queryByText(/^Start (with|by)/)).toBeNull();
  });

  it("names the pipeline in use, and opens it", async () => {
    server.pipelines = [saved("a", "Handbook", having({ "sent.count": 5 }), { in_use: true }), saved("b", "Other", having({ "searching.by": "words" }))];
    await open();
    expect(screen.getByText("In use in Ask:").parentElement).toHaveTextContent("Handbook");
    expect(screen.getAllByText(/five passages sent/).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Name of this pipeline")).toHaveValue("Handbook");
    expect(bar()).toHaveTextContent("Ask goes through “Handbook”.");
  });

  it("says of a preset what this server lacks for it", async () => {
    server.offered = server.offered.filter((id) => id !== "steps.files_first");
    await open();
    expect(screen.getByText("Not available here: this server does not have “Files first” yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start from it Long documents" })).toBeNull();
  });
});

describe("a stage", () => {
  it.each(STAGES.map(({ id }) => id))("%s has the same four parts as every other", async (id) => {
    await open();
    const panel = stage(id);
    expect(within(panel).getAllByRole("heading", { level: 4 }).map((one) => one.textContent)).toEqual(["What it does", "Settings", "What it costs", "Try it on your files"]);
    expect(within(panel).getByRole("heading", { level: 3 })).toHaveTextContent(STAGE_WORDS[id].name);
    expect(within(panel).getAllByRole("link")[0]).toHaveAttribute("href", toTheCourse(STAGE_WORDS[id].chapter).href);
  });

  it("shows only the settings of what is chosen, with the site's own value marked", async () => {
    await open();
    stage("cutting");
    expect(screen.getAllByRole("slider").map((one) => one.getAttribute("aria-valuetext"))).toEqual(["500 characters", "50 characters"]);
    expect(button("As the site does it: 500 characters")).toBeDisabled();
    choose("By headings");
    expect(screen.getByRole("slider", { name: "Smallest heading that begins a passage" })).toHaveAttribute("aria-valuetext", "level 3");
    expect(button("Starts at: level 3")).toBeInTheDocument(); // the site does not cut by headings
    choose("Where the subject changes");
    expect(screen.queryByRole("slider", { name: "Overlap" })).toBeNull();
    slide("Passage size", 800);
    press("As the site does it: 500 characters");
    expect(screen.getByRole("slider", { name: "Passage size" })).toHaveValue("500");
  });

  it("holds the overlap back only while the passages are small", async () => {
    await open();
    stage("cutting");
    slide("Overlap", 120);
    slide("Passage size", 200);
    expect(screen.getByRole("slider", { name: "Overlap" })).toHaveValue("50");
    slide("Passage size", 1000);
    expect(screen.getByRole("slider", { name: "Overlap" })).toHaveValue("120");
  });

  it("shows an option that is not here, and says why", async () => {
    server.offered = server.offered.filter((id) => id !== "cutting.meaning");
    await open();
    stage("cutting");
    const option = screen.getByLabelText("Where the subject changes");
    expect(option).toBeDisabled();
    expect(option).toHaveAccessibleDescription(/Not available here\. This choice is not there yet\./);
    stage("vectors");
    await waitFor(() => expect(screen.getByLabelText("Another model")).toHaveAccessibleDescription(/This site does not have it\. A copy on your own computer does\./));
  });

  it("goes only as far as this site does", async () => {
    await open();
    stage("second_reading");
    choose("A second reader");
    await waitFor(() => expect(screen.getByRole("slider", { name: "Passages it reads" })).toHaveAttribute("max", "20"));
    expect(screen.getByText("This site goes up to 20 passages. A copy on your own computer goes further.")).toBeInTheDocument();
  });

  it("says what it costs: nothing, passages, or calls", async () => {
    await open();
    stage("searching");
    expect(screen.getByText("Nothing has to be made for it: a change here works with the next question.")).toBeInTheDocument();
    stage("question");
    expect(screen.getByText("Up to one more call to the chat model for each question that is a follow-up.")).toBeInTheDocument();
    choose("Other wordings");
    expect(screen.getByText("Up to 2 more calls to the chat model for each question.")).toBeInTheDocument();
    expect(await screen.findByText("38 of 100 calls are left today, for everyone together.")).toBeInTheDocument();
    stage("cutting");
    expect(screen.getByText("Nothing. This pipeline searches the passages that your files have already.")).toBeInTheDocument();
    slide("Passage size", 800);
    press("How many, and how long?");
    expect(await screen.findByText("Your files come to 100 passages, which are made anew: about a minute.")).toBeInTheDocument();
  });

  it("shows what the server found wrong beside the setting it is about", async () => {
    server.problems = [{ field: "cutting.by", message: "This pipeline cuts by headings, and none of your 4 files has any. Choose another way of cutting." }];
    await open();
    stage("cutting");
    choose("By headings");
    press("How many, and how long?");
    expect(await screen.findByText(/none of your 4 files has any/)).toBeInTheDocument();
    choose("Whole sentences");
    expect(screen.queryByText(/none of your 4 files has any/)).toBeNull();
  });
});

describe("the keyboard", () => {
  it("goes through the stages with the arrows, Home and End, and stays on the one it opens", async () => {
    await open();
    const first = tab("cutting");
    expect(screen.getAllByRole("tab").filter((one) => one.tabIndex === 0)).toEqual([first]);
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(tab("vectors"));
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName(/Turning into vectors/);
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(tab("steps"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(tab("cleaning"));
    expect(window.location.search).toBe("?stage=cleaning");
  });

  it("hears on which side of the line a stage is", async () => {
    await open();
    expect(tab("cutting")).toHaveAccessibleDescription("Works on your files. A change here has their passages made anew.");
    expect(tab("copies")).toHaveAccessibleDescription("Works on the question. A change here works at once.");
  });

  it("reaches every control with the Tab key: nothing in the room takes only a pointer", async () => {
    server.pipelines = [saved("a", "Handbook")];
    const { container } = await open();
    for (const { id } of STAGES) {
      stage(id);
      for (const one of container.querySelectorAll<HTMLElement>("[onclick], [role=button], summary, a, button, input, select, textarea")) {
        expect(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY"], one.outerHTML).toContain(one.tagName);
        if (one.getAttribute("role") !== "tab" && one.getAttribute("role") !== "radio") expect(one.getAttribute("tabindex"), one.outerHTML).not.toBe("-1"); // of those one is reached, and the arrows go on
      }
    }
  });

  it("lands on the next stage when it is opened from the one before, and is not lost", async () => {
    await open();
    stage("cutting");
    press("Next: Turning into vectors");
    await waitFor(() => expect(document.activeElement).toHaveTextContent("Turning into vectors"));
    expect(document.activeElement).not.toBe(document.body);
    // What a screen reader is told it has landed on: the stage, not all that stands in it.
    expect(document.activeElement).toHaveAccessibleName("Turning into vectors");
  });

  it("keeps its place on the bar while the button turns from saving to making to using", async () => {
    await open();
    stage("cutting");
    slide("Passage size", 800);
    const save = within(bar()).getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    await within(bar()).findByRole("button", { name: "Make the passages" });
    expect(document.activeElement).toHaveTextContent("Make the passages");
    fireEvent.click(document.activeElement!);
    await within(bar()).findByRole("button", { name: "Use it in Ask" });
    expect(document.activeElement).toBe(within(bar()).getByRole("button", { name: "Use it in Ask" }));
  });

  it("is never lost when a button goes away with its own press", async () => {
    server.pipelines = [saved("a", "Handbook", having({ "sent.count": 5 }), { in_use: true })];
    await open();
    /** Presses it from the keyboard, and says where the focus is once the button is gone. */
    const after = async (name: string) => {
      const pressed = button(name);
      pressed.focus();
      fireEvent.click(pressed);
      await waitFor(() => expect(pressed).not.toBeInTheDocument());
      await waitFor(() => expect(document.activeElement).not.toBe(document.body));
      return document.activeElement!;
    };
    expect(await after("Ask as the site does it")).toHaveTextContent("In use in Ask:");
    expect(await after("Start from it Facts")).toHaveTextContent("Facts");
    expect(await after("How many, and how long?")).toHaveTextContent("What it costs");
    stage("sent");
    slide("Passages sent", 7);
    expect((await after("Undo")).textContent).toContain("Not saved: Facts, as it was put together"); // the bar is still there
    press("Delete Handbook");
    expect(await after("Delete pipeline Handbook")).toBeInTheDocument();
  });

});

describe("a setting that the chat model of this server does not take", () => {
  beforeEach(() => { server.offered = server.offered.filter((id) => !OF_THE_CHAT_MODEL.includes(id)); });

  it("is there with the reason, and nothing to set", async () => {
    await open();
    const panel = stage("answer");
    expect(within(panel).queryAllByRole("slider")).toEqual([]);
    expect(within(panel).getByText("Room for chance").parentElement).toHaveTextContent("Not available here. The chat model of this server takes no such setting.");
    expect(within(panel).getByText("Longest answer").parentElement).toHaveTextContent("Not available here. The chat model of this server always gets more room than can be chosen here, since it may think before it writes.");
    expect(within(panel).getByLabelText(/Your own instructions/, { selector: "textarea" })).toBeInTheDocument();
  });

  it("is no line of a starting point, and not in the pipeline that comes of it", async () => {
    await open();
    expect(within(screen.getByRole("list", { name: "What Careful changes" })).getAllByRole("listitem").map((one) => one.textContent).join(" ")).not.toMatch(/chance/i);
    press("Start from it Careful");
    press("Save");
    await waitFor(() => expect(server.requests("POST /pipelines")).toHaveLength(1));
    expect(pipelineIn(server.requests("POST /pipelines")[0]).answer).toEqual({ ...DEFAULTS.answer, say_where_from: true });
  });

  it("is said once of a pipeline that has it from elsewhere, which opens and can be saved as it is", async () => {
    server.pipelines = [saved("a", "Handbook", having({ "answer.temperature": 0.2 }), { in_use: true })];
    server.notes = [{ field: "answer.temperature", message: "The chat model of this server takes no such setting, so this one is passed over." }];
    await open();
    expect(screen.queryByText(/other change/)).toBeNull();
    const panel = stage("answer");
    await act(() => room.check());
    expect(within(panel).getAllByText(/takes no such setting/)).toHaveLength(1);
  });
});

describe("a link to a stage", () => {
  const seen: Array<[string, ScrollIntoViewOptions]> = [];
  beforeEach(() => {
    seen.length = 0;
    Element.prototype.scrollIntoView = function (how) { seen.push([this.id, how as ScrollIntoViewOptions]); };
    window.history.replaceState(null, "", "/build?stage=second_reading");
  });
  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
    Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
  });

  it.each([["a desktop", 1440, () => document.getElementById("stage-second_reading")], ["a phone", 390, () => button("Second reading")]] as const)("brings whoever arrives to it on %s, with the focus, and once", async (_, width, holds) => {
    setWindow(width);
    await open();
    await waitFor(() => expect(seen).toEqual([["stage-second_reading", { behavior: "smooth", block: "start" }]]));
    expect(document.activeElement).toBe(holds());
    // Going on from there is not arriving again.
    if (width > 1000) stage("sent"); else fireEvent.click(button("What is sent"));
    await act(async () => {});
    expect(seen).toHaveLength(1);
  });

  it("goes there at once for somebody who wants less motion", async () => {
    vi.stubGlobal("matchMedia", ((real) => (query: string) => (query.includes("prefers-reduced-motion") ? { matches: true, media: query, addEventListener() {}, removeEventListener() {} } : real(query)))(window.matchMedia.bind(window)));
    await open();
    await waitFor(() => expect(seen).toEqual([["stage-second_reading", { behavior: "auto", block: "start" }]]));
  });

  it("leaves somebody where they are who has scrolled while the room was loading", async () => {
    Object.defineProperty(window, "scrollY", { configurable: true, value: 240 });
    await open();
    expect(tab("second_reading")).toHaveAttribute("aria-selected", "true");
    await act(async () => {});
    expect(seen).toEqual([]);
  });

  it.each(["", "?stage=", "?stage=no_such_stage"])("moves nothing where the address names none: “%s”", async (search) => {
    window.history.replaceState(null, "", `/build${search}`);
    await open();
    await act(async () => {});
    expect(seen).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("on a phone", () => {
  beforeEach(() => setWindow(390, 844));

  it("lists the stages in two threads, each opening in place", async () => {
    await open();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByRole("list", { name: "Works on your files" }).children).toHaveLength(5);
    expect(screen.getByRole("list", { name: "Works on the question" }).children).toHaveLength(7);
    const step = button("Searching");
    expect(step).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(step);
    expect(step).toHaveAttribute("aria-expanded", "true");
    expect(within(step.closest("li")!).getAllByRole("heading", { level: 5 }).map((one) => one.textContent)).toEqual(["What it does", "Settings", "What it costs", "Try it on your files"]);
    expect(window.location.search).toBe("?stage=searching");
  });

  it("opens the next stage under it and takes the focus there", async () => {
    window.history.replaceState(null, "", "/build?stage=copies");
    await open();
    press("Next: The question");
    await waitFor(() => expect(document.activeElement).toBe(button("The question")));
    expect(button("The question")).toHaveAttribute("aria-expanded", "true");
    expect(button("The same text twice")).toHaveAttribute("aria-expanded", "true"); // nothing moves from under a thumb
  });
});

describe("what is sent", () => {
  it("is nothing while a person only looks, reads and changes", async () => {
    await open();
    for (const { id } of STAGES) stage(id);
    stage("cutting");
    choose("By headings");
    slide("Passage size", 900);
    stage("searching");
    choose("By words");
    fireEvent.change(screen.getByLabelText("A question about your files"), { target: { value: "What do penguins eat?" } });
    press("Start from it Careful");
    await act(async () => {});
    expect(acted()).toEqual([]);
  });

  it("is the pipeline as it stands when they save it, and nothing they did not change", async () => {
    await open();
    stage("sent");
    slide("Passages sent", 5);
    fireEvent.change(screen.getByLabelText("Name of this pipeline"), { target: { value: "  Handbook  " } });
    press("Save");
    await waitFor(() => expect(bar()).toHaveTextContent("“Handbook” is saved and ready."));
    expect(acted()).toEqual(["POST /pipelines"]);
    expect(server.requests("POST /pipelines")[0].body).toEqual({ name: "Handbook", pipeline: having({ "sent.count": 5 }) });
    slide("Passages sent", 6);
    press("Save");
    await waitFor(() => expect(server.requests("PUT /pipelines/new_1")).toHaveLength(1));
    expect(server.requests("PUT /pipelines/new_1")[0].body).toEqual({ rev: 1, pipeline: having({ "sent.count": 6 }) });
  });

  it("is a question, once for each list, when they press Compare", async () => {
    await open();
    stage("searching");
    choose("By words");
    fireEvent.change(screen.getByLabelText("A question about your files"), { target: { value: " What do penguins eat? " } });
    press("Compare");
    await screen.findByText(/With your pipeline: 2 passages/);
    expect(server.requests("POST /search").map(({ body }) => body)).toEqual([
      { query: "What do penguins eat?", draft: DEFAULTS }, { query: "What do penguins eat?", draft: having({ "searching.by": "words" }) },
    ]);
  });
});

describe("trying it", () => {
  it("shows the text of a file with its cuts, and says when they are no longer those of the pipeline", async () => {
    await open();
    stage("cutting");
    press("Show the cuts");
    await screen.findByText("3 passages");
    const text = screen.getByRole("group", { name: "The text with its cuts" });
    expect(text).toHaveTextContent("Passage 1Penguins eat fish. Passage 2They swim well.");
    expect(text).toHaveTextContent("Care");
    expect(screen.getByText(/added before the site kept its text, so headings may be missed/)).toBeInTheDocument();
    expect(screen.getByText("The first 2 of 3 passages are shown.")).toBeInTheDocument();
    expect(server.requests("POST /pipelines/cut")[0].body).toEqual({ doc_id: "doc_care", cleaning: DEFAULTS.cleaning, cutting: DEFAULTS.cutting });
    slide("Passage size", 300);
    expect(screen.getByText(/This was cut before your last change/)).toBeInTheDocument();
    expect(server.requests("POST /pipelines/cut")).toHaveLength(1);
  });

  it("shows both lists side by side, and the words of a passage that is pressed", async () => {
    await open();
    stage("searching");
    choose("By words");
    fireEvent.change(screen.getByLabelText("A question about your files"), { target: { value: "What do penguins eat?" } });
    press("Compare");
    const lists = await screen.findByRole("figure", { name: "What the question finds with your pipeline, and as the site does it" });
    expect(lists).toHaveTextContent("Penguin care, passage 3 rose the most, from 3rd to 1st.");
    fireEvent.click(within(lists).getByRole("button", { name: /Penguin care, passage 3/ }));
    expect(screen.getByText("They need cold water.")).toBeInTheDocument();
  });

  it("leaves out of a trial what needs passages that are not made, and says so", async () => {
    await open();
    stage("cutting");
    slide("Passage size", 300);
    stage("sent");
    slide("Passages sent", 5);
    expect(screen.getByText(/Passages cut like this are not made yet, so both lists come from the ones every question searches/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("A question about your files"), { target: { value: "fish" } });
    press("Compare");
    await waitFor(() => expect(server.requests("POST /search")).toHaveLength(2));
    expect((server.requests("POST /search")[1].body as { draft: object }).draft).toEqual(having({ "sent.count": 5 }));
  });

  it("asks for one list where nothing on the side of the question is changed", async () => {
    await open();
    stage("searching");
    fireEvent.change(screen.getByLabelText("A question about your files"), { target: { value: "fish" } });
    press("Search");
    expect(await screen.findByRole("list", { name: "What was found" })).toHaveTextContent("Penguins eat fish.");
    expect(server.requests("POST /search")).toHaveLength(1);
  });

  it("cuts by meaning with the model of the pipeline, and says that only the beginning of a long file was cut", async () => {
    server.beginning = 20000;
    await open();
    stage("vectors");
    choose("bge-small");
    stage("cutting");
    press("Show the cuts");
    await screen.findByText(/Each number marks a cut/);
    choose("Where the subject changes");
    press("Show the cuts");
    expect(await screen.findByText(/only its first 20,000 characters were cut here/)).toBeInTheDocument();
    expect(server.requests("POST /pipelines/cut").map(({ body }) => (body as { model?: string }).model)).toEqual([undefined, "bge-small-en-v1.5"]);
  });

  it("looks for copies in the person's files", async () => {
    await open();
    stage("copies");
    press("Look for copies in my files");
    expect(await screen.findByText("1 pair")).toBeInTheDocument();
    expect(screen.getByText("93% alike")).toBeInTheDocument();
  });

  it("says where files are added when there are none", async () => {
    server.files = [];
    await open();
    for (const id of ["cutting", "searching", "copies"]) {
      stage(id);
      expect((await screen.findAllByRole("link", { name: "Add one in Files" }))[0]).toHaveAttribute("href", "/files");
    }
  });

  it.each([
    ["This way of cutting makes 2,340 passages of your files, and a trial can hold 2,000. Choose larger passages, or fewer files.", 422],
    ["Too many trials. Try again in 20 seconds.", 429],
  ])("passes on why the server does not: %s", async (message, status) => {
    server.refuse("POST /pipelines/cut", message, status, "refused");
    await open();
    stage("cutting");
    press("Show the cuts");
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    server.recover();
    press("Try again");
    expect(await screen.findByText("3 passages")).toBeInTheDocument();
  });
});

describe("the bar at the foot", () => {
  it("names the stages that are not saved, and takes the changes back", async () => {
    await open();
    stage("sent");
    slide("Passages sent", 5);
    stage("cutting");
    slide("Passage size", 300);
    expect(bar()).toHaveTextContent("Not saved: Cutting into passages, What is sent");
    expect(tab("sent")).toHaveTextContent("changed, Five passages");
    press("Undo");
    expect(screen.queryByRole("region", { name: "This pipeline" })).toBeNull();
    expect(screen.getByRole("slider", { name: "Passage size" })).toHaveValue("500");
    expect(told()).toContain("Your changes were taken back.");
  });

  it("makes the passages slice after slice, and says how far it is", async () => {
    const last = held<object>();
    await open();
    stage("cutting");
    slide("Passage size", 800);
    press("Save");
    await within(await screen.findByRole("region", { name: "This pipeline" })).findByRole("button", { name: "Make the passages" });
    await waitFor(() => expect(bar()).toHaveTextContent("they are not made yet: 100 passages, in about a minute."));
    let slices = 0;
    const steps: object[] = [{ state: "making", made: 40, of: 100, wait_s: 0, why: null }, { state: "making", made: 70, of: 100, wait_s: 0, why: null }];
    server.answerWith("POST /pipelines/new_1/make", () => steps[slices++] ?? last.promise);
    press("Make the passages");
    await waitFor(() => expect(bar()).toHaveTextContent("70 of 100 passages made"));
    expect(screen.getByRole("progressbar", { name: "Making the passages" })).toHaveAttribute("aria-valuenow", "70");
    expect(told()).toContain("70 passages of 100 made.");
    server.pipelines[0].set = { state: "ready", made: 100, of: 100, stale: 0 };
    last.give({ state: "ready", made: 100, of: 100, wait_s: 0, why: null });
    await waitFor(() => expect(bar()).toHaveTextContent("“My pipeline” is saved and ready."));
    expect(told()).toContain("All 100 passages are made.");
    press("Use it in Ask");
    await waitFor(() => expect(bar()).toHaveTextContent("Ask goes through “My pipeline”."));
    expect(told()).toContain("Ask goes through “My pipeline” from now on.");
    press("Ask a question");
    expect(router.push).toHaveBeenCalledWith("/ask");
  });

  const making = (pipeline = having({ "cutting.size": 800 })) => saved("a", "Handbook", pipeline, { set: { state: "making", made: 320, of: 412, stale: 0 } });

  it("goes on where a closed tab left off", async () => {
    server.pipelines = [making()];
    await open();
    expect(bar()).toHaveTextContent("“Handbook” has 320 of its 412 passages made.");
    press("Go on");
    await waitFor(() => expect(bar()).toHaveTextContent("“Handbook” is saved and ready."));
  });

  it("waits as long as the server says, with its reason and the seconds, and then goes on by itself", async () => {
    server.pipelines = [making()];
    server.passages = 412;
    const why = "The site makes up to 1,500 trial passages a day for everyone together, and today's are used up. Yours stay at 320 of 412 and go on tomorrow.";
    server.slices = [{ state: "wait", made: 320, of: 412, wait_s: 42, why }];
    await open();
    vi.useFakeTimers();
    press("Go on");
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(bar()).toHaveTextContent(`${why} It goes on in 42 seconds, as long as this tab is open.`);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(bar()).toHaveTextContent("It goes on in 32 seconds");
    expect(server.requests("POST /pipelines/a/make")).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(33_000); });
    expect(server.requests("POST /pipelines/a/make")).toHaveLength(2);
    expect(bar()).toHaveTextContent("“Handbook” is saved and ready.");
  });

  it("says when there is no room, and does not go on by itself", async () => {
    const why = "This way of cutting makes 2,340 passages of your files, and a trial can hold 2,000. Choose larger passages, or fewer files.";
    server.pipelines = [making()];
    server.slices = [{ state: "no_room", made: 320, of: 2340, why }];
    await open();
    press("Go on");
    await waitFor(() => expect(bar()).toHaveTextContent(why));
    expect(within(bar()).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(server.requests("POST /pipelines/a/make")).toHaveLength(1);
  });

  it("can be told to stop, and keeps what is made", async () => {
    server.pipelines = [making()];
    server.answerWith("POST /pipelines/a/make", () => new Promise(() => {}));
    await open();
    press("Go on");
    press("Stop");
    expect(bar()).toHaveTextContent("Stopped. What is made stays.");
    expect(told()).toContain("Stopped. What is made stays.");
    server.recover();
    press("Go on");
    await waitFor(() => expect(bar()).toHaveTextContent("“Handbook” is saved and ready."));
  });

  it("says when the connection broke while making", async () => {
    server.pipelines = [making()];
    server.refuse("POST /pipelines/a/make", "The server took too long.", 504);
    await open();
    press("Go on");
    await waitFor(() => expect(bar()).toHaveTextContent("It did not go on. The server took too long. What is made stays."));
  });

  it("offers to make the passages of files that came since", async () => {
    server.pipelines = [saved("a", "Handbook", having({ "cutting.size": 800 }), { set: { state: "ready", made: 90, of: 90, stale: 2 }, in_use: true })];
    await open();
    expect(bar()).toHaveTextContent("2 files were added or changed since the passages of “Handbook” were made, and are not searched yet.");
    press("Make their passages");
    await waitFor(() => expect(bar()).toHaveTextContent("Ask goes through “Handbook”."));
  });
});

describe("when the server says no", () => {
  it("says why the pipelines did not load, and asks again", async () => {
    server.refuse("GET /pipelines", "Building your own pipeline is not there yet.", 501, "not_there_yet");
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("Building your own pipeline is not there yet.");
    server.recover();
    press("Try again");
    expect(await screen.findByRole("heading", { name: "Stage by stage" })).toBeInTheDocument();
  });

  it("says that it is loading", async () => {
    server.answerWith("GET /pipelines", () => new Promise(() => {}));
    show();
    expect(await screen.findByText("Loading your pipelines")).toBeInTheDocument();
  });

  it("keeps the changes that could not be saved", async () => {
    server.refuse("POST /pipelines", "You have 5 pipelines, which is as many as an account can have. Delete one to save another.", 409, "too_many");
    await open();
    stage("sent");
    slide("Passages sent", 5);
    press("Save");
    expect(await within(bar()).findByRole("alert")).toHaveTextContent("You have 5 pipelines");
    expect(screen.getByRole("slider", { name: "Passages sent" })).toHaveValue("5");
    expect(bar()).toHaveTextContent("Not saved: What is sent");
  });

  const elsewhere = async () => {
    server.pipelines = [saved("a", "Handbook")];
    await open();
    stage("sent");
    slide("Passages sent", 5);
    Object.assign(server.pipelines[0], { rev: 7, pipeline: having({ "sent.count": 8 }) }); // another tab saved it
    press("Save");
    await screen.findByText("This pipeline was changed elsewhere");
  };

  it("asks which version holds when another tab changed the pipeline: the other one", async () => {
    await elsewhere();
    expect(screen.getByRole("slider", { name: "Passages sent" })).toHaveValue("5");
    press("Open the other one");
    expect(screen.getByRole("slider", { name: "Passages sent" })).toHaveValue("8");
    expect(server.pipelines[0].pipeline.sent.count).toBe(8);
  });

  it("asks which version holds when another tab changed the pipeline: this one", async () => {
    await elsewhere();
    press("Save mine over it");
    await waitFor(() => expect(server.pipelines[0].pipeline.sent.count).toBe(5));
    expect(bar()).toHaveTextContent("“Handbook” is saved and ready.");
  });

  it("keeps what was done to a pipeline that was deleted elsewhere", async () => {
    server.pipelines = [saved("a", "Handbook")];
    await open();
    stage("sent");
    slide("Passages sent", 5);
    server.pipelines = [];
    press("Save");
    expect(await within(bar()).findByRole("alert")).toHaveTextContent("This pipeline was deleted elsewhere.");
    press("Save");
    await waitFor(() => expect(server.pipelines).toHaveLength(1));
    expect(server.pipelines[0]).toMatchObject({ name: "Handbook", pipeline: { sent: { count: 5 } } });
  });

  it("asks for a name before it sends anything", async () => {
    await open();
    stage("sent");
    slide("Passages sent", 5);
    fireEvent.change(screen.getByLabelText("Name of this pipeline"), { target: { value: " " } });
    press("Save");
    expect(within(bar()).getByRole("alert")).toHaveTextContent("Give the pipeline a name first.");
    expect(acted()).toEqual([]);
  });

  it("asks for the name of a model of one's own before it sends anything", async () => {
    [server.hosted, server.offered] = [false, [...server.offered, "vectors.any_other"]];
    await open();
    stage("vectors");
    choose("Another model");
    press("Save");
    expect(within(bar()).getByRole("alert")).toHaveTextContent("Write the name of the model first, in the stage “Turning into vectors”.");
    expect(acted()).toEqual([]);
    fireEvent.change(screen.getByLabelText("Name of the model"), { target: { value: "intfloat/e5-small" } });
    press("Save");
    await waitFor(() => expect(server.pipelines[0]).toMatchObject({ pipeline: { vectors: { model: "intfloat/e5-small" } } }));
  });

  it("says when the list of files does not come, instead of waiting for ever", async () => {
    server.refuse("GET /documents", "The server is busy.", 503);
    await open();
    stage("cutting");
    expect(await screen.findByText("Your files could not be loaded")).toBeInTheDocument();
  });
});

describe("several pipelines", () => {
  beforeEach(() => { server.pipelines = [saved("a", "Handbook", having({ "sent.count": 5 }), { in_use: true }), saved("b", "Reports", having({ "searching.by": "words" }))]; });

  it("are listed with how each works, and how many there may be", async () => {
    await open();
    expect(screen.getByText("2 of the 5 that an account can have.")).toBeInTheDocument();
    press("Open Reports");
    expect(screen.getByLabelText("Name of this pipeline")).toHaveValue("Reports");
    expect(acted()).toEqual([]);
  });

  it("does not give up changes without a second press", async () => {
    await open();
    stage("sent");
    slide("Passages sent", 7);
    press("Open Reports");
    expect(screen.getByLabelText("Name of this pipeline")).toHaveValue("Handbook");
    press("Give up changes Reports");
    expect(screen.getByLabelText("Name of this pipeline")).toHaveValue("Reports");
  });

  it("are deleted with a second press, and the room goes back to the site's own", async () => {
    await open();
    press("Delete Handbook");
    expect(acted()).toEqual([]);
    press("Delete pipeline Handbook");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Delete Handbook" })).toBeNull());
    expect(screen.getByText("In use in Ask:").parentElement).toHaveTextContent("As the site does it");
    expect(told()).toContain("“Handbook” is deleted.");
  });

  it("are put in use one at a time, and Ask can go back to the site's own way", async () => {
    await open();
    press("Open Reports");
    press("Use it in Ask");
    await waitFor(() => expect(screen.getByText("In use in Ask:").parentElement).toHaveTextContent("Reports"));
    expect(screen.getAllByText("In use in Ask")).toHaveLength(1);
    press("Ask as the site does it");
    await waitFor(() => expect(screen.getByText("In use in Ask:").parentElement).toHaveTextContent("As the site does it"));
  });
});

it("keeps what is not saved while another room is open, and forgets it when somebody else signs in", async () => {
  const { unmount } = await open();
  stage("sent");
  slide("Passages sent", 5);
  unmount();
  await open();
  expect(bar()).toHaveTextContent("Not saved: What is sent");
  expect(window.localStorage.getItem("rag_build")).toBeNull();
  act(() => signInAs("somebody-else"));
  expect(room.getSnapshot().opened).toBeNull();
});

it("gives no answer of one account to the next", async () => {
  const late = held<Response>();
  server.answerWith("GET /pipelines", () => late.promise);
  show();
  await waitFor(() => expect(server.requests("GET /pipelines")).toHaveLength(1));
  act(() => signInAs("somebody-else"));
  await act(async () => { late.give(json({ pipelines: [saved("a", "Private")], most: 5, server: DEFAULTS, offered: [], request_id: "r" })); });
  expect(room.getSnapshot().answer).toBeNull();
});

it("starts within the range where the site itself lies outside it, and says so", async () => {
  server.site = having({ "cutting.size": 100, "cutting.overlap": 10 });
  await open();
  stage("cutting");
  expect(screen.getByRole("slider", { name: "Passage size" })).toHaveValue("200");
  expect(screen.getByText("The site uses 100 characters, which lies outside what can be chosen here.")).toBeInTheDocument();
  slide("Passage size", 400);
  press("Save");
  await waitFor(() => expect(server.requests("POST /pipelines")).toHaveLength(1));
  expect(pipelineIn(server.requests("POST /pipelines")[0]).cutting.size).toBe(400);
});

it("takes the settings that are written, not chosen", async () => {
  await open();
  stage("question");
  fireEvent.change(screen.getByLabelText("Abbreviations"), { target: { value: "PTO = paid time off\nHR" } });
  expect(room.getSnapshot().opened!.draft.question.abbreviations).toEqual({ PTO: "paid time off" });
  expect(screen.getByRole("alert")).toHaveTextContent("This line has no equals sign, or a side of it is missing: “HR”.");
  stage("answer");
  fireEvent.change(screen.getByLabelText("Your own instructions", { selector: "textarea" }), { target: { value: "Be brief." } });
  expect(screen.getByText(/491 characters left/)).toBeInTheDocument();
  stage("searching");
  fireEvent.change(screen.getByLabelText("Only passages that name a certain year"), { target: { value: "2024" } });
  fireEvent.click(screen.getByLabelText("Penguin care"));
  expect(room.getSnapshot().opened!.draft.searching.only).toMatchObject({ names_year: 2024, documents: ["doc_care"] });
  stage("facts");
  expect(screen.getByText("On, because the search is kept to passages that name 2024.")).toBeInTheDocument();
});

it("says where a pipeline that looks again never does", async () => {
  await open();
  stage("steps");
  fireEvent.click(screen.getByRole("radio", { name: "Look again if it was poor" }));
  const NEVER = "With 0 every search that finds something counts as good, so it looks again only where nothing was found.";
  expect(screen.getByText(NEVER)).toBeInTheDocument();
  // The server says the same with what a pipeline would take, and it stands there once.
  server.notes = [{ field: "steps.good_enough", message: NEVER }, { field: "steps.mode", message: "Something else to know." }];
  await act(async () => { await room.check(); });
  expect(screen.getByText("Something else to know.")).toBeInTheDocument();
  expect(screen.getAllByText(NEVER)).toHaveLength(1);
  slide("Good enough from", 0.4);
  expect(room.getSnapshot().opened!.draft.steps.good_enough).toBe(0.4);
  expect(screen.queryByText(NEVER)).toBeNull();
});

it("opens a pipeline out of a file beside the list, and leaves open what was being changed", async () => {
  server.answerWith("POST /pipelines/read", () => ({ pipeline: { name: "Theirs", pipeline: having({ "sent.count": 5 }), format: "rag-observatory/pipeline", version: 1 }, request_id: "r" }));
  await open();
  const choose = () => act(async () => { fireEvent.change(screen.getByLabelText("Open a file"), { target: { files: [new File(["{}"], "theirs.pipeline.json")] } }); });
  await choose();
  await waitFor(() => expect(room.getSnapshot().opened!.name).toBe("Theirs"));
  expect(screen.getAllByLabelText("Open a file")).toHaveLength(1); // it moved to the list, which is there now
  stage("cutting");
  slide("Passage size", 400);
  await choose();
  await waitFor(() => expect(told()).toContain("What you were working on is still open."));
  expect(room.getSnapshot().opened!.draft.cutting.size).toBe(400);
  expect(within(screen.getByRole("list", { name: "Your pipelines" })).getAllByRole("listitem")).toHaveLength(2);
});

it("has the ways out beside its title, for what is saved", async () => {
  await open();
  expect(screen.getByRole("button", { name: "Share a link" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Take it elsewhere" })).toBeInTheDocument();
});

it("lists every file of the person's to cut on trial", async () => {
  server.files = [file("doc_care", "Penguin care.md"), file("doc_food", "Food.pdf")];
  await open();
  stage("cutting");
  expect(within(screen.getByLabelText("A file")).getAllByRole("option").map((one) => one.textContent)).toEqual(["Penguin care", "Food"]);
});

it.each(STAGES.map(({ id }) => id))("breaks none of the rules of accessibility that a program can tell, at the stage %s", async (id) => {
  await open();
  stage(id);
  await expectAccessible();
});
