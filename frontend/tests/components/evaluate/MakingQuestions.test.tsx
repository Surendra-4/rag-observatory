import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ask, askedBefore, FILES, LEASE, openRoom, requests, serve, SLEEP } from "./open";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const press = async (name: string | RegExp, where: HTMLElement = document.body) => { await act(async () => { fireEvent.click(within(where).getByRole("button", { name })); }); };
/** The sheet that is open. */
const sheet = () => screen.getByRole("dialog");
const type = (field: string, value: string) => fireEvent.change(within(sheet()).getByLabelText(field), { target: { value } });
const saved = (server: ReturnType<typeof serve>) => server.sent.filter(({ method, path }) => (method === "POST" || method === "PUT") && /^\/evaluate\/test-sets/.test(path)).at(-1)?.body as { name: string; rev?: number; questions: Array<{ question: string; answer: string | null; not_in_files: boolean; marks: Array<{ doc_id: string; quote: string; degree: number; start?: number }> }> };

describe("a question of one's own", () => {
  it("is made by marking a sentence of a file, and is saved with the file and the words, never with a passage", async () => {
    const server = serve();
    await openRoom();
    await press("Write a test question");
    type("Question", "What keeps memories?");
    fireEvent.change(within(sheet()).getByLabelText("The words that answer it"), { target: { value: "doc-sleep" } });
    const sentence = await within(sheet()).findByRole("button", { name: "Sleep keeps memories." });
    expect(sentence).toHaveAttribute("aria-pressed", "false");
    await act(async () => { fireEvent.click(sentence); });
    expect(sentence).toHaveAttribute("aria-pressed", "true");
    type("Right answer", "Sleep");
    fireEvent.change(within(sheet()).getByLabelText("How much it helps"), { target: { value: "2" } });
    expect(requests(server).filter((one) => one.includes("test-sets") && !one.startsWith("GET"))).toEqual([]); // nothing is kept before it is asked for
    await press("Save question", sheet());
    await waitFor(() => expect(saved(server)).toMatchObject({ name: "My test questions", questions: [{ question: "What keeps memories?", answer: "Sleep", not_in_files: false, marks: [{ doc_id: "doc-sleep", quote: "Sleep keeps memories.", degree: 2, start: 0 }] }] }));
    expect(await screen.findByRole("list", { name: "Your test questions" })).toHaveTextContent("What keeps memories?");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByRole("status").some((one) => one.textContent!.startsWith("Question saved"))).toBe(true);
  });

  it("without its question is not saved, and the field says so to a screen reader", async () => {
    serve();
    await openRoom();
    await press("Write a test question");
    await press("Save question", sheet());
    const field = within(sheet()).getByLabelText("Question");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription("Write the question first.");
    type("Question", "What keeps memories?");
    expect(field).not.toHaveAttribute("aria-invalid");
  });

  it("goes from sentence to sentence with the arrow keys, and marks with Enter", async () => {
    serve();
    await openRoom();
    await press("Write a test question");
    const first = await within(sheet()).findByRole("button", { name: "Sleep keeps memories." });
    expect(first).toHaveAttribute("tabindex", "0");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    const second = within(sheet()).getByRole("button", { name: "A night without it costs a day of learning." });
    expect(second).toHaveFocus();
    expect(first).toHaveAttribute("tabindex", "-1");
    await act(async () => { fireEvent.keyDown(second, { key: "Enter" }); });
    expect(second).toHaveAttribute("aria-pressed", "true");
    expect(within(sheet()).getByRole("heading", { name: "1 quote" })).toBeInTheDocument();
    await act(async () => { fireEvent.keyDown(second, { key: "Enter" }); });
    expect(within(sheet()).getByRole("heading", { name: "No words marked yet" })).toBeInTheDocument();
  });

  it("shows a file as it reads, without what one passage repeats of the one before", async () => {
    serve();
    await openRoom();
    await press("Write a test question");
    await within(sheet()).findByRole("button", { name: "Naps help too." });
    expect(within(sheet()).getAllByRole("button", { name: /a day of learning\./ })).toHaveLength(1);
  });

  it("says so when typed words are not in the file, and asks which place is meant when they stand there twice", async () => {
    const server = serve();
    await openRoom();
    await press("Write a test question");
    fireEvent.change(within(sheet()).getByLabelText("The words that answer it"), { target: { value: "doc-lease" } });
    const typed = "Or type them, as they stand in the file";
    type(typed, "The rent is 9000 euros");
    // The Enter that chooses a word (pinyin, kana) marks nothing: Safari sends it as an ordinary key.
    fireEvent.keyDown(within(sheet()).getByLabelText(typed), { key: "Enter", keyCode: 229 });
    expect(within(sheet()).getByRole("heading", { name: "No words marked yet" })).toBeInTheDocument();
    await press("Mark", sheet());
    expect(await within(sheet()).findByText("These words are not in the file as they stand here.")).toBeInTheDocument();
    type("Question", "How much is it?");
    await press("Save question", sheet());
    expect(within(sheet()).getByText(/One of the quotes is not in its file/)).toBeInTheDocument();
    await press("Take away quote 1", sheet());
    type(typed, "The rent is 900 euros a month.");
    await press("Mark", sheet());
    fireEvent.change(await within(sheet()).findByLabelText("It stands there 2 times"), { target: { value: String(server.mark(LEASE, "Two months of notice are needed.").end) } });
    await press("Save question", sheet());
    await waitFor(() => expect(saved(server)?.questions[0].marks[0].start).toBe(server.mark(LEASE, "Two months of notice are needed.").end));
  });

  it("can say that the files do not answer it, and then has no marks", async () => {
    const server = serve();
    await openRoom();
    await press("Write a test question");
    type("Question", "Who won the race?");
    await press("Save question", sheet());
    expect(within(sheet()).getByText(/^Mark the words that answer it, write the right answer, or say/)).toBeInTheDocument();
    fireEvent.click(within(sheet()).getByRole("checkbox", { name: "My files do not answer this" }));
    expect(within(sheet()).queryByLabelText("The words that answer it")).toBeNull();
    await press("Save question", sheet());
    await waitFor(() => expect(saved(server)?.questions[0]).toMatchObject({ not_in_files: true, marks: [] }));
  });

  it("is still there when its sheet was closed before it was saved", async () => {
    serve();
    await openRoom();
    await press("Write a test question");
    type("Question", "Half of a question");
    await press("Close", sheet());
    await press("Write a test question");
    expect(within(sheet()).getByLabelText("Question")).toHaveValue("Half of a question");
  });

  it("changed in another tab meanwhile: says so, loses nothing, and saves it into the newer copy", async () => {
    const server = serve();
    const set = server.addSet("Mine", [{ question: "What helps?", quotes: [[SLEEP, "Naps help too."]] }]);
    await openRoom();
    await press("Change the question What helps?");
    type("Question", "What helps beside the night?");
    server.changeElsewhere(set, [{ id: "theirs", question: "From the other tab", not_in_files: true, marks: [] }]);
    await press("Save question", sheet());
    expect(await within(sheet()).findByText("This test set was changed somewhere else")).toBeInTheDocument();
    expect(within(sheet()).getByLabelText("Question")).toHaveValue("What helps beside the night?");
    await press("Save mine into the newer copy", sheet());
    await waitFor(() => expect(server.set(set)!.questions.map(({ question }) => question)).toEqual(["What helps beside the night?", "From the other tab"]));
  });

  it("is told of in the server's words when it is refused", async () => {
    const server = serve();
    server.instead.set("POST /evaluate/test-sets", [{ status: 409, body: { code: "too_many_test_sets", message: "You can have up to 10 test sets. Delete one first." } }]);
    await openRoom();
    await press("Write a test question");
    type("Question", "Why?");
    type("Right answer", "Because.");
    await press("Save question", sheet());
    expect(await within(sheet()).findByText("You can have up to 10 test sets. Delete one first.")).toBeInTheDocument();
  });

  it("whose quote is gone from its file is told of in the list", async () => {
    const server = serve();
    const set = server.addSet("Mine", [{ question: "What helps?", quotes: [[SLEEP, "Naps help too."]] }]);
    server.set(set)!.questions[0].marks[0].quote = "Words of an earlier version.";
    await openRoom();
    expect(await screen.findByText("Its quote is no longer in the file, and left out of every average.")).toBeInTheDocument();
  });

  it("is deleted with two presses, and the focus stays in the list", async () => {
    const server = serve();
    const set = server.addSet("Mine", [{ question: "One?", not_in_files: true }, { question: "Two?", not_in_files: true }]);
    await openRoom();
    await screen.findByText("One?");
    await press("Delete One?");
    expect(server.set(set)!.questions).toHaveLength(2);
    await press("Delete it One?");
    await waitFor(() => expect(screen.getByRole("list", { name: "Your test questions" })).toHaveFocus());
    expect(server.set(set)!.questions.map(({ question }) => question)).toEqual(["Two?"]);
  });
});

