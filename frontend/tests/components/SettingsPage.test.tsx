import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsDashboard } from "@/components/settings/SettingsDashboard";
import { ToastProvider } from "@/components/ui/Toast";
import type { StudySetup } from "@/lib/api/study";
import { setToken } from "@/lib/auth/token";
import { GLOSSARY } from "@/lib/learn/glossary";
import { signInAs } from "../setup/accountServer";
import { FULL, HOSTED, MODEL_NOT_IN_USE, NOT_DOWNLOADED, NOT_IN_OLLAMA, NO_CHAT_MODEL, NO_DISK, NO_OCR, NO_OLLAMA, NO_RERANKER, OFF } from "../setup/serverSetup";
import { json, standInForFetch, type Sent } from "../unit/studyServer";
import { expectAccessible } from "../setup/accessible";
import { noteWhatTheServerSays } from "@/lib/serverSays";

/** A file of the server's own code. */
const serverFile = (file: string) => readFileSync(path.resolve(__dirname, "../../../src", file), "utf8");
/** The part of it from one text to the next. */
const serverCode = (file: string, from: string, to: string) => serverFile(file).split(from)[1].split(to)[0];
const fieldsIn = (code: string) => [...code.matchAll(/^ {4}(\w+): /gm)].map(([, name]) => name);
/** The names the server takes in a change of its live settings. It refuses any other. */
const LIVE_NAMES = fieldsIn(serverCode("runtime_config.py", "class LiveQuerySettings:", "def to_dict"));

const auth = vi.hoisted(() => ({ is_admin: false }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "sam", email: "sam@example.com", is_admin: auth.is_admin } }) }));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

const PROVIDER = {
  name: "openai", label: "OpenAI", location: "online", key_configured: true, key_hint: "****abcd", notes: "", supports_chat: true,
};

let setup: StudySetup;
let live: Record<string, unknown>;
let unused: string | null;
let cache: string;
let down: string | null;
let sent: Sent[];

/** What each address answers. */
const ANSWERS: Record<string, (request: Sent) => object> = {
  "/api/v1/study/setup": () => setup,
  "/api/v1/config/runtime": () => ({ live, problem: unused }),
  "/api/v1/config/runtime/live": ({ body }) => {
    const unknown = Object.keys(body as object).find((name) => !LIVE_NAMES.includes(name));
    return unknown ? json({ code: "bad_request", message: `There is no setting called '${unknown}'.` }, 400) : { live: Object.assign(live, body) };
  },
  "/api/v1/models/providers": () => ({ providers: [PROVIDER] }),
  "/api/v1/models/active": () => ({ provider: "ollama", model: "none", location: "offline" }),
  "/api/v1/models/online/openai": () => ({ models: [{ id: "gpt-6.2-sol", kind: "chat" }] }),
  "/api/v1/models/select": () => ({ provider: "openai", model: "gpt-6.2-sol" }),
  "/api/v1/status": () => ({ app_name: "The RAG Observatory", app_version: "1.0", vector_store_backend: "database", embedder_model: "e5", uptime_s: 5 }),
  "/api/v1/cache/stats": () => ({ backend: cache, hits: 8, misses: 24, sets: 24, errors: 0, hit_ratio: 0.25 }),
};

beforeEach(() => {
  auth.is_admin = false;
  signInAs("sam");
  setup = HOSTED;
  // As src/runtime_config.py sends them.
  live = {
    chat: { provider: "ollama", model: "tinyllama", base_url: null, request_timeout_s: 120 },
    reranker_enabled: false, reranker: { model: "cross-encoder/ms-marco-MiniLM-L-6-v2", device: null },
    expansion_enabled: false, expansion_strategies: ["multi_query"], expansion_multi_query_count: 3, expansion_hyde_count: 1,
    retrieval_candidates_per_modality: 10, retrieval_rrf_k: 60,
  };
  unused = null;
  cache = "null";
  down = null;
  sent = standInForFetch((request) =>
    request.path === down ? json({ code: "service_unavailable", message: "The server is starting." }, 503) : ANSWERS[request.path](request));
});

