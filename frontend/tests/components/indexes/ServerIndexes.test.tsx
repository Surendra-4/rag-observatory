import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerIndexes } from "@/components/indexes/lab/ServerIndexes";
import { ToastProvider } from "@/components/ui/Toast";
import { setToken } from "@/lib/auth/token";
import { signInAs } from "../../setup/accountServer";
import { held, json } from "../../unit/studyServer";
import { IndexServer, profile, RECIPES } from "./indexServer";

const who = vi.hoisted(() => ({ id: "", is_admin: false }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: who }) }));

let server: IndexServer;
let people = 0;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  who.id = `person-${++people}`; // how a server is set up is asked for once per account, so each test is someone new
  who.is_admin = true;
  signInAs(who.id);
  server = new IndexServer();
});

afterEach(() => {
  cleanup(); // before the server goes: what is still open asks it again and again
  setToken(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = () => render(<ToastProvider><ServerIndexes /></ToastProvider>);
/** For the admin, once the indexes are there. */
async function open() {
  const before = server.asked("GET", "/jobs").length;
  const page = show();
  await screen.findByRole("heading", { name: "Compare recipes" });
  await waitFor(() => expect(server.asked("GET", "/jobs")).toHaveLength(before + 2));
  await later(10); // and what the server says about its jobs
  return page;
}
const row = (name: string) => within(screen.getByText(name, { selector: "bdi" }).closest("li")!);
const refused = (status: number, code: string, message: string, details: object = {}) => () => json({ code, message, details, request_id: "req-1" }, status);

describe("who gets the server's indexes", () => {
  it.each([["the admin", true], ["a member", false]])("nobody does on a server that has none: %s sees nothing", async (_, is_admin) => {
    who.is_admin = is_admin;
    server.hosted = true;
    const { container } = show();
    await waitFor(() => expect(server.sent.length).toBeGreaterThan(0));
    await later(1000);
    expect(container.querySelector("section")).toBeNull();
    expect(server.asked("GET", "/indexes")).toHaveLength(0);
  });

  it("a member of a full server is told in one sentence that they are the admin's, and nothing is asked for them", async () => {
    who.is_admin = false;
    show();
    const section = await screen.findByRole("region", { name: "Server indexes" });
    expect(section).toHaveTextContent("This server also has indexes of its own, and only the admin can build them and choose the one that answers questions.");
    expect(section).toHaveAttribute("id", "server-indexes");
    expect(within(section).queryByRole("button")).toBeNull();
    expect(server.sent.map(({ path }) => path)).toEqual(["/api/v1/study/setup"]);
  });

  it("nothing is said before the server has said which it is", async () => {
    who.is_admin = false;
    const answer = held<Response>();
    server.instead.set("GET /study/setup", () => answer.promise);
    const { container } = show();
    await later(500);
    expect(container.querySelector("section")).toBeNull();
    await act(async () => answer.give(json({ hosted: false, left_out: [] })));
    expect(await screen.findByRole("region", { name: "Server indexes" })).toBeInTheDocument();
  });

  it("a member is told when the server did not say which it is, and can ask again", async () => {
    who.is_admin = false;
    server.instead.set("GET /study/setup", refused(500, "internal_error", "Something went wrong on the server."));
    show();
    const problem = await screen.findByRole("alert");
    expect(problem).toHaveTextContent("The server did not say whether it has indexes of its own" + "Something went wrong on the server.");
    expect(screen.getByRole("region", { name: "Server indexes" })).toContainElement(problem);
    server.instead.clear();
    fireEvent.click(within(problem).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/^This server also has indexes of its own/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the admin is told when the server does not answer, and can ask again", async () => {
    server.instead.set("GET /status", refused(503, "service_unavailable", "The server is starting."));
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("The server is starting.");
    server.instead.clear();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Compare recipes" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["with none built", [], []],
    ["with two built", [profile("small", "ivf_pq"), profile("fast", "hnsw")], ["small", "fast"]],
  ])("the headings give the order of the page, %s: one title, its parts, then each index", async (_, indexes, names) => {
    server.indexes = indexes;
    await open();
    const at = (level: number) => screen.queryAllByRole("heading", { level });
    expect(at(2)).toHaveLength(1);
    expect(at(3).map((heading) => heading.textContent)).toEqual(["Answering questions now", "Built on this server", "Compare recipes"]);
    expect(at(4).map((heading) => heading.querySelector("bdi")?.textContent)).toEqual(names);
  });
});

describe("the index that answers questions", () => {
  const inUse = () => screen.getByRole("heading", { name: "Answering questions now" }).nextElementSibling;

  it("is the default one when the list names none", async () => {
    server.indexes = [profile("small", "ivf_pq")];
    await open();
    expect(inUse()).toHaveTextContent("The default index");
    expect(row("small").queryByText("In use")).toBeNull();
    expect(screen.queryByRole("button", { name: "Use the default index" })).toBeNull();
  });

  it("can be another one, and the default one again", async () => {
    server.indexes = [profile("small", "ivf_pq"), profile("quick", "hnsw")];
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Use small" }));
    expect(await screen.findByText("Now answering with small")).toBeInTheDocument();
    await waitFor(() => expect(inUse()).toHaveTextContent("small"));
    expect(row("small").getByText("In use")).toBeInTheDocument();
    expect(row("small").queryByRole("button", { name: "Use small" })).toBeNull();
    expect(row("quick").queryByText("In use")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Use the default index" }));
    await waitFor(() => expect(inUse()).toHaveTextContent("The default index"));
    expect(server.asked("POST", "/indexes/activate-default")).toHaveLength(1);
  });

  it("comes with what switching does not change, and how long it lasts", async () => {
    await open();
    const section = screen.getByRole("region", { name: "Server indexes" });
    expect(section).toHaveTextContent("So clusters and graphs change nothing in their answers.");
    expect(section).toHaveTextContent("A restart, or any change to the files, brings the default index back.");
  });
});

describe("one of the server's indexes", () => {
  it("shows what it is, what it finds and how it was set", async () => {
    server.indexes = [
      profile("small", "ivf_pq", { metrics: { recall_at_k: 0.934 }, build_params: { nlist: 55, pq_m: 48 }, search_params: { nlist: 55, nprobe: 8 } }),
      profile("codes", "hnsw_pq"),
    ];
    await open();
    const [small, codes] = [row("small"), row("codes")];
    expect(small.getByText("IVF-PQ")).toBeInTheDocument();
    expect(small.getByText(/^3,000 passages, finds 93.4% of the true nearest, built today/)).toBeInTheDocument();
    expect(small.getByText("nlist 55, pq_m 48, nprobe 8")).toBeInTheDocument();
    // One the lab does not have goes by the server's own name.
    expect(codes.getByText("HNSW-PQ (graph + compressed)")).toBeInTheDocument();
    expect(codes.getByText(/not measured/)).toBeInTheDocument();
  });

  it("says why it cannot be used any more, beside it", async () => {
    server.indexes = [profile("small", "ivf_pq"), profile("quick", "hnsw")];
    const issue = "The corpus has changed since this index was built. Rebuild to include the current documents.";
    server.instead.set("POST /indexes/small/switch", refused(409, "index_incompatible", "x", {
      compatibility: { index_name: "small", compatible: false, action: "rebuild", message: "Rebuild now?", issues: [{ field: "corpus_fingerprint", severity: "rebuild", message: issue }] },
    }));
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Use small" }));
    expect(await row("small").findByText("small does not fit this server any more")).toBeInTheDocument();
    expect(row("small").getByText(issue)).toBeInTheDocument();
    expect(row("quick").queryByText(issue)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(row("small").getByRole("button", { name: "Use small" })).toBeEnabled();
  });

  it("says so when the server refuses for another reason", async () => {
    server.indexes = [profile("small", "ivf_pq")];
    server.instead.set("POST /indexes/small/switch", refused(409, "http_409", "The library changed after this index was built."));
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Use small" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The library changed after this index was built.");
  });

  it("can be checked without being used", async () => {
    server.indexes = [profile("small", "ivf_pq")];
    server.instead.set("GET /indexes/small/compatibility", () => json({ report: { index_name: "small", compatible: true, action: "reuse", message: "x", issues: [] } }));
    await open();
    fireEvent.click(row("small").getByRole("button", { name: /^Check if it still fits/ }));
    expect(await row("small").findByText("small still fits: it holds the passages on this server now")).toBeInTheDocument();
    expect(server.asked("POST", "/switch")).toHaveLength(0);
  });

  it("goes only after a second press", async () => {
    server.indexes = [profile("small", "ivf_pq")];
    await open();
    fireEvent.click(row("small").getByRole("button", { name: /^Delete (?!index)/ }));
    expect(server.asked("DELETE", "/indexes/small")).toHaveLength(0);
    fireEvent.click(row("small").getByRole("button", { name: /^Delete index / }));
    expect(await screen.findByText(/^There are none yet\./)).toBeInTheDocument();
    expect(server.asked("DELETE", "/indexes/small")).toHaveLength(1);
    expect(screen.getByText("Deleted small")).toBeInTheDocument();
  });

  it("is not said to be deleted when its files are still there", async () => {
    server.indexes = [profile("small", "ivf_pq")];
    server.notCleaned = 1;
    await open();
    fireEvent.click(row("small").getByRole("button", { name: /^Delete (?!index)/ }));
    fireEvent.click(row("small").getByRole("button", { name: /^Delete index / }));
    expect(await screen.findByText("small is off the list, but its files could not be removed and may still hold text. The server’s log says where.")).toBeInTheDocument();
    expect(screen.queryByText("Deleted small")).toBeNull();
  });

  it("are not said never to have been there when their list could not be read", async () => {
    server.problem = "The list of the indexes built earlier could not be read, so they are missing here. Build them again.";
    await open();
    expect(screen.getByText(server.problem)).toBeInTheDocument();
    expect(screen.queryByText(/^There are none yet\./)).toBeNull();
    expect(screen.getByRole("button", { name: "New index" })).toBeInTheDocument();
  });

  it("shows which of the two is at work, and the other waits", async () => {
    server.indexes = [profile("small", "ivf_pq")];
    server.instead.set("DELETE /indexes/small", () => new Promise(() => {}));
    await open();
    fireEvent.click(row("small").getByRole("button", { name: /^Delete (?!index)/ }));
    fireEvent.click(row("small").getByRole("button", { name: /^Delete index / }));
    await waitFor(() => expect(row("small").getByRole("button", { busy: true })).toHaveTextContent("Delete"));
    expect(row("small").getByRole("button", { name: "Use small" })).toBeDisabled();
    expect(row("small").getByRole("button", { name: "Use small" })).not.toHaveAttribute("aria-busy");
  });
});

/** The sheet for a new index, once the server has looked at its first settings. */
async function openSheet() {
  await open();
  fireEvent.click(screen.getAllByRole("button", { name: "New index" })[0]);
  await later(300);
  return within(screen.getByRole("dialog"));
}

describe("a new index", () => {
  it("is built from the recipe, with settings that fit the library, and under a name that is free", async () => {
    server.indexes = [profile("ivf", "ivf"), profile("ivf-2", "ivf")];
    const sheet = await openSheet();
    fireEvent.click(sheet.getByRole("radio", { name: /^Clusters/ }));
    expect(sheet.getByLabelText("Name")).toHaveValue("ivf-3");
    fireEvent.change(sheet.getByLabelText("Cells searched"), { target: { value: "12" } });
    fireEvent.click(sheet.getByRole("button", { name: "Build" }));
    await waitFor(() => expect(server.asked("POST", "/indexes")).toHaveLength(1));
    const settings = { nlist: 55, nprobe: 12 };
    expect(server.asked("POST", "/indexes")[0].body).toEqual({ name: "ivf-3", backend: "faiss", index_type: "ivf", build_params: settings, search_params: settings, make_active: false });
  });

  it("shows how far it is until it is built, and is then in the list", async () => {
    const sheet = await openSheet();
    fireEvent.click(sheet.getByRole("button", { name: "Build" }));
    expect(await screen.findByRole("progressbar", { name: "Building hnsw" })).toBeInTheDocument();
    server.jobs[0] = { ...server.jobs[0], progress: 70, message: "Building vector index" };
    await later(700);
    expect(screen.getByRole("progressbar", { name: "Building hnsw" })).toHaveAttribute("aria-valuenow", "70");
    expect(screen.getByText("Building vector index")).toBeInTheDocument();
    server.indexes = [profile("hnsw", "hnsw")];
    server.jobs[0] = { ...server.jobs[0], status: "succeeded", progress: 100, result: { index_name: "hnsw", made_active: false } };
    await later(700);
    expect(await screen.findByText("Built hnsw")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(await row("hnsw").findByText("HNSW")).toBeInTheDocument();
    // Nobody asks for a job that is over.
    const asked = server.sent.length;
    await later(5000);
    expect(server.sent).toHaveLength(asked);
  });

  it("is not said to be missing while the first one is built", async () => {
    const sheet = await openSheet();
    expect(screen.getByText(/^There are none yet\./)).toBeInTheDocument();
    fireEvent.click(sheet.getByRole("button", { name: "Build" }));
    await screen.findByRole("progressbar", { name: "Building hnsw" });
    expect(screen.queryByText(/^There are none yet\./)).toBeNull();
    server.jobs[0] = { ...server.jobs[0], status: "failed", error: "No space left." };
    await later(700);
    expect(await screen.findByText(/^There are none yet\./)).toBeInTheDocument();
  });

  it("waits for the one that is being built, so that none is lost from sight", async () => {
    server.indexes = [profile("small", "ivf_pq")];
    server.job("index_build", "Build index large", { progress: 40 });
    const sheet = await openSheet();
    expect(sheet.getByRole("button", { name: "Build" })).toBeDisabled();
    expect(sheet.getByText("large is being built. The next one can start after that.")).toBeInTheDocument();
    server.jobs[0] = { ...server.jobs[0], status: "succeeded", progress: 100, result: { index_name: "large", made_active: false } };
    await later(700);
    await waitFor(() => expect(sheet.getByRole("button", { name: "Build" })).toBeEnabled());
    expect(sheet.getByText("3,000 passages")).toBeInTheDocument();
  });

  it("answers questions at once when that was asked for", async () => {
    const sheet = await openSheet();
    fireEvent.click(sheet.getByRole("checkbox", { name: "Use it as soon as it is built" }));
    fireEvent.click(sheet.getByRole("button", { name: "Build" }));
    await screen.findByRole("progressbar", { name: "Building hnsw" });
    expect(server.asked("POST", "/indexes")[0].body).toMatchObject({ make_active: true });
    server.jobs[0] = { ...server.jobs[0], status: "succeeded", result: { index_name: "hnsw", made_active: true } };
    await later(700);
    expect(await screen.findByText("hnsw is built and answers questions now")).toBeInTheDocument();
  });

  it("says why it is not in use when that was asked for and did not happen", async () => {
    server.job("index_build", "Build index small");
    await open();
    await screen.findByRole("progressbar", { name: "Building small" });
    const because = "The library changed after this index was built. Build the index again, then switch to it.";
    server.jobs[0] = { ...server.jobs[0], status: "succeeded", result: { index_name: "small", made_active: false, not_active_because: because } };
    await later(700);
    expect(await screen.findByText("small is built, but not in use")).toBeInTheDocument();
    expect(screen.getByText(because)).toBeInTheDocument();
    expect(screen.queryByText("Built small")).toBeNull();
  });

  it("says why it has no measurements when it could not be measured", async () => {
    server.job("index_build", "Build index small");
    await open();
    await screen.findByRole("progressbar", { name: "Building small" });
    server.jobs[0] = { ...server.jobs[0], status: "succeeded", result: { index_name: "small", made_active: false, not_measured_because: "Measuring it failed (MemoryError)." } };
    await later(700);
    expect(await screen.findByText("small is built, but not measured")).toBeInTheDocument();
    expect(screen.getByText("Measuring it failed (MemoryError).")).toBeInTheDocument();
  });

  it("says why it was not built", async () => {
    server.job("index_build", "Build index small");
    await open();
    await screen.findByRole("progressbar", { name: "Building small" });
    server.jobs[0] = { ...server.jobs[0], status: "failed", error: "The index was deleted while it was being measured." };
    await later(700);
    expect(await screen.findByRole("alert")).toHaveTextContent("small was not built");
    expect(screen.getByRole("alert")).toHaveTextContent("The index was deleted while it was being measured.");
  });

  it("is found again by a page opened while it is built, and not once it is over", async () => {
    server.job("index_build", "Build index small", { progress: 40, message: "Building vector index" });
    const { unmount } = await open();
    expect(await screen.findByRole("progressbar", { name: "Building small" })).toHaveAttribute("aria-valuenow", "40");
    unmount();
    server.jobs[0] = { ...server.jobs[0], progress: 60 };
    const again = await open();
    expect(await screen.findByRole("progressbar", { name: "Building small" })).toHaveAttribute("aria-valuenow", "60");
    again.unmount();
    server.jobs[0] = { ...server.jobs[0], status: "failed", error: "No space left." };
    await open();
    await later(1000);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is not lost when the server cannot be reached for a while", async () => {
    server.job("index_build", "Build index small", { progress: 40 });
    await open();
    await screen.findByRole("progressbar", { name: "Building small" });
    server.instead.set("GET /jobs/job_1", () => Promise.reject(new TypeError("network error")));
    await later(700);
    expect(await screen.findByText("The server does not answer. It is asked again until it does.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    await later(700);
    server.instead.clear();
    server.jobs[0] = { ...server.jobs[0], progress: 90 };
    await later(700);
    expect(screen.getByRole("progressbar", { name: "Building small" })).toHaveAttribute("aria-valuenow", "90");
    expect(screen.queryByText("The server does not answer. It is asked again until it does.")).toBeNull();
  });

  it("is asked for again when the server did not say whether there is one, and until then that is said", async () => {
    server.job("index_build", "Build index small", { progress: 40 });
    server.instead.set("GET /jobs", refused(503, "service_unavailable", "The server is busy."));
    await open();
    expect(await screen.findByText("The server did not say whether it is building one now. It is asked again until it does.")).toBeInTheDocument();
    expect(screen.getByText("The server did not say whether a comparison is running. It is asked again until it does.")).toBeInTheDocument();
    server.instead.clear();
    await later(5000);
    expect(await screen.findByRole("progressbar", { name: "Building small" })).toBeInTheDocument();
    expect(screen.queryByText(/^The server did not say/)).toBeNull();
  });

  it.each([[401, "Sign in again."], [403, "Only the admin can see this."], [500, "Something went wrong on the server."]])("is not asked for again and again when the server refuses with a %i: that is shown, and asked once more on request", async (status, message) => {
    server.job("index_build", "Build index small", { progress: 40 });
    await open();
    await screen.findByRole("progressbar", { name: "Building small" });
    server.instead.set("GET /jobs/job_1", refused(status, "refused", message));
    await later(700);
    const problem = await screen.findByRole("alert");
    expect(problem).toHaveTextContent(`The server does not say how far small is${message}`);
    expect(screen.queryByText(/It is asked again until it does\./)).toBeNull();
    const asked = server.asked("GET", "/jobs/job_1").length;
    await later(10_000);
    expect(server.asked("GET", "/jobs/job_1")).toHaveLength(asked);

    server.instead.clear();
    server.jobs[0] = { ...server.jobs[0], progress: 90 };
    fireEvent.click(within(problem).getByRole("button", { name: "Try again" }));
    await later(700);
    expect(screen.getByRole("progressbar", { name: "Building small" })).toHaveAttribute("aria-valuenow", "90");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is not asked for again and again either when the server refuses to say whether there is one", async () => {
    server.job("index_build", "Build index small", { progress: 40 });
    server.instead.set("GET /jobs", refused(500, "internal_error", "Something went wrong on the server."));
    await open();
    const [building, comparing] = await screen.findAllByRole("alert");
    expect(building).toHaveTextContent("The server did not say whether it is building one now" + "Something went wrong on the server.");
    expect(comparing).toHaveTextContent("The server did not say whether a comparison is running" + "Something went wrong on the server.");
    const asked = server.asked("GET", "/jobs").length;
    await later(12_000);
    expect(server.asked("GET", "/jobs")).toHaveLength(asked);
    server.instead.clear();
    fireEvent.click(within(building).getByRole("button", { name: "Try again" }));
    await later(10);
    expect(await screen.findByRole("progressbar", { name: "Building small" })).toBeInTheDocument();
  });

  it("is over when the server was started again and has forgotten it", async () => {
    server.job("index_build", "Build index small", { progress: 40 });
    await open();
    await screen.findByRole("progressbar", { name: "Building small" });
    server.jobs = [];
    await later(700);
    expect(await screen.findByText("small was not built")).toBeInTheDocument();
    expect(screen.getByText("The server was started again before this was done. Start it once more.")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});

describe("the sheet for a new index", () => {
  it("does not offer what the server cannot build, and says why", async () => {
    server.recipes = RECIPES.map((recipe) => (recipe.id === "pq" ? { ...recipe, unavailable: "This server's FAISS has no product quantization." } : recipe));
    const sheet = await openSheet();
    const [able, unable] = [sheet.getByRole("radio", { name: /^Clusters/ }), sheet.getByRole("radio", { name: /^Compressed/ })];
    expect(able).toBeEnabled();
    expect(unable).toBeDisabled();
    expect(unable.closest("label")).toHaveTextContent("This server's FAISS has no product quantization.");
    // The comparison does not offer it either.
    expect(screen.getByRole("checkbox", { name: /^Compressed/ })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /^Clusters IVF$/ })).toBeEnabled();
  });

  it("counts the recipes there are", async () => {
    const sheet = await openSheet();
    expect(sheet.getAllByRole("radio")).toHaveLength(4);
    fireEvent.click(sheet.getByRole("button", { name: "Show all 8 recipes" }));
    expect(sheet.getAllByRole("radio")).toHaveLength(8);
  });

  it("puts what the server has against a setting beside that setting", async () => {
    server.instead.set("POST /indexes", refused(400, "recipe_invalid", "Two things.", {
      recipe_errors: [{ field: "efSearch", message: "efSearch is too low." }, { field: "recipe", message: "This recipe needs more passages." }],
    }));
    const sheet = await openSheet();
    fireEvent.click(sheet.getByRole("button", { name: "Build" }));
    const setting = sheet.getByLabelText("Candidates while searching");
    await waitFor(() => expect(setting).toHaveAccessibleDescription(expect.stringContaining("efSearch is too low.")));
    expect(sheet.getByLabelText("Links per passage")).not.toHaveAccessibleDescription(expect.stringContaining("efSearch is too low."));
    expect(within(sheet.getByRole("group", { name: "Recipe" })).getByRole("alert")).toHaveTextContent("This recipe needs more passages.");
    expect(sheet.getByRole("button", { name: "Build" })).toBeDisabled();
    // Another value is another question.
    fireEvent.change(setting, { target: { value: "80" } });
    expect(setting).not.toHaveAccessibleDescription(expect.stringContaining("efSearch is too low."));
    expect(sheet.getByRole("button", { name: "Build" })).toBeEnabled();
  });

  it("shows what the server has against the settings before they are sent", async () => {
    server.instead.set("POST /indexes/recipes/validate", () => json({
      validation: { ok: false, recipe: "hnsw", factory_string: "", resolved_params: {}, errors: [{ field: "M", message: "HNSW neighbors (M) must be in [4, 128]; got 2" }], warnings: [], estimate: null },
    }));
    const sheet = await openSheet();
    await waitFor(() => expect(sheet.getByLabelText("Links per passage")).toBeInvalid());
    expect(sheet.getByLabelText("Links per passage")).toHaveAccessibleDescription(expect.stringContaining("got 2"));
    expect(sheet.getByRole("button", { name: "Build" })).toBeDisabled();
  });

  it("takes only whole numbers, and asks the server about nothing else", async () => {
    const sheet = await openSheet();
    const asked = server.asked("POST", "/validate").length;
    fireEvent.change(sheet.getByLabelText("Links per passage"), { target: { value: "" } });
    await later(500);
    expect(sheet.getByLabelText("Links per passage")).toHaveAccessibleDescription(expect.stringContaining("This has to be a whole number."));
    expect(sheet.getByRole("button", { name: "Build" })).toBeDisabled();
    expect(server.asked("POST", "/validate")).toHaveLength(asked);
  });

  it("offers only what divides the vector where a setting has to", async () => {
    const sheet = await openSheet();
    fireEvent.click(sheet.getByRole("radio", { name: /^Compressed/ }));
    const parts = sheet.getByLabelText("Parts per vector");
    expect(within(parts).getAllByRole("option").map((option) => option.textContent)).toEqual(["1", "2", "3", "4", "6", "8", "12", "16", "24", "32", "48", "64", "96"]);
    expect(parts).toHaveValue("8");
  });

  it("does not take a name the server would refuse, or one there is already", async () => {
    server.indexes = [profile("small", "ivf_pq")];
    const sheet = await openSheet();
    const name = sheet.getByLabelText("Name");
    for (const [typed, problem] of [["small", "There is already an index called small."], ["Small", "There is already an index called small."], ["-x", "start with a letter or a digit"], ["", "Use letters from a to z"], ["my index", "Use letters from a to z"]]) {
      fireEvent.change(name, { target: { value: typed } });
      expect(name).toHaveAccessibleDescription(expect.stringContaining(problem));
      expect(sheet.getByRole("button", { name: "Build" })).toBeDisabled();
    }
    fireEvent.change(name, { target: { value: "small.2" } });
    expect(name).toBeValid();
    expect(sheet.getByRole("button", { name: "Build" })).toBeEnabled();
  });

  it("suggests a name that is still free, whatever the case of the others", async () => {
    server.indexes = [profile("HNSW", "hnsw"), profile("hnsw-2", "hnsw")];
    const sheet = await openSheet();
    expect(sheet.getByLabelText("Name")).toHaveValue("hnsw-3");
  });

  it("shows what it takes, asked for once a change has settled, and never the answer to older settings", async () => {
    const sheet = await openSheet();
    expect(sheet.getByText("5.0 MB")).toBeInTheDocument();
    expect(sheet.getByText("4.4 MB")).toBeInTheDocument(); // 3,000 passages of 384 numbers in full
    expect(server.asked("POST", "/validate")).toHaveLength(1);

    const answers: Array<{ M: number; give: (memory: number) => void }> = [];
    const validation = { ok: true, recipe: "hnsw", factory_string: "HNSW", resolved_params: {}, errors: [], warnings: [] };
    server.instead.set("POST /indexes/recipes/validate", () => {
      const answer = held<Response>();
      const { params } = server.asked("POST", "/validate").at(-1)!.body as { params: { M: number } };
      answers.push({ M: params.M, give: (memory_bytes) => answer.give(json({ validation: { ...validation, estimate: { memory_bytes, min_training_points: null } } })) });
      return answer.promise;
    });
    const links = sheet.getByLabelText("Links per passage");
    for (const value of ["4", "48"]) fireEvent.change(links, { target: { value } });
    await later(300);
    fireEvent.change(links, { target: { value: "64" } });
    await later(300);
    expect(answers.map(({ M }) => M)).toEqual([48, 64]);
    await act(async () => answers[1].give(7 * 1024 * 1024));
    await act(async () => answers[0].give(6 * 1024 * 1024));
    expect(await sheet.findByText("7.0 MB")).toBeInTheDocument();
    await later(100);
    expect(sheet.queryByText("6.0 MB")).toBeNull();
  });

  it("says why the server did not check the settings, asks again on request, and builds all the same", async () => {
    const sheet = await openSheet();
    expect(sheet.getByText("5.0 MB")).toBeInTheDocument();
    server.instead.set("POST /indexes/recipes/validate", refused(503, "service_unavailable", "The server is busy."));
    const links = sheet.getByLabelText("Links per passage");
    fireEvent.change(links, { target: { value: "48" } });
    await later(300);
    expect(await sheet.findByRole("alert")).toHaveTextContent("The server did not work this out" + "The server is busy.");
    expect(sheet.getByText("You can build all the same: the server checks the settings again first.")).toBeInTheDocument();
    expect(sheet.queryByText("5.0 MB")).toBeNull(); // that was for other settings
    expect(sheet.getByRole("button", { name: "Build" })).toBeEnabled();
    const asked = server.asked("POST", "/validate").length;
    await later(5000);
    expect(server.asked("POST", "/validate")).toHaveLength(asked); // not by itself
    server.instead.clear();
    fireEvent.click(sheet.getByRole("button", { name: "Try again" }));
    await later(300);
    expect(await sheet.findByText("5.0 MB")).toBeInTheDocument();
    server.instead.set("POST /indexes/recipes/validate", () => Promise.reject(new TypeError("network error")));
    fireEvent.change(links, { target: { value: "64" } });
    await later(300);
    expect(await sheet.findByRole("alert")).toHaveTextContent("The server could not be reached.");
  });

  it("builds nothing over no passages", async () => {
    server.passages = 0;
    const sheet = await openSheet();
    expect(sheet.getByText("Add files first")).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: "Build" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Compare 3" })).toBeDisabled();
  });

  it("stays open and says why when the build could not start", async () => {
    server.instead.set("POST /indexes", refused(500, "internal_error", "Something went wrong on the server."));
    const sheet = await openSheet();
    fireEvent.click(sheet.getByRole("button", { name: "Build" }));
    expect(await sheet.findByRole("alert")).toHaveTextContent("Something went wrong on the server.");
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});

const measured = (recipe: string, recall: number, ms: number, bytes: number) => ({
  index_name: recipe, recipe, factory_string: `made-of-${recipe}`, k: 10, num_vectors: 3000, dimension: 384, recall_at_k: recall, mrr: 1, ndcg_at_k: 0.98, latency_ms_mean: ms,
  latency_ms_p50: ms, latency_ms_p95: ms * 2, queries_per_sec: 1000 / ms, build_seconds: 1.5, ingest_vectors_per_sec: 2000, index_size_bytes: bytes, estimated_memory_bytes: bytes, timestamp: 0,
});
const comparison = {
  k: 10, num_vectors: 3000, dimension: 384, artifact: "/srv/experiments/artifacts/index_benchmark_1.json",
  results: [measured("flat", 1, 0.4, 4_600_000), measured("hnsw_pq", 0.62, 0.05, 900_000), measured("ivf_pq", 0.62, 0.031, 300_000)],
  skipped: [{ recipe: "multi_d_adc", reason: "This recipe takes at least 256 passages to train, and the library has 90. Choose IVF-PQ with pq_nbits 6 or less, or add files." }],
};
const cells = (name: string) => {
  const line = within(screen.getByRole("table", { name: "The recipes compared" })).getByText(name).closest("tr")!;
  return within(line).getAllByRole("cell").map((cell) => cell.textContent);
};

describe("the comparison", () => {
  it("asks for the chosen recipes, with settings that fit the library", async () => {
    server.passages = 90;
    await open();
    fireEvent.click(screen.getByRole("checkbox", { name: /^Graph/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /^Compressed/ }));
    fireEvent.click(screen.getByRole("button", { name: "Compare 3" }));
    await waitFor(() => expect(server.asked("POST", "/indexes/benchmark")).toHaveLength(1));
    // With its own 100 cells and 8 bits the server would have to leave both out.
    expect(server.asked("POST", "/indexes/benchmark")[0].body).toEqual({
      recipes: ["flat", "pq", "ivf_pq"], k: 10, persist: true, params: { flat: {}, pq: { pq_m: 8, pq_nbits: 6 }, ivf_pq: { nlist: 9, nprobe: 8, pq_m: 8, pq_nbits: 6 } },
    });
  });

  it("shows what was measured, which is best at what, and what was left out and why", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Compare 3" }));
    expect(await screen.findByRole("progressbar", { name: "Comparing recipes" })).toBeInTheDocument();
    server.jobs[0] = { ...server.jobs[0], status: "succeeded", progress: 100, result: comparison };
    await later(700);
    expect(await screen.findByRole("table", { name: "The recipes compared" })).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(cells("Exact scan")).toEqual(["Exact scanmade-of-flat", "best100%", "0.980", "1.000", "0.4 ms", "0.8 ms", "2,500", "1.5 s", "4.4 MB"]);
    expect(cells("Clusters + compressed")).toEqual(["Clusters + compressedmade-of-ivf_pq", "62%", "0.980", "1.000", "best0.031 ms", "0.062 ms", "32,258", "1.5 s", "best293 KB"]);
    expect(cells("HNSW-PQ (graph + compressed)")[0]).toBe("HNSW-PQ (graph + compressed)made-of-hnsw_pq");
    expect(screen.getByText("1 recipe could not be measured")).toBeInTheDocument();
    // The server's reason, whole.
    expect(screen.getByText(comparison.skipped[0].reason, { exact: false }).closest("li")).toHaveTextContent(`Multi-D-ADC (IVF-PQ, ADC scan): ${comparison.skipped[0].reason}`);
    expect(screen.getByText(comparison.artifact)).toBeInTheDocument();
  });

  it.each([["nothing", null], ["no rows", { ...comparison, results: undefined }], ["a row without its recall", { ...comparison, results: [{ ...comparison.results[0], recall_at_k: undefined }] }]])("says so when the results came in a form it does not know: %s", async (_, result) => {
    server.job("index_benchmark", "Benchmark recipes", { status: "succeeded", result: result as Record<string, unknown> | null });
    await open();
    expect(await screen.findByRole("alert")).toHaveTextContent("The results cannot be shown" + "This page does not know the form they came in. Reload it: the server may have a newer one.");
    expect(screen.queryByRole("table", { name: "The recipes compared" })).toBeNull();
  });

  it("calls none the best where all read the same", async () => {
    server.job("index_benchmark", "Benchmark recipes", { status: "succeeded", result: { ...comparison, results: [measured("flat", 1, 0.4001, 4_600_000), measured("hnsw", 1, 0.4002, 4_600_100)] } });
    await open();
    expect(await screen.findByRole("table", { name: "The recipes compared" })).toBeInTheDocument();
    expect(screen.queryByText("best")).toBeNull();
  });

  it("can be put in another order", async () => {
    server.job("index_benchmark", "Benchmark recipes", { status: "succeeded", result: comparison });
    await open();
    const table = within(await screen.findByRole("table", { name: "The recipes compared" }));
    const order = () => table.getAllByRole("row").slice(1).map((line) => within(line).getAllByRole("cell")[0].textContent?.split("made-of-")[1]);
    expect(order()[0]).toBe("flat");
    fireEvent.click(table.getByRole("button", { name: "Size of the index" }));
    fireEvent.click(table.getByRole("button", { name: "Size of the index" }));
    expect(order()).toEqual(["ivf_pq", "hnsw_pq", "flat"]);
  });

  it("is still there when the page is opened again: under way, or with its results", async () => {
    server.job("index_benchmark", "Benchmark recipes", { progress: 45, message: "Measuring" });
    const { unmount } = await open();
    expect(await screen.findByRole("progressbar", { name: "Comparing recipes" })).toHaveAttribute("aria-valuenow", "45");
    fireEvent.click(screen.getByRole("button", { name: "Compare 3" }));
    expect(server.asked("POST", "/indexes/benchmark")).toEqual([]); // one at a time
    unmount();
    server.jobs[0] = { ...server.jobs[0], status: "succeeded", result: comparison };
    await open();
    expect(await screen.findByRole("table", { name: "The recipes compared" })).toBeInTheDocument();
  });

  it("says why it failed, but not again on another day", async () => {
    server.job("index_benchmark", "Benchmark recipes");
    const { unmount } = await open();
    await screen.findByRole("progressbar", { name: "Comparing recipes" });
    server.jobs[0] = { ...server.jobs[0], status: "failed", error: "No recipe could be measured." };
    await later(700);
    expect(await screen.findByRole("alert")).toHaveTextContent("No recipe could be measured.");
    unmount();
    await open();
    await later(1000);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