describe("questions asked before", () => {
  it("are taken as they were asked, with the words the answer rests on, and the answer only if it is right", async () => {
    const server = serve();
    ask.conversations = [askedBefore("What delays sleep?", "Coffee late in the day delays sleep by an hour [2].", [[FILES[0], 0], [FILES[0], 2]]), askedBefore("How much is the rent?", "The rent is 900 euros a month [1].", [[FILES[1], 0]])];
    await openRoom();
    await press("Look through them");
    expect(within(sheet()).getByRole("button", { name: "Take them" })).toBeDisabled();
    fireEvent.click(within(sheet()).getByRole("checkbox", { name: "What delays sleep?" }));
    expect(within(sheet()).getByRole("checkbox", { name: "Coffee late in the day delays sleep by an hour." })).toBeChecked();
    fireEvent.click(within(sheet()).getByRole("checkbox", { name: "The answer it got is right: keep it as the right answer" }));
    await press("Take 1 question", sheet());
    await waitFor(() => expect(saved(server)?.questions).toHaveLength(1));
    expect(saved(server).questions[0]).toMatchObject({ question: "What delays sleep?", answer: "Coffee late in the day delays sleep by an hour.", marks: [{ doc_id: "doc-sleep", quote: "Coffee late in the day delays sleep by an hour.", degree: 3 }] });
  });

  it("that are in the test set already cannot be taken twice", async () => {
    serve().addSet("Mine", [{ question: "What helps?", not_in_files: true }]);
    ask.conversations = [askedBefore("What helps?", "Naps [1].", [[FILES[0], 1]])];
    await openRoom();
    await screen.findByText("What helps?");
    await press("Take questions you have asked");
    expect(within(sheet()).getByRole("checkbox", { name: "What helps?" })).toBeDisabled();
    expect(within(sheet()).getByText("It is in your test set already.")).toBeInTheDocument();
  });
});

