import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExportButtons, type Exported } from "@/components/pipelines/Export";
import { ExportRun } from "@/components/pipelines/ExportRun";
import { OpenPipelineFile } from "@/components/pipelines/OpenPipelineFile";
import { DEFAULTS } from "@/content/pipelines";
import type { Pipeline } from "@/lib/api/pipelines";
import { pipelineIn } from "@/lib/pipelines/link";
import { withValue } from "@/lib/pipelines/pipeline";
import * as usage from "@/lib/usage";
import { json, standInForFetch, type Sent } from "../../unit/studyServer";

const TYPED: Array<[string, unknown]> = [
  ["answer.add", "Answer in German."], ["question.abbreviations", { PTO: "paid time off" }], ["searching.only.documents", ["doc_1", "doc_2"]],
  ["searching.only.labels", ["contract"]], ["searching.only.added_after", 1_700_000_000],
];
const typed = TYPED.reduce<Pipeline>((p, [id, value]) => withValue(p, id, value), withValue(DEFAULTS, "cutting.size", 800));

let sent: Sent[];
let answer: (request: Sent) => Response | object;
let kept: Array<{ name: string; text: string; type: string }>;
let copied: string[];
const counted = vi.spyOn(usage, "count");

beforeEach(() => {
  kept = [];
  copied = [];
  counted.mockReset();
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  answer = ({ query }) => ({ file_name: `mine.${query.get("as")}`, text: `# ${query.get("as")} ${query.get("typed")}\n`, typed: [], request_id: "r" });
  sent = standInForFetch((request) => answer(request));
  const blobs = new Map<string, Blob>();
  vi.stubGlobal("URL", Object.assign(URL, {
    createObjectURL: (blob: Blob) => { const address = `blob:${blobs.size}`; blobs.set(address, blob); return address; }, revokeObjectURL: () => {},
  }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    const blob = blobs.get(this.getAttribute("href")!)!;
    void blob.text().then((text) => kept.push({ name: this.download, text, type: blob.type }));
  });
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => { copied.push(text); });
});
afterEach(() => { vi.unstubAllGlobals(); });

const show = (more: Partial<Exported> = {}) => render(<ExportButtons id="p1" pipeline={DEFAULTS} saved names={{ doc_1: "lease.pdf" }} {...more} />);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const link = () => screen.getByLabelText<HTMLInputElement>("The link").value;
const inTheLink = () => pipelineIn(new URL(link()).hash)!;

