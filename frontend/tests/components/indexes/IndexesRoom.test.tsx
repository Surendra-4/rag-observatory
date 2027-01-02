import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IndexesRoom } from "@/components/indexes/IndexesRoom";
import { ToastProvider } from "@/components/ui/Toast";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { setToken } from "@/lib/auth/token";
import type { Lab } from "@/lib/lab/client";
import { held, json } from "../../unit/studyServer";
import { someoneNew, type Library } from "./library";

const who = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: who.id ? { id: who.id, is_admin: false } : null }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/indexes" }));
/** The room's own lab, for a test that has it fail. */
const made = vi.hoisted(() => ({ lab: null as Lab | null }));
vi.mock("@/lib/lab/client", async (original) => {
  const client = await original<typeof import("@/lib/lab/client")>();
  return { ...client, createLab: () => (made.lab = client.createLab()) };
});
const NO_MEMORY = "This device does not have enough memory for that.";

let library: Library;
beforeEach(() => {
  library = someoneNew(who, { lease: 30, pets: 20 });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
});
afterEach(() => {
  window.history.replaceState(null, "", "/indexes");
  act(() => setToken(null));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let ask: ReturnType<typeof useAsk>;
function Handles() {
  ask = useAsk();
  return null;
}
const App = ({ away }: { away?: boolean }) => <AskProvider><Handles /><ToastProvider>{!away && <IndexesRoom />}</ToastProvider></AskProvider>;
/** Waits until the map says this about itself. */
const drawn = (words: RegExp) => waitFor(() => expect(screen.getByRole("application")).toHaveAccessibleDescription(words));
const PLAIN = /; dots close together/;
async function open() {
  const page = render(<App />);
  await screen.findByText(/^Suggested for /); // the passages are here
  await drawn(PLAIN);
  return page;
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const section = (name: string) => within(screen.getByRole("region", { name }));
/** A section by where the links of the room lead: "benchmark" for "#benchmark". */
const at = (id: string) => within(document.getElementById(id)!);
/** The names in the table of the person's indexes. */
const cards = () => (screen.queryByRole("region", { name: "Your indexes" }) ? section("Your indexes").queryAllByRole("heading", { level: 3 }).map((heading) => heading.textContent).filter((name) => name !== "The build, step by step") : []);
const onMap = () => screen.queryAllByRole("button", { name: /^Take .* off the map$/ }).map((button) => button.getAttribute("aria-label"));
async function buildClusters() {
  press("Build Clusters");
  await drawn(/sorted into 7 cells/);
  expect(cards()).toEqual(["Clusters, 7 cells"]);
}
async function buildTwo() {
  await buildClusters();
  press("Build Graph");
  await drawn(/linked into a graph/);
  expect(cards()).toEqual(["Graph, 16 links", "Clusters, 7 cells"]);
}
async function filesChange(files: Library["files"]) {
  library.files = files;
  act(() => { void ask.refreshLibrary(); });
  await screen.findByRole("heading", { name: /^Your files changed, so/ });
  await drawn(PLAIN);
}
const trying = () => at("try");
function askFor(question: string) {
  fireEvent.change(trying().getByRole("textbox", { name: "Your question" }), { target: { value: question } });
  fireEvent.click(trying().getByRole("button", { name: "Search" }));
}
/** What came of the question, in a sentence. The map of it has one of its own after that. */
const found = (words: RegExp | string) => waitFor(() => expect(trying().getAllByRole("status")[0]).toHaveTextContent(words));

describe("the Indexes room", () => {
  it("has its sections in order, under one title", async () => {
    await open();
    await buildTwo();
    expect(screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)).toEqual(["Indexes"]);
    expect([...document.querySelectorAll("section[id]")].map(({ id }) => id)).toEqual(["build", "vectors", "your-indexes", "benchmark", "stress-test", "try", "your-own"]);
    expect(section("Build an index").getByRole("region", { name: "Your passages as vectors" })).toBeInTheDocument(); // the map is a figure in it
    expect(section("Build an index").getByText(/It is built in this browser tab and stays there: the server never gets it/)).toBeInTheDocument();
  });

  it("has them all in its contents, from the start, and only those that are there", async () => {
    const page = await open();
    const listed = () => within(screen.getByRole("navigation", { name: "Contents" })).queryAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);
    const all = [["Build an index", "#build"], ["Your indexes", "#your-indexes"], ["Compare them", "#benchmark"], ["Under load", "#stress-test"], ["Try a question", "#try"], ["Your own", "#your-own"]];
    expect(listed()).toEqual(all);
    await buildClusters();
    expect(listed()).toEqual(all);
    for (const [title, href] of listed()) expect(document.querySelector(`section${href} h2`)).toHaveTextContent(title!);
    page.unmount();
    library = someoneNew(who, {}); // someone without a file
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(listed().map(([title]) => title)).toEqual(["Build an index", "Under load", "Your own"]));
  });

  it("says in one line, with the way to change it, what is empty until something is built", async () => {
    await open();
    for (const name of ["Your indexes", "Compare them"]) expect(section(name).getByRole("link", { name: "Choose a kind to build" })).toHaveAttribute("href", "#kinds");
    expect(document.getElementById("kinds")).toHaveAttribute("tabindex", "-1");
  });

  it("goes from nothing to two indexes to compare in two presses, each on the map once it stands", async () => {
    await open();
    expect(screen.getByRole("region", { name: "Your passages as vectors" })).toHaveTextContent("50 passages from 2 files. Each is 4 numbers, made by all-MiniLM-L6-v2.");
    press("Build Clusters");
    await drawn(/sorted into 7 cells/);
    expect(onMap()).toEqual(["Take Clusters, 7 cells off the map"]);
    press("Build Graph");
    await drawn(/linked into a graph/);
    expect(onMap()).toEqual(["Take Graph, 16 links off the map"]);
    expect(screen.getByRole("heading", { name: "Benchmark two indexes" })).toBeInTheDocument();
  });

  it("does not lose the keyboard on the way", async () => {
    await open();
    const button = screen.getByRole("button", { name: "Build Clusters" });
    button.focus();
    await buildClusters();
    expect(button).toHaveFocus();
    expect(button).toHaveAccessibleName("Choose a kind to build");
    fireEvent.click(button);
    expect(document.activeElement).toHaveAttribute("id", "kinds");
    screen.getByRole("button", { name: "Build Graph" }).focus();
    press("Build Graph");
    await drawn(/linked into a graph/);
    expect(screen.queryByRole("button", { name: /^Build / })).toBeNull(); // a link took its place
    expect(document.activeElement).toHaveAttribute("id", "build");
  });

  it("says so in the room someone went to meanwhile when a build fails", async () => {
    const page = await open();
    const slow = held<void>();
    vi.spyOn(made.lab!, "build").mockImplementationOnce(async () => { await slow.promise; throw new Error(NO_MEMORY); });
    press("Build Clusters");
    page.rerender(<App away />);
    await act(async () => slow.give());
    expect(screen.getByRole("status")).toHaveTextContent(`An index could not be built. ${NO_MEMORY}`);
  });

  it("still has them after a look at another room", async () => {
    const page = await open();
    await buildTwo();
    page.rerender(<App away />);
    expect(screen.queryByRole("region")).toBeNull();
    page.rerender(<App />);
    expect(cards()).toEqual(["Graph, 16 links", "Clusters, 7 cells"]);
    await drawn(/linked into a graph/);
  });

  it("says which indexes went when the files changed, and builds them again in one press", async () => {
    await open();
    await buildTwo();
    await filesChange({ lease: 30 });
    expect(cards()).toEqual([]);
    expect(screen.getByRole("heading", { name: "Your files changed, so 2 indexes are gone" })).toBeInTheDocument();
    expect(screen.getByText("They were built over the old passages: Graph, 16 links; Clusters, 7 cells.")).toBeInTheDocument();
    press("Build them again");
    await drawn(/linked into a graph/);
    expect(cards()).toEqual(["Graph, 16 links", "Clusters, 7 cells"]);
    expect(screen.queryByRole("heading", { name: /^Your files changed/ })).toBeNull();
  });

  it("says so when it was not the files that changed but the model, which a question brings to light", async () => {
    await open();
    await buildClusters();
    library.model = "sentence-transformers/multi-qa-MiniLM-L6-cos-v1";
    askFor("Who pays for repairs?");
    fireEvent.click(await trying().findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "The embedding model changed, so 1 index is gone" })).toBeInTheDocument();
    expect(screen.getByText("It was built over the old vectors: Clusters, 7 cells.")).toBeInTheDocument();
    expect(at("benchmark").getByText(/^The embedding model changed, so your indexes went, and what was measured of them\./)).toBeInTheDocument();
    await drawn(PLAIN);
    expect(screen.getByRole("region", { name: "Your passages as vectors" })).toHaveTextContent("made by multi-qa-MiniLM-L6-cos-v1.");
  });

  it("goes on with the passages of before while they are read again, and when that fails", async () => {
    await open();
    await buildClusters();
    const answer = held<void>();
    library.onVectors = async () => { await answer.promise; return json({ code: "http_500", message: "The database is asleep.", request_id: "r" }, 500); };
    library.files = { lease: 30, pets: 21 };
    act(() => { void ask.refreshLibrary(); });
    expect(await screen.findByRole("progressbar", { name: "Reading your passages again" })).toBeInTheDocument();
    answer.give();
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("Your passages could not be read again" + "The database is asleep.");
    expect(cards()).toEqual(["Clusters, 7 cells"]);
    await drawn(/50 passages from 2 files, sorted into 7 cells/);
    press("Build Graph");
    await drawn(/linked into a graph/);

    library.onVectors = null;
    fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
    await drawn(/51 passages from 2 files/);
    expect(cards()).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("lets go of them for someone who does not want them back", async () => {
    await open();
    await buildClusters();
    await filesChange({ lease: 30 });
    expect(screen.getByRole("heading", { name: "Your files changed, so 1 index is gone" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Build it again" })).toBeInTheDocument();
    const dismiss = section("Build an index").getByRole("button", { name: "Dismiss" });
    dismiss.focus();
    fireEvent.click(dismiss);
    expect(screen.getByRole("button", { name: "Build Clusters" })).toBeInTheDocument();
    expect(document.activeElement).toHaveAttribute("id", "build");
  });

  it("says why they could not be built again", async () => {
    await open();
    await buildClusters();
    await filesChange({ lease: 30 });
    const slow = held<void>();
    vi.spyOn(made.lab!, "build").mockImplementationOnce(async () => { await slow.promise; throw new Error(NO_MEMORY); });
    press("Build it again");
    expect(section("Build an index").queryByRole("button", { name: "Dismiss" })).toBeNull(); // not while it is on its way
    slow.give();
    expect(await screen.findByRole("alert")).toHaveTextContent(`It could not be built${NO_MEMORY}`);
    expect(screen.getByRole("button", { name: "Build it again" })).toBeEnabled();
    expect(section("Build an index").getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });

  it("has nothing left of a passage that was chosen on the map once the files changed", async () => {
    await open();
    await buildClusters();
    fireEvent.keyDown(screen.getByRole("application"), { key: "PageUp" }); // the last one
    fireEvent.keyDown(screen.getByRole("application"), { key: "Enter" });
    expect(screen.getAllByRole("heading").map((one) => one.textContent)).toContain("The vector of pets, passage 20");
    await filesChange({ diary: 3 });
    await drawn(/3 passages from 1 file/);
    expect(screen.queryByRole("heading", { name: /^The vector of/ })).toBeNull();
  });

  it("has nothing left of what a question found, and searches the next one among the passages of now", async () => {
    await open();
    await buildClusters();
    askFor("Who pays for repairs?");
    await found(/^Clusters, 7 cells found/);
    await filesChange({ diary: 3 });
    expect(trying().getByRole("status")).toBeEmptyDOMElement();
    expect(trying().queryByRole("listitem")).toBeNull();
    askFor("Who pays for repairs?");
    await found("The exact scan compared your question with all 3 passages.");
    expect(within(trying().getByRole("region", { name: "Exact scan" })).getAllByRole("listitem").map((one) => one.textContent!.includes("diary"))).toEqual([true, true, true]);
  });

  it("ends a benchmark that is under way when the files change, and has nothing left of its numbers", async () => {
    await open();
    await buildClusters();
    fireEvent.click(at("benchmark").getByRole("button", { name: "Benchmark" }));
    await at("benchmark").findByRole("button", { name: "Stop" });
    await filesChange({ lease: 30 });
    expect(at("benchmark").getByText(/^Your files changed, so your indexes went, and what was measured of them\./)).toBeInTheDocument();
    expect(at("benchmark").queryByRole("button", { name: "Stop" })).toBeNull();
    expect(at("benchmark").queryByRole("table")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tells of the newest index what its build did, and of the others when asked", async () => {
    await open();
    await buildTwo();
    const [graph, clusters] = screen.getAllByRole("group").filter((group) => group.textContent!.startsWith("What the build did"));
    expect(await within(graph).findByText(/^\d[\d,]* links, \d+ for each on average$/)).toBeInTheDocument();
    expect(within(graph).getAllByRole("listitem")).toHaveLength(2);
    // It was the newest one before.
    expect(within(clusters).queryByRole("listitem")).toBeNull();
    fireEvent.click(within(clusters).getByText("What the build did"));
    expect(await within(clusters).findByText("7 centers, one for each cell")).toBeInTheDocument();
  });

  it("offers the next experiment of the guide at the start of the room", async () => {
    await open();
    expect(screen.getByRole("complementary", { name: "The next experiment" })).toHaveTextContent(/^Experiment 1 of \d+: /);
  });

  it("has nothing between its own sentence and building an index on a phone: the experiment comes after that", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === "(max-width: 39.9375rem)", addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
    await open();
    const [top, after] = screen.getAllByRole("complementary", { name: "The next experiment" });
    expect(top).toHaveClass("max-sm:hidden"); // so only the other one is there
    expect(screen.getByRole("region", { name: "Build an index" }).compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(after).not.toHaveClass("max-sm:hidden");
  });

  it("starts with the passages of the file in the address standing out, for someone who comes from its page", async () => {
    window.history.replaceState(null, "", "/indexes?file=pets");
    render(<App />);
    await drawn(/; only those of pets stand out/);
  });
});

describe("with little to search", () => {
  it("says that this is too little to tell indexes apart, and leads to vectors made up for it", async () => {
    library = someoneNew(who, { lease: 2 });
    await open();
    expect(screen.getByText("You have 2 passages: too few to tell indexes apart")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "try 20,000 made-up vectors" })).toHaveAttribute("href", "#stress-test");
  });

  it("says nothing of the kind from fifty passages on", async () => {
    await open(); // thirty and twenty
    expect(screen.queryByText(/too few to tell indexes apart/)).toBeNull();
  });
});