describe("a table", () => {
  const choose = async (name: string, text: string) => { await act(async () => { fireEvent.change(within(sheet()).getByLabelText("A CSV or JSON Lines file"), { target: { files: [new File([text], name)] } }); }); };

  it("is imported, and every line that does not fit is named with its reason", async () => {
    const server = serve();
    await openRoom();
    await press("Choose a table");
    await choose("questions.csv", `question,right answer,file,quoted words\nWhat keeps memories?,Sleep,${SLEEP},Sleep keeps memories.\nWho?,,Other.txt,Nobody\nWhat now?,,${SLEEP},Not there.\n`);
    await press("Import", sheet());
    expect(await within(sheet()).findByText("1 question added")).toBeInTheDocument();
    const rows = within(sheet()).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent));
    expect(rows).toEqual([["3", "You have no file called “Other.txt”."], ["4", `These words are not in “${SLEEP}”.`]]);
    expect(server.sent.find(({ path }) => path.endsWith("/import"))!.body).toMatchObject({ form: "csv" });
    expect(screen.getAllByRole("status").some((one) => one.textContent === "1 question added. 2 lines did not fit.")).toBe(true);
    await press("Done", sheet());
    expect(await screen.findByRole("list", { name: "Your test questions" })).toHaveTextContent("What keeps memories?");
  });

  it("shows a cell that looks like a formula as the text it is, before and after", async () => {
    const server = serve();
    await openRoom();
    await press("Choose a table");
    const cells = ["=HYPERLINK(\"http://example.org\")", "+1+1", "-2", "@SUM(A1)"];
    await choose("questions.jsonl", cells.map((question) => JSON.stringify({ question })).join("\n"));
    expect(sheet().querySelector("pre")!.textContent).toContain("=HYPERLINK(");
    expect(sheet().querySelector("pre a")).toBeNull();
    await press("Import", sheet());
    await press("Done", sheet());
    const list = await screen.findByRole("list", { name: "Your test questions" });
    for (const cell of cells) expect(within(list).getByRole("heading", { name: cell })).toHaveTextContent(cell);
    expect(within(list).queryByRole("link")).toBeNull();
    expect((server.sent.find(({ path }) => path.endsWith("/import"))!.body as { form: string }).form).toBe("jsonl");
  });

  it("that is too long is not read, let alone sent", async () => {
    const server = serve();
    await openRoom();
    await press("Choose a table");
    const file = new File(["question\n"], "all.csv");
    Object.defineProperty(file, "size", { value: 9_000_000 });
    await act(async () => { fireEvent.change(within(sheet()).getByLabelText("A CSV or JSON Lines file"), { target: { files: [file] } }); });
    expect(within(sheet()).getByText("“all.csv” is too long. One import takes up to 2,000,000 characters.")).toBeInTheDocument();
    expect(within(sheet()).getByRole("button", { name: "Import" })).toBeDisabled();
    expect(requests(server).some((one) => one.startsWith("POST"))).toBe(false);
  });
});

it("keeps nothing in the browser, and puts nobody's words into an address", async () => {
  const server = serve();
  const before = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  await openRoom();
  await press("Write a test question");
  type("Question", "A secret question");
  type("Right answer", "A secret answer");
  await press("Save question", sheet());
  await screen.findByRole("list", { name: "Your test questions" });
  expect(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))).toEqual(before);
  for (const { path, query } of server.sent) expect(`${path}?${query}`).not.toMatch(/secret/i);
  expect(window.location.href).not.toMatch(/secret/i);
});