describe("a link", () => {
  it("is made here, holds the pipeline, and is told to nobody", () => {
    show({ pipeline: withValue(DEFAULTS, "sent.count", 7) });
    press("Share a link");
    expect(inTheLink().sent.count).toBe(7);
    expect(screen.getByText(/cannot be taken back/)).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("lists what was typed and leaves it out until that is ticked", () => {
    show({ pipeline: typed });
    press("Share a link");
    const list = screen.getByRole("region", { name: "What you typed" });
    for (const words of ["Answer in German.", "PTO", "paid time off", "contract"]) expect(within(list).getByText(words)).toBeInTheDocument();
    const tick = screen.getByRole("checkbox", { name: "Put these words into the link" });
    expect(tick).not.toBeChecked();
    expect(inTheLink()).toEqual(withValue(DEFAULTS, "cutting.size", 800));
    fireEvent.click(tick);
    expect(inTheLink().answer.add).toBe("Answer in German.");
    expect(inTheLink().searching.only.labels).toEqual(["contract"]);
  });

  it("never holds a file or a day, ticked or not, and says so", () => {
    show({ pipeline: typed });
    press("Share a link");
    fireEvent.click(screen.getByRole("checkbox"));
    expect(inTheLink().searching.only).toEqual({ ...DEFAULTS.searching.only, labels: ["contract"] });
    const stays = screen.getByRole("region", { name: "What stays here" });
    expect(within(stays).getByText("lease.pdf")).toBeInTheDocument();
    expect(within(stays).getByText("A file that is not here any more")).toBeInTheDocument();
    expect(atob(new URL(link()).hash.slice(3).replaceAll("-", "+").replaceAll("_", "/"))).not.toMatch(/doc_1|lease|1700000000/);
  });

  it("is not there to be copied by mistake with what was ticked for another", () => {
    const { rerender } = show({ pipeline: typed });
    press("Share a link");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    rerender(<ExportButtons id="p2" pipeline={typed} saved names={{}} />);
    press("Share a link");
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  it("is copied, and counted as a link and nothing more", async () => {
    show();
    press("Share a link");
    press("Copy the link");
    expect(await screen.findByText("The link is copied.")).toBeInTheDocument();
    expect(copied).toEqual([link()]);
    expect(counted.mock.calls).toEqual([["pipeline_exported", { kind: "link" }]]);
  });

  it("is all marked once a press on it is over, when Safari has emptied what focus marked", async () => {
    show();
    press("Share a link");
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "The link" });
    fireEvent.focus(field);
    fireEvent.click(field);
    field.setSelectionRange(0, 0); // what Safari does as the press ends
    await waitFor(() => expect([field.selectionStart, field.selectionEnd]).toEqual([0, link().length]));
  });

  it("can be made of what is not saved, which goes nowhere by it", () => {
    show({ saved: false, id: null, pipeline: withValue(DEFAULTS, "sent.count", 9) });
    press("Share a link");
    expect(inTheLink().sent.count).toBe(9);
    expect(sent).toEqual([]);
  });
});

describe("a file, or code", () => {
  it.each([
    ["A file", "file", "application/json"], ["LangChain", "langchain", "text/x-python"], ["LlamaIndex", "llamaindex", "text/x-python"],
  ])("%s", async (name, as, type) => {
    show();
    press("Take it elsewhere");
    fireEvent.click(screen.getByRole("radio", { name: new RegExp(`^${name}`) }));
    expect(sent).toEqual([]);
    press("Make it");
    const button = screen.getByRole("button", { name: "Make it" });
    button.focus();
    expect(await screen.findByText(`mine.${as} is ready.`)).toBeInTheDocument();
    expect(button).toHaveFocus(); // the same button is now the one that downloads
    expect(sent.map(({ method, path, query }) => `${method} ${path}?${query}`)).toEqual([`GET /api/v1/pipelines/p1/export?as=${as}&typed=without`]);
    press("Download");
    await waitFor(() => expect(kept).toEqual([{ name: `mine.${as}`, text: `# ${as} without\n`, type: `${type};charset=utf-8` }]));
    expect(counted.mock.calls).toEqual([["pipeline_exported", { kind: as }]]);
  });

  const HEAD = [
    "# Mine: answers questions from your own files, with LangChain.", "#", "# What each choice of the pipeline is here. near: it comes close, and what differs is said below it.", "#",
    "#   own   Whole sentences (cutting.sentences)", "#           cutting.size = 500, cutting.overlap = 50",
    "#   near  Other wordings (question.wordings)", "#           question.wordings = 3",
    "#         The request to the chat model is the site's own. A reply in another form is", "#         dropped, on both sides.",
    "#   same  Merge by place (searching.by_place): EnsembleRetriever", "", "SIZE = 500", "#   near  Not at the top (a.b)",
  ].join("\n");

  it("says before the download what only comes close there, in the sentence of the file", async () => {
    answer = ({ query }) => ({ file_name: "mine.py", text: query.get("as") === "file" ? "{}" : HEAD, typed: [], request_id: "r" });
    show();
    press("Take it elsewhere");
    fireEvent.click(screen.getByRole("radio", { name: /^LangChain/ }));
    expect(screen.getByText(/stay under its license/)).toBeInTheDocument();
    press("Make it");
    const note = (await screen.findByText("One choice only comes close there")).parentElement!;
    expect(within(note).getByText("Other wordings").nextElementSibling).toHaveTextContent(/^The request to the chat model is the site's own\. A reply in another form is dropped, on both sides\.$/);
    expect(screen.getByText("mine.py is ready. What only comes close there is said above.")).toBeInTheDocument();
    expect(kept).toEqual([]);
    fireEvent.click(screen.getByRole("radio", { name: /^A file/ }));
    expect(screen.queryByText(/only comes close/)).toBeNull();
    expect(screen.queryByText(/stay under its license/)).toBeNull();
  });

  // The export's own server files come with the server join.
  const HEADER = resolve(__dirname, "../../../../src/pipelines/export/code.py");
  it.runIf(existsSync(HEADER))("reads the rows as the server writes them", () => {
    const code = readFileSync(HEADER, "utf8");
    expect(code).toContain('f"  {how.status:<5} {row.name} ({option_id})"');
    expect(code).toContain('f"          {');
    expect(code).toContain('f"        {line}" for line in _folded(how.says, 110)');
    expect(code).toContain('f"# {line}".rstrip()');
  });

  it("asks for what was typed only when that is ticked", async () => {
    show({ pipeline: typed });
    press("Take it elsewhere");
    expect(screen.getByRole("region", { name: "What you typed" })).toHaveTextContent("lease.pdf");
    press("Make it");
    await screen.findByText("mine.file is ready.");
    fireEvent.click(screen.getByRole("checkbox", { name: "Put these into it" }));
    expect(screen.queryByText(/mine\.file/)).toBeNull(); // what is there is no longer what was asked for
    press("Make it");
    await screen.findByText("mine.file is ready.");
    expect(sent.map(({ query }) => query.get("typed"))).toEqual(["without", "with"]);
  });

  it("asks for it to be saved first, since the server only knows what is", () => {
    show({ saved: false });
    press("Take it elsewhere");
    expect(screen.getByText("Save your changes first")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Make it" })).toBeDisabled();
  });

  it("hands nothing out where the server lists words that the page does not know of", async () => {
    answer = () => ({ file_name: null, text: null, typed: [{ setting: "answer.add", value: "Something newer." }], request_id: "r" });
    show();
    press("Take it elsewhere");
    press("Make it");
    expect(await screen.findByRole("alert")).toHaveTextContent("Load it again");
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  });

  it("says what went wrong", async () => {
    answer = () => json({ code: "not_found", message: "There is no such pipeline." }, 404);
    show();
    press("Take it elsewhere");
    press("Make it");
    expect(await screen.findByRole("alert")).toHaveTextContent("There is no such pipeline.");
    expect(counted).not.toHaveBeenCalled();
  });
});

describe("opening a file", () => {
  const choose = (file: File) => fireEvent.change(screen.getByLabelText("Open a file"), { target: { files: [file] } });
  const held = { name: "Mine", pipeline: { cutting: { size: 800 } }, format: "rag-observatory/pipeline", version: 1 };

  it("has the server read it, saves what it holds, and hands it on", async () => {
    answer = ({ path }) => (path.endsWith("/read") ? { pipeline: held } : json({ entry: { id: "new_1", ...held } }, 201));
    const opened = vi.fn();
    render(<OpenPipelineFile onOpened={opened} />);
    choose(new File(["{}"], "mine.pipeline.json"));
    await waitFor(() => expect(opened).toHaveBeenCalledWith(expect.objectContaining({ id: "new_1" })));
    expect(sent.map(({ method, path, body }) => [`${method} ${path}`, body])).toEqual([["POST /api/v1/pipelines/read", { text: "{}" }], ["POST /api/v1/pipelines", held]]);
  });

  it("says why it cannot, and sends no file that is too large to be one", async () => {
    answer = () => json({ code: "not_json", message: "This file is not a pipeline: it cannot be read as JSON." }, 422);
    render(<OpenPipelineFile onOpened={() => {}} />);
    choose(new File(["x"], "a.txt"));
    expect(await screen.findByRole("alert")).toHaveTextContent("cannot be read as JSON");
    choose(new File(["x".repeat(1_000_001)], "a.txt"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("too large to be a pipeline"));
    expect(sent).toHaveLength(1);
  });
});

describe("a measurement", () => {
  it.each([["For RAGAS", "ragas", "application/jsonl"], ["As a table", "csv", "text/csv"]])("%s", async (name, as, type) => {
    render(<ExportRun id="r1" />);
    press(new RegExp(name));
    await waitFor(() => expect(kept).toEqual([{ name: `mine.${as}`, text: `# ${as} null\n`, type: `${type};charset=utf-8` }]));
    expect(sent.map(({ path, query }) => `${path}?${query}`)).toEqual([`/api/v1/evaluate/runs/r1/export?as=${as}`]);
  });
});