afterEach(() => {
  act(() => setToken(null));
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

async function open(address = "/settings") {
  window.history.replaceState(null, "", address);
  await act(async () => { render(<ToastProvider><SettingsDashboard /></ToastProvider>); });
}

const asked = (path: string) => sent.filter((request) => request.path === path);
const tab = (name: string) => screen.getByRole("tab", { name });

/** The lines of a group: the plain name, the usual term beside it, what it is on this server, and what is said of that. */
function lines(group: string) {
  const text = (line: Element, what: string) => line.querySelector(what)?.textContent ?? null;
  return [...screen.getByRole("region", { name: group }).querySelectorAll("dl > div")].map((line) => {
    const term = text(line, "dt button");
    return [text(line, term ? "dt span span" : "dt"), term, text(line, "dd > span"), text(line, "dd > p")?.trim() ?? null];
  });
}

describe("a member", () => {
  it("is told where the settings that are theirs to change are, since none is on this page", async () => {
    await open();
    const note = screen.getByText("To try other settings on your own files").parentElement!;
    expect(within(note).getByRole("link", { name: "Files" })).toHaveAttribute("href", "/files");
    expect(within(note).queryByRole("link", { name: "Build" })).toBeNull(); // this server has no pipelines
    act(() => noteWhatTheServerSays({ pipelines: true }));
    expect(within(note).getByRole("link", { name: "Build" })).toHaveAttribute("href", "/build");
    act(() => noteWhatTheServerSays({}));
  });

  it("reads how a hosted server is set up, what it leaves out, and why", async () => {
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.getByText("You can read every setting here, but not change them, because they apply to everyone.")).toBeInTheDocument();
    const saidOf = (group: string) => screen.getByRole("region", { name: group }).querySelector("h2 + p")?.textContent;
    expect(["Adding a file", "Searching", "Answering", "Limits"].map(saidOf)).toEqual([
      "Set where the server is started.", "The admin can change these.", "The admin chooses the chat model.", "Set where the server is started.",
    ]);
    expect(screen.queryByText(/whoever runs/i)).toBeNull(); // one name for one person
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Adding a file", "Searching", "Answering", "Limits", "This server"]);
    expect(lines("Adding a file")).toEqual([
      ["Passage size", "chunk size", "500 characters", null],
      ["Overlap", "chunk overlap", "50 characters", null],
      ["The model that makes vectors", "embedding model", "all-MiniLM-L6-v2", null],
      ["Numbers per vector", "dimension", "384", null],
      ["Scaled to length 1", "normalized", "Yes", null],
      ["Text in pictures", "OCR", "Left out", NO_OCR],
    ]);
    expect(lines("Searching")).toEqual([
      ["Reword the question", "query expansion", "Off", "It would add other wordings."],
      ["Shortlist", "candidates", "10 from each search", "More if you ask for more."],
      ["Merging constant", "RRF k", "60", null],
      ["Second reading", "reranker", "Off", "It would use cross-encoder/ms-marco-MiniLM-L-6-v2."],
    ]);
    expect(lines("Answering")).toEqual([
      ["Chat model", "LLM", "None", NO_CHAT_MODEL],
      ["Restate a follow-up", "query rewriting", "Left out", "The chat model does this."],
      ["Keep the best few", "top k", "3 passages", "You can choose another number under the question box."],
    ]);
    expect(lines("Limits")).toEqual([
      ["Largest file", null, "32 MB", null],
      ["Passages for each person", null, "1,000", "The admin has no such limit."],
      ["Passages on the whole server", null, "3,000", null],
    ]);
    expect(screen.getByText("The hosted form of the RAG Observatory, which has no disk of its own. Set where the server is started.")).toBeInTheDocument();
    expect(lines("This server")).toEqual([
      ["Where the vectors are kept", "vector store", "In its database", null],
      ["The server’s own indexes", "vector index", "Left out", NO_DISK],
    ]);
  });

  it("reads of a full server that nothing is left out and nothing is limited", async () => {
    setup = FULL;
    await open();
    expect(lines("Adding a file").slice(-2)).toEqual([["Scaled to length 1", "normalized", "No", null], ["Text in pictures", "OCR", "On", null]]);
    expect(lines("Searching")[0]).toEqual(["Reword the question", "query expansion", "On", "It adds other wordings and imagined answers."]);
    expect(lines("Searching")[3]).toEqual(["Second reading", "reranker", "On", "It uses a-reranker."]);
    expect(lines("Answering").slice(0, 2)).toEqual([
      ["Chat model", "LLM", "tinyllama", "Through Ollama (local)."],
      ["Restate a follow-up", "query rewriting", "On", "The chat model does this."],
    ]);
    expect(lines("Limits")).toEqual([
      ["Largest file", null, "100 MB", null], ["Passages for each person", null, "No limit", null], ["Passages on the whole server", null, "No limit", null],
    ]);
    expect(screen.getByText("The full form of the RAG Observatory, which has a disk of its own. Set where the server is started.")).toBeInTheDocument();
    expect(lines("This server")).toEqual([
      ["Where the vectors are kept", "vector store", "On its own disk", null],
      ["The server’s own indexes", "vector index", "Yes", "Only the admin can build them."],
    ]);
    expect(screen.queryByText("Left out")).toBeNull();
  });

  it("reads that rewording is left out for want of a chat model, even where it is turned on", async () => {
    setup = {
      ...HOSTED, search: { ...HOSTED.search, question_rewriting: { on: true, methods: ["multi_query"], follow_ups: false } },
      left_out: [{ step: "question_rewriting", reason: "no_chat_model", why: NO_CHAT_MODEL }, { step: "answer", reason: "no_chat_model", why: NO_CHAT_MODEL }],
    };
    await open();
    expect(lines("Searching")[0].slice(2)).toEqual(["Left out", NO_CHAT_MODEL]);
  });

  it("reads of a way of rewording that is newer than this page, and not its name in the server's code", async () => {
    setup = { ...FULL, search: { ...FULL.search, question_rewriting: { on: true, methods: ["multi_query", "step_back"], follow_ups: true } } };
    await open();
    expect(lines("Searching")[0][3]).toBe("It adds other wordings and a way of rewording this page does not know yet.");
  });

  it("has the groups beside them as links, each to its own", async () => {
    await open();
    const links = within(screen.getByRole("navigation", { name: "Contents" })).getAllByRole("link");
    expect(links.map((link) => document.querySelector(link.getAttribute("href")!)?.querySelector("h2")?.textContent)).toEqual(links.map((link) => link.textContent));
    expect(links).toHaveLength(5);
  });

  it("reads which chat model is chosen, and why it cannot answer now", async () => {
    setup = { ...FULL, left_out: [{ step: "answer", reason: "not_running", why: NO_OLLAMA }] };
    await open();
    expect(lines("Answering")[0]).toEqual(["Chat model", "LLM", "tinyllama", `Through Ollama (local). ${NO_OLLAMA}`]);
  });

  it("does not read that no chat model is chosen when the chosen one cannot be used", async () => {
    setup = { ...HOSTED, left_out: [{ step: "answer", reason: "chat_model_not_in_use", why: MODEL_NOT_IN_USE }] };
    await open();
    expect(lines("Answering")[0]).toEqual(["Chat model", "LLM", "Not in use", MODEL_NOT_IN_USE]);
  });

  it("can press a usual term to read what it means, and go on to the longer version", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "RRF k: what it means" }));
    const panel = screen.getByRole("dialog", { name: "Merging constant (RRF k)" });
    expect(panel).toHaveTextContent(GLOSSARY["rrf-k"].definition.replaceAll("\u00a0", " ")); // as the matcher reads the page
    expect(within(panel).getByRole("link", { name: "Read more" })).toHaveAttribute("href", "/learn/glossary#rrf-k");
  });

  it("is offered nothing to change, whichever tab the address asks for, and nothing of the admin's is asked for", async () => {
    await open("/settings?tab=retrieval");
    expect(lines("Searching")).toHaveLength(4);
    for (const role of ["tab", "switch", "spinbutton", "combobox", "textbox"]) expect(screen.queryByRole(role)).toBeNull();
    expect(screen.getAllByRole("button").filter((button) => !button.closest("dt"))).toEqual([]);
    expect(sent.map((request) => request.path)).toEqual(["/api/v1/study/setup"]);
  });

  it("is told while it loads and when it fails, and can try again", async () => {
    down = "/api/v1/study/setup";
    render(<SettingsDashboard />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading how this server is set up");
    expect(await screen.findByRole("alert")).toHaveTextContent("The server is starting.");
    expect(screen.queryByRole("status")).toBeNull();
    down = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "Limits" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the admin", () => {
  beforeEach(() => {
    auth.is_admin = true;
  });

  it("has the settings in the same tabs as before, and last what everyone can read", async () => {
    await open();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Chat model", "Search", "Server", "How it is set up"]);
    expect(tab("Chat model")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("Provider")).toBeInTheDocument();

    fireEvent.click(tab("How it is set up"));
    expect(screen.getByText("Everyone who is signed in can read this.")).toBeInTheDocument();
    expect(lines("Limits")[0]).toEqual(["Largest file", null, "32 MB", null]);
    // What the admin can change has a button. What nobody can change on a page says so to the admin as well.
    expect(screen.getAllByText(/Set where the server is started\.$/)).toHaveLength(3);
    expect(screen.queryByText(/The admin can change|The admin chooses/)).toBeNull();
  });

  it("moves between the tabs with the arrow keys, Home and End", async () => {
    await open("/settings?tab=status");
    tab("Server").focus();
    for (const [key, name] of [["ArrowDown", "How it is set up"], ["ArrowDown", "Chat model"], ["ArrowUp", "How it is set up"], ["Home", "Chat model"], ["End", "How it is set up"]]) {
      await act(async () => { fireEvent.keyDown(document.activeElement!, { key }); });
      expect(tab(name)).toHaveFocus();
      expect(screen.getByRole("tabpanel", { name })).toBeInTheDocument();
    }
  });

  it.each([
    ["/settings?tab=retrieval", "Search"],
    ["/settings?tab=status", "Server"],
    ["/settings?tab=setup", "How it is set up"],
    ["/settings?tab=nonsense", "Chat model"],
  ])("opens %s on %s", async (address, name) => {
    await open(address);
    expect(screen.getByRole("tabpanel", { name })).toBeInTheDocument();
    // A tab that is not open asks for nothing.
    expect(asked("/api/v1/models/providers")).toHaveLength(name === "Chat model" ? 1 : 0);
  });

  it("gets the tab that a link asked for, though the address changes only as the page appears", async () => {
    function FromALink() {
      React.useInsertionEffect(() => window.history.pushState(null, "", "/settings?tab=status"), []); // as Next.js does
      return <SettingsDashboard />;
    }
    window.history.replaceState(null, "", "/ask");
    await act(async () => { render(<ToastProvider><FromALink /></ToastProvider>); });
    expect(screen.getByRole("tabpanel", { name: "Server" })).toBeInTheDocument();
    expect(asked("/api/v1/models/providers")).toHaveLength(0);
  });

  it("finds the tab open again on the way back from another page", async () => {
    await open();
    fireEvent.click(tab("How it is set up"));
    cleanup(); // a term's "Read more", say
    await open(`/settings${window.location.search}`);
    expect(screen.getByRole("tabpanel", { name: "How it is set up" })).toBeInTheDocument();
  });

  it.each([
    ["Change the search", "Search"],
    ["Choose a chat model", "Chat model"],
  ])("goes from what is set up to where it is changed: %s", async (button, name) => {
    await open("/settings?tab=setup");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: button })); });
    expect(screen.getByRole("tabpanel", { name })).toBeInTheDocument();
    expect(tab(name)).toHaveFocus();
  });

  it("finds a changed setting in what everyone reads", async () => {
    await open("/settings?tab=retrieval");
    setup = FULL;
    await act(async () => { fireEvent.click(screen.getByRole("switch", { name: "Second reading" })); });
    expect(asked("/api/v1/config/runtime/live").map((request) => request.body)).toEqual([{ reranker_enabled: true }]);
    fireEvent.click(tab("How it is set up"));
    await waitFor(() => expect(lines("Searching")[3].slice(0, 3)).toEqual(["Second reading", "reranker", "On"]));
  });

  it("finds a chosen chat model in what everyone reads", async () => {
    await open();
    setup = { ...HOSTED, chat_model: { provider: "openai", provider_label: "OpenAI", model: "gpt-6.2-sol" }, left_out: HOSTED.left_out.filter(({ step }) => step !== "answer") };
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Use this model" })); });
    // The server refuses a choice that says anything else than its own names.
    const taken = fieldsIn(serverCode("api/schemas.py", "class SelectModelRequest(BaseModel):", "\nclass "));
    expect(asked("/api/v1/models/select").flatMap(({ body }) => Object.keys(body as object)).filter((name) => !taken.includes(name))).toEqual([]);
    fireEvent.click(tab("How it is set up"));
    await waitFor(() => expect(lines("Answering")[0]).toEqual(["Chat model", "LLM", "gpt-6.2-sol", "Through OpenAI."]));
    expect(screen.getByRole("button", { name: "Change the chat model" })).toBeInTheDocument();
  });

  it("is offered no way to change a chat model that is set in the server's environment", async () => {
    setup = { ...FULL, chat_model: { ...FULL.chat_model!, fixed: true } };
    await open("/settings?tab=setup");
    const answering = within(document.getElementById("answering")!);
    expect(answering.getByText("The chat model is set where the server is started.")).toBeInTheDocument();
    expect(answering.queryByRole("button", { name: /chat model/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Change the search" })).toBeInTheDocument();
  });

  it("is not told that there is no chat model when that could not be found out", async () => {
    down = "/api/v1/models/providers";
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("The server is starting.");
    expect(screen.queryByText("No chat model yet")).toBeNull();
    down = null;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(screen.getByText("No chat model yet")).toBeInTheDocument();
  });
});

describe("how the chat model stands, in one line at the top", () => {
  const CHOSEN = { ...HOSTED, chat_model: FULL.chat_model };
  const line = (name: string) => screen.getAllByText(name)[0].parentElement;

  it.each([
    ["one answers", FULL, "tinyllama", "tinyllamawrites every answer, through Ollama (local)."],
    ["none is chosen", HOSTED, "No chat model yet", "No chat model yetUntil there is one, a question only brings up passages."],
    ["the chosen one cannot answer", { ...CHOSEN, left_out: [{ step: "answer", reason: "not_running", why: NO_OLLAMA }] }, "tinyllama", "tinyllamacannot answer now, so a question only brings up passages."],
    ["the chosen one cannot be used", { ...HOSTED, left_out: [{ step: "answer", reason: "chat_model_not_in_use", why: MODEL_NOT_IN_USE }] }, "The chosen model is not in use", "The chosen model is not in useUntil that is put right, a question only brings up passages."],
    ["the chosen one has no key or was refused", { ...CHOSEN, left_out: [{ step: "answer", reason: "chat_model_not_in_use", why: MODEL_NOT_IN_USE }] }, "tinyllama", "tinyllamacannot answer now, so a question only brings up passages. The admin can see why and put it right."],
    ["the one set in the server's environment was refused", { ...CHOSEN, chat_model: { ...FULL.chat_model!, fixed: true }, left_out: [{ step: "answer", reason: "chat_model_not_in_use", why: MODEL_NOT_IN_USE }] }, "tinyllama", "tinyllamacannot answer now, so a question only brings up passages. The admin can see why."],
  ] as [string, StudySetup, string, string][])("tells a member when %s", async (_, server, name, said) => {
    setup = server;
    await open();
    expect(line(name)).toHaveTextContent(said);
  });

  it.each(["retrieval", "status", "setup"])("tells the admin above the tab “%s” too", async (id) => {
    auth.is_admin = true;
    await open(`/settings?tab=${id}`);
    expect(line("No chat model yet")).toHaveTextContent("Until there is one, a question only brings up passages.");
  });

  it("leads the admin to the reason, which is told where the models are", async () => {
    auth.is_admin = true;
    setup = { ...CHOSEN, left_out: [{ step: "answer", reason: "chat_model_not_in_use", why: MODEL_NOT_IN_USE }] };
    await open("/settings?tab=retrieval");
    expect(line("tinyllama")).toHaveTextContent("tinyllamacannot answer now, so a question only brings up passages. The reason is under Chat model.");
  });

  it("is told once where the models are, by what the models themselves say", async () => {
    auth.is_admin = true;
    await open();
    expect(screen.getByText("No chat model yet").parentElement).toHaveTextContent("Answers need one. Choose a provider, add its key, then pick a model.");
  });
});

describe("the settings of a search", () => {
  beforeEach(() => {
    auth.is_admin = true;
  });

  const SWITCHES = ["Second reading", "Reword the question", "Other wordings", "Imagined answer"];
  const NUMBERS = ["How many other wordings", "How many imagined answers", "Shortlist", "Merging constant"];
  const changes = () => asked("/api/v1/config/runtime/live").map((request) => request.body);
  const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("switch", { name })); });
  const typeIn = (name: string, value: string) => act(async () => {
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
    fireEvent.blur(screen.getByLabelText(name));
  });

  it("are those that change what the server does, and no others", async () => {
    live.expansion_enabled = true;
    await open("/settings?tab=retrieval");
    const names = (role: string) => screen.getAllByRole(role).map((control) => control.getAttribute("aria-label") ?? document.querySelector(`label[for="${control.id}"]`)?.textContent);
    expect(names("switch")).toEqual(SWITCHES);
    expect(names("spinbutton")).toEqual(NUMBERS);
    expect(screen.queryByText(/Remember recent searches|Passages returned/)).toBeNull();
  });

  it("leave out how a question is reworded while it is not", async () => {
    await open("/settings?tab=retrieval");
    expect(screen.getAllByRole("switch").map((control) => control.getAttribute("aria-label"))).toEqual(SWITCHES.slice(0, 2));
    await press("Reword the question");
    expect(screen.getAllByRole("switch")).toHaveLength(SWITCHES.length);
  });

  it("say so when it could not be found out what the server leaves out, and ask again", async () => {
    down = "/api/v1/study/setup";
    await open("/settings?tab=retrieval");
    expect(screen.getByRole("alert")).toHaveTextContent("What this server leaves out could not be loaded, so it may refuse a switch here.");
    down = null;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByRole("switch")).toHaveLength(2);
  });

  it("go by the names that everyone reads, with the usual terms beside them", async () => {
    live.expansion_enabled = true;
    await open("/settings?tab=retrieval");
    for (const [name, term] of [
      ["Second reading", "reranker"], ["Reword the question", "query expansion"], ["Other wordings", "multi-query"], ["Imagined answer", "HyDE"],
      ["Shortlist", "candidates"], ["Merging constant", "RRF k"],
    ]) {
      expect(screen.getByText(name)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: `${term}: what it means` })).toBeInTheDocument();
    }
  });

  it("are all sent by names the server takes, with values it takes", async () => {
    expect(Object.keys(live).sort()).toEqual([...LIVE_NAMES].sort());
    Object.assign(live, { expansion_enabled: true, expansion_strategies: ["multi_query", "hyde"] });
    await open("/settings?tab=retrieval");
    for (const name of ["Second reading", "Other wordings", "Imagined answer", "Reword the question"]) await press(name); // the last takes two of them away
    Object.assign(live, { expansion_enabled: true, expansion_strategies: ["multi_query", "hyde"] });
    cleanup();
    await open("/settings?tab=retrieval");
    for (const name of NUMBERS) await typeIn(name, "2");
    expect(screen.queryByRole("alert")).toBeNull();
    const sentNames = changes().flatMap((body) => Object.keys(body as object));
    expect(new Set(sentNames)).toEqual(new Set(LIVE_NAMES.filter((name) => name !== "chat" && name !== "reranker"))); // the model has a tab of its own
    // The most that the server takes, where it says so: "expansion_hyde_count": 5, or _number_up_to(5).
    const settings = serverFile("runtime_config.py");
    const most = (name: string) => settings.match(new RegExp(`"${name}": (?:_number_up_to\\()?(\\d+)`))?.[1];
    const limits = ["expansion_multi_query_count", "expansion_hyde_count", "retrieval_candidates_per_modality", "retrieval_rrf_k"].map(most);
    expect(limits.slice(0, 2)).toEqual(["10", "5"]);
    expect(NUMBERS.filter((name, i) => limits[i] && screen.getByLabelText(name).getAttribute("max") !== limits[i])).toEqual([]);
  });

  it("choose how a question is reworded, and never leave rewording with nothing to do", async () => {
    live.expansion_enabled = true;
    await open("/settings?tab=retrieval");
    expect(screen.getByRole("switch", { name: "Other wordings" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "Other wordings" }).parentElement).toHaveClass("[&>button]:!opacity-100"); // locked, and as much on as any other
    expect(screen.getByText("It stays on while the other one is off.")).toBeInTheDocument();
    expect(screen.getByLabelText("How many imagined answers")).toBeDisabled();
    await press("Imagined answer");
    expect(screen.queryByText("It stays on while the other one is off.")).toBeNull();
    expect(screen.getByLabelText("How many imagined answers")).toBeEnabled();
    await press("Other wordings");
    expect(screen.getByRole("switch", { name: "Imagined answer" })).toBeDisabled();
    expect(changes()).toEqual([{ expansion_strategies: ["multi_query", "hyde"] }, { expansion_strategies: ["hyde"] }]);
    expect(serverFile("runtime_config.py")).toContain('"multi_query", "hyde"'); // the two it knows
  });

  it("tell the server's reasons apart by its codes, however it words them", async () => {
    const codes = Array.from(serverCode("api/routes/study.py", "\nReason = Literal[", "]").matchAll(/"(\w+)"/g), ([, code]) => code);
    expect(codes).toEqual(expect.arrayContaining(["switched_off", "not_installed"]));
    setup = { ...HOSTED, left_out: [{ step: "question_rewriting", reason: "switched_off", why: "Off." }, { step: "second_reading", reason: "not_installed", why: "There is no model for it." }] };
    await open("/settings?tab=retrieval");
    expect(screen.queryByText("Off.")).toBeNull(); // the switch says so
    expect(screen.queryByRole("switch", { name: "Second reading" })).toBeNull();
    expect(screen.getByText("Left out").parentElement).toHaveTextContent("There is no model for it.");
  });

  it("say that the second reading's model is missing, where a switch would be refused", async () => {
    setup = { ...HOSTED, left_out: [{ step: "second_reading", reason: "not_installed", why: NO_RERANKER }] };
    await open("/settings?tab=retrieval");
    expect(screen.queryByRole("switch", { name: "Second reading" })).toBeNull();
    expect(screen.getByText("Left out").parentElement).toHaveTextContent(NO_RERANKER);
    expect(screen.getByRole("switch", { name: "Reword the question" })).toBeInTheDocument();
  });

  it("say beside the switch that the second reading's model would be downloaded first, until it is switched on", async () => {
    setup = { ...HOSTED, left_out: [{ step: "second_reading", reason: "not_downloaded", why: NOT_DOWNLOADED }] };
    await open("/settings?tab=retrieval");
    expect(screen.getByText("Left out").parentElement).toHaveTextContent(NOT_DOWNLOADED);
    setup = FULL;
    await press("Second reading");
    expect(screen.queryByText("Left out")).toBeNull();
  });

  it("say why rewording does not happen although it is on, and nothing of it while it is off", async () => {
    setup = { ...HOSTED, left_out: [{ step: "question_rewriting", reason: "switched_off", why: OFF }] };
    await open("/settings?tab=retrieval");
    expect(screen.queryByText("Left out")).toBeNull();
    setup = { ...HOSTED, left_out: [{ step: "question_rewriting", reason: "no_chat_model", why: NO_CHAT_MODEL }] };
    await press("Reword the question");
    expect((await screen.findByText("Left out")).parentElement).toHaveTextContent(NO_CHAT_MODEL);
    expect(screen.queryByText(OFF)).toBeNull();
  });

  it("let rewording be turned off again where its chat model is not installed", async () => {
    live.expansion_enabled = true;
    setup = { ...HOSTED, left_out: [{ step: "question_rewriting", reason: "not_installed", why: NOT_IN_OLLAMA }] };
    await open("/settings?tab=retrieval");
    expect(screen.getByText("Left out").parentElement).toHaveTextContent(NOT_IN_OLLAMA);
    await press("Reword the question");
    expect(changes()).toEqual([{ expansion_enabled: false }]);
  });

  it("say what is wrong with a number that does not fit, and send only one that does", async () => {
    await open("/settings?tab=retrieval");
    expect(screen.getByLabelText("Merging constant")).toHaveAccessibleDescription("1\u00a0to\u00a01,000");
    const field = screen.getByLabelText("Shortlist");
    const type = (value: string) => act(async () => { fireEvent.change(field, { target: { value } }); fireEvent.blur(field); });
    for (const wrong of ["500", "0", "2.5", ""]) {
      await type(wrong);
      expect(screen.getByRole("alert")).toHaveTextContent("Not saved. Type a whole number from 1 to 200.");
      expect(field).toHaveAttribute("aria-invalid", "true");
    }
    expect(asked("/api/v1/config/runtime/live")).toHaveLength(0);
    await type("20");
    expect(asked("/api/v1/config/runtime/live").map((request) => request.body)).toEqual([{ retrieval_candidates_per_modality: 20 }]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("say what each of them trades when its usual term is pressed, before what the word means", async () => {
    live.expansion_enabled = true;
    await open("/settings?tab=retrieval");
    for (const [name, term, trade] of [
      ["Second reading", "reranker", "A second model reads the best passages again and puts them in a better order, which takes a little longer."],
      ["Reword the question", "query expansion", "The chat model puts the question in other ways, which finds more but makes every search wait for it."],
      ["Other wordings", "multi-query", "Finds passages that put things in other words than the question, but a wording can stray from what was meant."],
      ["Imagined answer", "HyDE", "Finds passages that are like an answer the chat model makes up, but a wrong guess leads astray."],
      ["Shortlist", "candidates", "How deep the word and meaning searches look."],
      ["Merging constant", "RRF k", "Higher makes first place count for less."],
    ]) {
      expect(screen.queryByText(trade)).toBeNull();
      const button = screen.getByRole("button", { name: `${term}: what it means` });
      fireEvent.click(button);
      const panel = screen.getByRole("dialog", { name: `${name} (${term})` });
      expect(within(panel).getByText(trade).nextSibling!.textContent).not.toBe("");
      expect(within(panel).getByRole("link", { name: "Read more" })).toBeInTheDocument();
      fireEvent.click(button);
    }
  });

  it("say on their own line that a change is on its way and that it is saved, and only there", async () => {
    await open("/settings?tab=retrieval");
    const line = (name: string) => screen.getByRole("switch", { name }).closest("li")!;
    await press("Second reading");
    expect(within(line("Second reading")).getByText("Saved")).toBeInTheDocument();
    expect(within(line("Reword the question")).queryByText("Saved")).toBeNull();
    expect(screen.getAllByRole("status").map((region) => region.textContent)).toContain("Saved"); // as it is read out
    down = "/api/v1/config/runtime/live";
    await press("Reword the question");
    expect(within(line("Reword the question")).getByRole("alert")).toHaveTextContent("The server is starting.");
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it("are not shown as off when they could not be read", async () => {
    down = "/api/v1/config/runtime";
    await open("/settings?tab=retrieval");
    expect(screen.getByRole("alert")).toHaveTextContent("The server is starting.");
    expect(screen.queryByRole("switch")).toBeNull();
    down = null;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(screen.getAllByRole("switch")).toHaveLength(2);
  });

  it("say so when what was saved is not in use, until a change writes over it", async () => {
    unused = "The saved settings could not be read, so the server's own are used. Saving any setting replaces them.";
    await open("/settings?tab=retrieval");
    expect(screen.getByText(unused)).toBeInTheDocument();
    await typeIn("Shortlist", "20");
    expect(screen.queryByText(unused)).toBeNull();
  });

  it("save the same change again when it could not be saved, so that the field shows what is saved", async () => {
    await open("/settings?tab=retrieval");
    down = "/api/v1/config/runtime/live";
    await typeIn("Shortlist", "20");
    expect(screen.getByRole("alert")).toHaveTextContent("The server is starting.");
    expect(live.retrieval_candidates_per_modality).toBe(10);
    down = null;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Shortlist")).toHaveValue(20);
    expect(live.retrieval_candidates_per_modality).toBe(20);
  });
});

it("opens the Server tab on how it is doing, and keeps what is for developers closed", async () => {
  auth.is_admin = true;
  await open("/settings?tab=status");
  expect(screen.getByText(/^Running for 5s, with /)).toBeInTheDocument();
  expect(screen.getByText("Version").nextSibling).toHaveTextContent(/^1\.0$/);
  const developers = screen.getByText("For developers").closest("details")!;
  expect(developers.open).toBe(false);
  expect(developers).toContainElement(screen.getByLabelText("Backend address"));
  expect(developers).toContainElement(screen.getByText("Library fingerprint"));
});

it("calls things on the Server tab by the names that everyone reads", async () => {
  auth.is_admin = true;
  await open("/settings?tab=status");
  for (const [name, value] of [["The model that makes vectors", "e5"], ["Second reading", "Off"], ["Reword the question", "Off"]]) {
    expect(screen.getByText(name).nextSibling).toHaveTextContent(value);
  }
});

const keptIn = (place: string) => `Kept in ${place} for a while: the numbers made from texts, other wordings of questions, and search results. The app uses the first two again. Its searches still run in full, because it shows every step of them, so only other programs get a kept result.`;

it.each([
  ["null", "Off. Every search runs in full.", 0],
  ["memory", keptIn("memory"), 1],
  ["redis", keptIn("Redis"), 1],
])("says what the cache is good for, and offers to clear it only where there is one (%s)", async (backend, sentence, buttons) => {
  auth.is_admin = true;
  cache = backend;
  await open("/settings?tab=status");
  const help = screen.queryByRole("button", { name: "Cache: what it means" });
  if (buttons) fireEvent.click(help!);
  else expect(help).toBeNull(); // the page itself says all there is to say
  expect(screen.getByText(sentence)).toBeInTheDocument();
  expect(screen.queryAllByRole("button", { name: "Clear cache" })).toHaveLength(buttons);
  // The server counts every look-up, of a text's numbers as of a search: this is no share of the searches.
  const found = screen.queryByText("Found there");
  if (buttons) expect(found!.parentElement).toHaveTextContent(/^Found there25%8 of 32 look-ups$/);
  else expect(found).toBeNull();
});

it.each(["/settings", "/settings?tab=setup"])("%s breaks none of the rules of accessibility that a program can tell", async (address) => {
  await open(address);
  await expectAccessible();
});
