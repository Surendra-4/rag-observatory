import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { METRICS } from "@/content/pipelines";
import { room } from "@/lib/evaluate/room";
import { GROUPS, METRIC_WORDS, toldIn } from "@/lib/evaluate/words";
import { toTheCourse } from "@/lib/learn/inTheCourse";
import { ask, askedBefore, FILES, LEASE, openRoom, requests, serve, SLEEP } from "./open";
import { expectAccessible } from "../../setup/accessible";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const part = (name: string) => screen.getByRole("region", { name });
const press = async (name: string | RegExp, where: HTMLElement = document.body) => { await act(async () => { fireEvent.click(within(where).getByRole("button", { name })); }); };
const ALL = METRICS.map(({ id }) => id);

const THREE = [
  { question: "What does sleep keep?", answer: "Memories.", quotes: [[SLEEP, "Sleep keeps memories."]] },
  { question: "How much is the rent?", answer: "900 euros a month.", quotes: [[LEASE, "The rent is 900 euros a month."], [LEASE, "Two months of notice are needed.", 1]] },
  { question: "Who won the race?", not_in_files: true },
] as Parameters<ReturnType<typeof serve>["addSet"]>[1];

describe("the first screen", () => {
  it("has the three ways to make a test question, an example, and nothing measured", async () => {
    const server = serve();
    ask.conversations = [askedBefore("What helps?", "A dark room [1].", [[FILES[0], 2]])];
    await openRoom();
    const questions = part("Your test questions");
    for (const way of ["Mark the answer in a file", "Take questions you have asked", "Import a table"]) expect(await within(questions).findByRole("heading", { name: way })).toBeInTheDocument();
    expect(within(questions).getByText("You have asked 1 question.")).toBeInTheDocument();
    expect(screen.queryByText("Have some suggested")).toBeNull(); // its place is kept, and it is not shown
    expect(await within(questions).findByText("How did the astronauts sleep on the Moon?")).toBeInTheDocument();
    expect(await screen.findByText(/^Your results will stand here. Until then this is an example/)).toBeInTheDocument();
    expect(requests(server).sort()).toEqual(["GET /budget", "GET /evaluate/runs", "GET /evaluate/test-sets", "GET /pipelines"]);
  });

  it("sends whoever has no file to add one", async () => {
    serve([]);
    await openRoom();
    expect(screen.getByRole("link", { name: "Add a file" })).toHaveAttribute("href", "/files");
    expect(await screen.findAllByRole("link", { name: "Add a file first" })).toHaveLength(3);
  });

  it("says until there is a test question what to do first and what is seen after it", async () => {
    serve();
    await openRoom();
    expect(await screen.findByText("Start with one test question")).toBeInTheDocument();
    // "passage" explains itself when pressed, so the sentence is read off its paragraph.
    expect(screen.getByText(/Run it, and you see whether that/).closest("p")).toHaveTextContent("Run it, and you see whether that passage was found, and how high.");
    cleanup();
    serve([]);
    await openRoom();
    expect(await screen.findByText("Start by adding a file")).toBeInTheDocument();
  });

  it("offers the same three for a test set that is empty, and says which", async () => {
    serve().addSet("Exam week", []);
    await openRoom();
    expect(await screen.findByText(/“Exam week” has no questions yet/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Import a table" })).toBeInTheDocument();
  });

  it("says why nothing came, and asks again", async () => {
    const server = serve();
    server.instead.set("GET /evaluate/test-sets", [{ status: 503, body: { code: "busy", message: "The library is being read. Try again in a minute." } }]);
    await openRoom();
    expect(await screen.findByText("The library is being read. Try again in a minute.")).toBeInTheDocument();
    await press("Try again");
    expect(await screen.findByRole("heading", { name: "Import a table" })).toBeInTheDocument();
  });
});

describe("what to measure", () => {
  it("has a card for every metric: its name, its term, what it is, an example, and what it does not say", async () => {
    serve();
    await openRoom();
    const measure = part("What to measure");
    const seen: string[] = [];
    for (const { title, metrics } of GROUPS) {
      await act(async () => { fireEvent.click(within(measure).getByRole("tab", { name: new RegExp(`^${title}( \\(\\d+\\))?$`) })); });
      const cards = within(within(measure).getByRole("tabpanel")).getAllByRole("listitem");
      expect(cards).toHaveLength(metrics.length);
      metrics.forEach((id, i) => {
        const { name, term, what, doesNotSay } = METRIC_WORDS[id];
        const card = within(cards[i]);
        expect(card.getByRole("checkbox", { name })).toBeInTheDocument();
        for (const text of [term.replace("@K", "@5"), what(5), doesNotSay(5), "For example", "What it does not say"]) expect(card.getByText(text)).toBeInTheDocument();
        expect(card.getByRole("link")).toHaveAttribute("href", toTheCourse(toldIn(id)!).href);
        seen.push(id);
      });
    }
    expect(seen.sort()).toEqual([...ALL].sort());
  });

  it("ticks first what asks the chat model nothing, and recall never alone", async () => {
    serve();
    await openRoom();
    const measure = part("What to measure");
    const ticked = () => within(measure).getAllByRole("checkbox", { checked: true }).map((box) => box.getAttribute("id") && within(measure).getByLabelText(box.closest("li")!.querySelector("h3")!.textContent!).closest("li")!.querySelector("h3")!.textContent);
    expect(ticked()).toEqual(["Found at all", "How much was found", "Found within a prompt", "Place of the first right one", "Time to find"]);
    fireEvent.click(within(measure).getByRole("checkbox", { name: "Found within a prompt" }));
    expect(within(measure).getByRole("checkbox", { name: "Found within a prompt" })).toBeChecked();
    fireEvent.click(within(measure).getByRole("checkbox", { name: "How much was found" }));
    expect(ticked()).toEqual(["Found at all", "Place of the first right one", "Time to find"]);
  });

  it("says in numbers what judging takes, where one chooses it", async () => {
    serve();
    await openRoom();
    const measure = part("What to measure");
    fireEvent.click(within(measure).getByRole("tab", { name: "The answer, judged" }));
    expect(await within(measure).findByText(/You have 10 calls a day for measuring, which is enough for at most 5 judged questions. 7 are left today./)).toBeInTheDocument();
    expect(within(measure).getByText(/in the manner of RAGAS, and no RAGAS score/)).toBeInTheDocument();
  });

  it("cannot tick what this server does not have yet, and says so", async () => {
    serve().offered = ["hit", "recall", "within_a_prompt"];
    await openRoom();
    const card = within(await waitFor(() => { const card = screen.getByRole("checkbox", { name: "Time to find" }); expect(card).toBeDisabled(); return card.closest("li")!; }));
    expect(card.getByText(/This server cannot measure it yet/)).toBeInTheDocument();
  });

  it("works the example out on a question of one's own once there is a run", async () => {
    const server = serve();
    server.addRun(server.addSet("Mine", THREE), { metrics: ["recall", "within_a_prompt", "mrr"] });
    const { found } = server.run("run-2").results[1];
    await openRoom();
    const card = within((await screen.findAllByText("On a question of yours"))[0].closest("li")!);
    expect(found.length).toBeGreaterThan(0);
    expect(card.getByRole("checkbox", { name: "How much was found" })).toBeInTheDocument();
    expect(card.getByText(/^\d of \d marks? stands? in the first 5 passages\.$/)).toBeInTheDocument();
    // Found at all was not measured, so its card keeps the textbook's.
    expect(within(screen.getByRole("checkbox", { name: "Found at all" }).closest("li")!).getByText("For example")).toBeInTheDocument();
  });
});

describe("running", () => {
  const go = () => { const server = serve(); server.addSet("Mine", THREE); return server; };

  it("measures at once what asks the chat model nothing, slice after slice, and tells how far it is", async () => {
    const server = go();
    server.slices = [{ measures: 1 }, { measures: 1 }];
    await openRoom();
    await screen.findByText("How much is the rent?");
    await press("Measure 3 questions", part("Run it"));
    await waitFor(() => expect(within(part("Results")).getByText(/As the site does it, over 3 questions\./)).toBeInTheDocument());
    expect(server.sent.find(({ method, path }) => method === "POST" && path === "/evaluate/runs")!.body).toEqual({ test_set: "set-1", pipeline: null, metrics: ["hit", "recall", "within_a_prompt", "mrr", "time_to_find"], k: 5, judged: 0 });
    expect(requests(server).filter((one) => one.endsWith("/go"))).toHaveLength(3);
    expect(screen.getAllByRole("status").some((one) => one.textContent === "Measured: 3 questions.")).toBe(true);
  });

  it("says why there is no call where the chat model is not offered, and counts none", async () => {
    const server = go();
    const none = { left: 0, of: 0, resets_at: null };
    const why = "Answers are not offered where you are, because the chat model’s company does not offer its service there. The pages to read are open.";
    server.budget = { calls: none, yours: { questions: none, measuring: none }, passages: null, why };
    await openRoom();
    await screen.findByText("How much is the rent?");
    fireEvent.click(within(part("What to measure")).getByRole("tab", { name: "The answer, judged" }));
    expect(await within(part("What to measure")).findByText(why, { exact: false })).toBeInTheDocument();
    fireEvent.click(within(part("What to measure")).getByRole("checkbox", { name: "Kept to the passages" }));
    const run = part("Run it");
    expect(within(run).getByText(why)).toBeInTheDocument();
    expect(run).not.toHaveTextContent("0 of 0");
    expect(run).not.toHaveTextContent("today");
  });

  it("says first what a run takes that asks the chat model, and starts only when told to", async () => {
    const server = go();
    await openRoom();
    await screen.findByText("How much is the rent?");
    const measure = part("What to measure");
    fireEvent.click(within(measure).getByRole("tab", { name: "The answer, judged" }));
    fireEvent.click(within(measure).getByRole("checkbox", { name: "Kept to the passages" }));
    const run = part("Run it");
    expect(within(run).getByRole("slider", { name: "How many answers are judged" })).toHaveValue("3");
    expect(within(run).getByText("7 of 10")).toBeInTheDocument();
    expect(within(run).getByText("38 of 100")).toBeInTheDocument();
    // A pipeline can ask the chat model for a search as well, so neither number is more than a bound.
    expect(within(run).getByText("Each takes 2 calls to the chat model, and more if the pipeline asks it while it searches. Your 7 calls left today are enough for 3 at most. The rest of a run goes on tomorrow.")).toBeInTheDocument();
    expect(within(run).getByText(/^Searches take none of them, unless the pipeline asks the chat model while it searches\./)).toBeInTheDocument();
    const made = () => requests(server).filter((one) => /^(DELETE|POST) \/evaluate\/runs/.test(one));
    await press("Measure 3 questions", run);
    expect(await within(run).findByText("up to 6 calls")).toBeInTheDocument();
    expect(within(run).getByText("about 5 minutes")).toBeInTheDocument();
    await press("Do not run it", run);
    expect(made()).toEqual(["POST /evaluate/runs/check"]);
    await press("Measure 3 questions", run);
    await within(run).findByText("up to 6 calls");
    await press("Start measuring", run);
    await waitFor(() => expect(requests(server).some((one) => one.endsWith("/go"))).toBe(true));
    expect(made().slice(0, 3)).toEqual(["POST /evaluate/runs/check", "POST /evaluate/runs/check", "POST /evaluate/runs"]);
    const [check, , start] = server.sent.filter(({ method, path }) => method === "POST" && path.startsWith("/evaluate/runs"));
    expect(start.body).toEqual(check.body);
  });

  it("says what is measured now and what on another day, before it starts, where there are too few calls", async () => {
    const server = go();
    server.budget = { ...server.budget, yours: { ...server.budget.yours!, measuring: { left: 2, of: 10, resets_at: null } } };
    await openRoom();
    await screen.findByText("How much is the rent?");
    fireEvent.click(within(part("What to measure")).getByRole("tab", { name: "The answer, judged" }));
    fireEvent.click(within(part("What to measure")).getByRole("checkbox", { name: "Kept to the passages" }));
    await press("Measure 3 questions", part("Run it"));
    expect(await within(part("Run it")).findByText(/you have 2 left for measuring today\. Every search is measured now\. The 3 answers with 3 verdicts follow as there are calls\. That is spread over 2 days at least\./)).toBeInTheDocument();
    expect(within(part("Run it")).getByRole("button", { name: "Start measuring" })).toBeEnabled();
    expect(requests(server)).not.toContain("POST /evaluate/runs");
  });

  it("does not take the price of one choice for that of another", async () => {
    const server = go();
    let give = (_: Response) => {};
    await openRoom();
    await screen.findByText("How much is the rent?");
    fireEvent.click(within(part("What to measure")).getByRole("tab", { name: "The answer, judged" }));
    fireEvent.click(within(part("What to measure")).getByRole("checkbox", { name: "Kept to the passages" }));
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", (address: string, init?: RequestInit) => (String(address).endsWith("/evaluate/runs/check") ? new Promise<Response>((resolve) => { give = resolve; }) : answer(address, init)));
    const run = part("Run it");
    await press("Measure 3 questions", run);
    fireEvent.change(within(run).getByRole("slider", { name: "How many answers are judged" }), { target: { value: "1" } });
    await act(async () => { give(new Response(JSON.stringify({ searches: 3, answers: 3, judged: 3, calls: 6, seconds: 270, calls_left: 7, calls_a_day: 10, days: 1, why: null, request_id: "r" }))); });
    expect(within(run).queryByText("up to 6 calls")).toBeNull();
    expect(within(run).getByRole("button", { name: "Measure 3 questions" })).toBeEnabled();
    expect(requests(server)).not.toContain("POST /evaluate/runs");
  });

  it("waits as long as the server says, tells why, and goes on by itself", async () => {
    const server = go();
    server.slices = [{ measures: 1, wait_s: 45, why: "The chat model takes 10 questions a minute from everyone together." }];
    await openRoom();
    await screen.findByText("How much is the rent?");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await press("Measure 3 questions", part("Run it"));
    const run = part("Run it");
    expect(await within(run).findByText("It goes on in 45 seconds")).toBeInTheDocument();
    expect(within(run).getByText("The chat model takes 10 questions a minute from everyone together.")).toBeInTheDocument();
    expect(screen.getAllByRole("status").some((one) => /The run waits\. .* It goes on in 45 seconds\./.test(one.textContent!))).toBe(true);
    const calls = () => requests(server).filter((one) => one.endsWith("/go")).length;
    expect(calls()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(46_000); });
    await waitFor(() => expect(calls()).toBe(2));
    await waitFor(() => expect(within(part("Results")).getByText(/over 3 questions\./)).toBeInTheDocument());
  });

  it("never loses the focus, though the button that was pressed goes away", async () => {
    const server = go();
    server.slices = [{ measures: 1, wait_s: 600, why: "It is busy." }];
    await openRoom();
    await screen.findByText("How much is the rent?");
    const run = part("Run it");
    const group = within(run).getByRole("group", { name: "The run" });
    for (const name of ["Measure 3 questions", "Stop here", "Go on with As the site does it on Mine"]) {
      const button = await within(run).findByRole("button", { name });
      button.focus();
      await act(async () => { fireEvent.click(button); });
      await waitFor(() => expect(group.contains(document.activeElement)).toBe(true));
    }
  });

  it("keeps its place when it is stopped, and goes on when told to", async () => {
    const server = go();
    server.slices = [{ measures: 1, wait_s: 8 * 3600, why: "Measuring has used its share of the chat model for today." }];
    await openRoom();
    await screen.findByText("How much is the rent?");
    const run = part("Run it");
    await press("Measure 3 questions", run);
    expect(await within(run).findByText(/^It goes on (tomorrow )?at /)).toBeInTheDocument();
    expect(within(run).getByText("Measuring has used its share of the chat model for today.")).toBeInTheDocument();
    await press("Stop here", run);
    expect(await within(run).findByText(/on “Mine”, 1 of 3 questions/)).toBeInTheDocument();
    expect(requests(server).filter((one) => one.endsWith("/go"))).toHaveLength(1);
    await press("Go on with As the site does it on Mine", run);
    await waitFor(() => expect(within(part("Results")).getByText(/over 3 questions\./)).toBeInTheDocument());
  });

  it("starts nothing by itself for a run that was left in the middle", async () => {
    const server = go();
    server.addRun("set-1", { done: 1 });
    await openRoom();
    expect(await within(part("Run it")).findByText(/on “Mine”, 1 of 3 questions/)).toBeInTheDocument();
    expect(requests(server).some((one) => one.startsWith("POST"))).toBe(false);
  });

  it("says of such a run when it can go on, and why not before", async () => {
    const server = go();
    server.addRun("set-1", { done: 1 });
    const { entry } = server.run("run-2");
    Object.assign(entry, { state: "waiting", goes_on_at: Math.round(Date.now() / 1000) + 3 * 86_400, why: "Measuring has used its share of the chat model for today." });
    await openRoom();
    expect(await within(part("Run it")).findByText(/1 of 3 questions\. It can go on on .+ at .+: Measuring has used its share of the chat model for today\.$/)).toBeInTheDocument();
  });

  it("says of a run without a result what it measures", async () => {
    const server = go();
    server.addRun("set-1", { done: 0, metrics: ["recall", "faithfulness"], judged: 2 });
    await openRoom();
    expect(await within(part("Results")).findByText("It measures “How much was found” and “Kept to the passages”, and has 2 answers judged.")).toBeInTheDocument();
  });

  it.each(["POST /evaluate/runs/check", "POST /evaluate/runs"])("tells what the server says when %s is refused", async (request) => {
    const server = go();
    server.instead.set(request, [{ status: 409, body: { code: "set_not_ready", message: "The passages of this pipeline are not made yet. Make them in Build first." } }]);
    await openRoom();
    await screen.findByText("How much is the rent?");
    await press("Measure 3 questions", part("Run it"));
    expect(await screen.findByText("The passages of this pipeline are not made yet. Make them in Build first.")).toBeInTheDocument();
  });

  it("stops where something fails, keeps what there is, and tries again", async () => {
    const server = go();
    server.slices = [{ measures: 2 }];
    let calls = 0;
    await openRoom();
    await screen.findByText("How much is the rent?");
    server.instead.set("POST /evaluate/runs/run-2/go", () => (++calls === 1 ? { status: 500, body: { code: "http_500", message: "Something broke on the server." } } : (server.instead.delete("POST /evaluate/runs/run-2/go"), server.answer({ method: "POST", path: "/api/v1/evaluate/runs/run-2/go" })!)));
    const run = part("Run it");
    await press("Measure 3 questions", run);
    expect(await within(run).findByText("Something broke on the server.")).toBeInTheDocument();
    expect(within(run).getByText("What was measured so far is kept.")).toBeInTheDocument();
    await press("Try again", run);
    await waitFor(() => expect(within(part("Results")).getByText(/over 3 questions\./)).toBeInTheDocument());
  });
});

describe("results", () => {
  const withRun = (options: Parameters<ReturnType<typeof serve>["addRun"]>[1] = {}) => { const server = serve(); server.addRun(server.addSet("Mine", THREE), options); return server; };

  it("show the server's numbers, shares as shares, and never 0 for a question that a metric says nothing about", async () => {
    const server = withRun();
    const { entry } = server.run("run-2");
    entry.averages = { hit: 0.4987, recall: 0.99999, within_a_prompt: 0.0001, mrr: 0.4166, time_to_find: 62.5 }; // no others than these may appear
    await openRoom();
    const results = part("Results");
    const lines = (await within(within(results).getAllByRole("list")[0]).findAllByRole("listitem")).map((line) => line.textContent);
    expect(lines.map((line) => line!.match(/[<>]?\d[\d.]*%|\d\.\d{3}|\d+ ms/)?.[0])).toEqual(["49.9%", ">99.9%", "<0.1%", "0.417", "63 ms"]);
    expect(lines[0]).toContain("49.9%, over 2 of 3");
    expect(within(results).getByText(/“2 of 3” says how many questions it is the average of\. The metric says nothing about the others, which is not the same as 0\./)).toBeInTheDocument();
    const race = within(results).getByRole("button", { name: "Who won the race?" }).closest("li")!;
    expect(race).toHaveTextContent("no marks");
    expect(race).not.toHaveTextContent(/\b0\b/);
  });

  it("stand with the lowest first, and in the order of another metric when it is pressed", async () => {
    const server = withRun();
    const [sleep, rent] = server.run("run-2").results;
    Object.assign(sleep.scores, { recall: 1, mrr: 0.2 });
    Object.assign(rent.scores, { recall: 0.5, mrr: 1 });
    await openRoom();
    const results = part("Results");
    const order = () => within(results).getAllByRole("heading", { level: 4 }).map((one) => one.textContent);
    await waitFor(() => expect(order()).toEqual(["How much is the rent?", "What does sleep keep?", "Who won the race?"]));
    expect(within(results).getByRole("button", { name: /^How much was found/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(results).getByRole("button", { name: /^Place of the first right one/ }));
    expect(order()).toEqual(["What does sleep keep?", "How much is the rent?", "Who won the race?"]);
  });

  it("open to the passages with the mark lit, and to what was sent beside what was found", async () => {
    const server = withRun();
    await openRoom();
    const results = part("Results");
    const button = await within(results).findByRole("button", { name: "What does sleep keep?" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const row = within(button.closest("li")!);
    const lit = row.getByRole("list", { name: /passages that were found/ }).querySelectorAll("mark");
    expect([...lit].map((one) => one.textContent)).toEqual(["Sleep keeps memories."]);
    fireEvent.click(row.getByRole("radio", { name: /^Sent on: 3$/ }));
    expect(within(row.getByRole("list", { name: /passages that were sent/ })).getAllByRole("listitem")).toHaveLength(server.run("run-2").results[0].sent.length);
  });

  it("count and list the marks that were cut apart", async () => {
    const server = serve();
    server.addRun(server.addSet("Mine", [...THREE, { question: "What about naps?", quotes: [[SLEEP, "They should be short. Coffee late in the day delays sleep by an hour."]] }]));
    await openRoom();
    const results = within(part("Results"));
    expect(await results.findByText("1 of 4 marks was cut apart")).toBeInTheDocument();
    expect(results.getByText("“They should be short. Coffee late in the day delays sleep by an hour.”")).toBeInTheDocument();
    fireEvent.click(results.getByRole("button", { name: "What about naps?" }));
    expect(results.getByText("Cut apart")).toBeInTheDocument();
  });

  it("say of a question that could not be done why, and leave it out", async () => {
    const server = withRun();
    server.run("run-2").results[1].problem = "The search did not answer in time.";
    await openRoom();
    const button = await within(part("Results")).findByRole("button", { name: "How much is the rent?" });
    expect(button.closest("li")).toHaveTextContent("not measured");
    fireEvent.click(button);
    expect(screen.getByText(/could not be measured: The search did not answer in time. It is in no average./)).toBeInTheDocument();
  });

  it("show what the judge made of an answer, who judged and when", async () => {
    const server = serve();
    server.verdicts["What does sleep keep?"] = {
      claims: [{ text: "Sleep keeps memories.", passages: [1, 2], in_both: true, cites: [1, 2], together: true }, { text: "It keeps skills.", passages: [], in_both: false, cites: [], together: false }], right_claims: [{ text: "It keeps memories.", passages: [1], in_both: true, cites: [], together: false }],
      useful: [true, false, false], fits: ["What is kept?"], fit: 0.9, evasive: false, declines: true, names: [], names_found: [], model: "openai/gpt-oss-120b", prompt: "3", day: "2026-12-25",
    };
    server.addRun(server.addSet("Mine", THREE), { metrics: ["faithfulness", "recall"], judged: 1 });
    await openRoom();
    fireEvent.click(await within(part("Results")).findByRole("button", { name: "What does sleep keep?" }));
    const row = within(screen.getByRole("button", { name: "What does sleep keep?" }).closest("li")!);
    expect(row.getByText("It keeps skills.")).toBeInTheDocument();
    expect(row.getByText("No passage supports it. Nothing is cited for it")).toBeInTheDocument();
    expect(row.getByText("Supported by passages 1, 2 of those sent, but only together, also in yours. Cited for it: 1, 2")).toBeInTheDocument();
    expect(row.getByText("Supported by passage 1 of those sent, also in the given one")).toBeInTheDocument();
    expect(row.getByText("The judge reads it as saying that the files do not have the answer.")).toBeInTheDocument();
    expect(row.getByText(/Judged by gpt-oss-120b on 2026-12-25, with version 3 of the instructions/)).toBeInTheDocument();
    expect(within(screen.getByRole("button", { name: "How much is the rent?" }).closest("li")!).queryByText("not judged")).toBeNull(); // the order is that of recall
    fireEvent.click(within(part("Results")).getByRole("button", { name: /^Kept to the passages/ }));
    expect(screen.getByRole("button", { name: "How much is the rent?" }).closest("li")).toHaveTextContent("no answer");
  });

  it("stay one part of the page from the first look on, so that the list beside it knows when they are in view", async () => {
    withRun();
    let give = () => {};
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
      if (String(address).endsWith("/evaluate/runs")) await new Promise<void>((resolve) => { give = resolve; });
      return answer(address, init);
    });
    await openRoom();
    const before = part("Results");
    expect(within(before).getByText("Loading your runs")).toBeInTheDocument();
    await act(async () => { give(); });
    expect(await within(part("Results")).findByText(/over 3 questions\./)).toBeInTheDocument();
    expect(part("Results")).toBe(before);
    await act(async () => { await room.deleteRun("run-2"); });
    expect(await within(part("Results")).findByText(/this is an example/)).toBeInTheDocument();
    expect(part("Results")).toBe(before);
  });

  it("can be taken elsewhere once the run is done, and not before", async () => {
    const server = withRun();
    server.addRun("set-1", { done: 1 });
    await openRoom();
    const results = part("Results");
    await within(results).findByText(/over 1 of 3 questions so far\./);
    expect(within(results).queryByText("Take this measurement elsewhere")).toBeNull();
    expect(within(results).queryByRole("link", { name: /^Next: / })).toBeNull();
    await act(async () => { fireEvent.change(within(results).getByLabelText("Run"), { target: { value: "run-2" } }); });
    expect(await within(results).findByText("Take this measurement elsewhere")).toBeInTheDocument();
    expect(within(results).getByRole("button", { name: "As a table (CSV)" })).toBeInTheDocument();
    // And one thing to do with what came out.
    expect(within(results).getByRole("link", { name: "Next: change one stage in Build, then measure again" })).toHaveAttribute("href", "/build");
  });

  it.each([["waiting", "No question has a value yet."], ["going", "No question has a value yet."], ["done", "It says nothing about any of these questions."]] as const)("say of a metric without a value, of a run that is %s: %s", async (state, words) => {
    const server = withRun({ metrics: ["recall", "faithfulness"], judged: 1 });
    const { entry } = server.run("run-2");
    Object.assign(entry, { state, averages: { ...entry.averages, faithfulness: null } });
    await openRoom();
    const line = (await within(part("Results")).findByRole("button", { name: /^Kept to the passages/ })).closest("li")!;
    expect(line).toHaveTextContent(words);
  });

  it("say in the server's words why there is no value, no answer and no verdict", async () => {
    const server = withRun({ metrics: ["recall", "faithfulness", "tokens"], judged: 2 });
    const [sleep, rent] = server.run("run-2").results;
    Object.assign(sleep, { no_verdict: "The judge wrote nothing that could be read, three times." });
    sleep.why_none.faithfulness = sleep.no_verdict!;
    Object.assign(rent, { answer: null, no_answer: "The provider refused this question.", why_none: { ...rent.why_none, faithfulness: "The provider refused this question." } });
    await openRoom();
    const row = async (name: string) => {
      const button = await within(part("Results")).findByRole("button", { name });
      fireEvent.click(button);
      return button.closest("li")!;
    };
    fireEvent.click(await within(part("Results")).findByRole("button", { name: /^Kept to the passages/ }));
    const first = await row("What does sleep keep?");
    expect(first).toHaveTextContent("no value"); // a whole sentence has no room there
    expect(first).toHaveTextContent("It was not judged. The judge wrote nothing that could be read, three times.");
    expect(within(first).getByText("Kept to the passages", { selector: "dt" }).nextElementSibling).toHaveTextContent("The judge wrote nothing that could be read, three times.");
    expect(await row("How much is the rent?")).toHaveTextContent("No answer was written. The provider refused this question.");
  });

  it("say of passages without their words why, and ask for no more than the server sends", async () => {
    const server = withRun();
    const run = server.run("run-2");
    run.texts = {};
    run.texts_left_out = 5;
    await openRoom();
    fireEvent.click(await within(part("Results")).findByRole("button", { name: "What does sleep keep?" }));
    expect(screen.getAllByText("Its words are not shown: this run has more of them than the server sends at once.").length).toBeGreaterThan(0);
    expect(screen.getByText(/more text than the server sends at once: the words of 5 passages are not shown\./)).toBeInTheDocument();
    expect(requests(server).filter((one) => one === "GET /evaluate/runs/run-2")).toHaveLength(1);
  });
});

describe("deleting a test set", () => {
  it("says first how many runs go with it, and shows none of them after", async () => {
    const server = serve();
    const [mine, other] = [server.addSet("Mine", THREE), server.addSet("Other", THREE)];
    server.addRun(other, { metrics: ["mrr"] });
    server.addRun(mine, { metrics: ["hit"] });
    server.addRun(mine, { metrics: ["hit"] });
    await openRoom();
    const questions = part("Your test questions");
    await act(async () => { fireEvent.change(await within(questions).findByLabelText("Test set"), { target: { value: mine } }); });
    await within(part("Results")).findByRole("button", { name: /^Found at all/ });
    await press("Delete Mine", questions);
    await press("Delete set and 2 runs Mine", questions);
    expect(await within(part("Results")).findByRole("button", { name: /^Place of the first right one/ })).toBeInTheDocument();
    expect(within(within(part("Results")).getByLabelText("Run")).getAllByRole("option")).toHaveLength(1);
    await press("Delete Other", part("Your test questions"));
    await press("Delete set and 1 run Other", part("Your test questions"));
    expect(await within(part("Results")).findByText(/this is an example/)).toBeInTheDocument();
  });
});

describe("the list of runs", () => {
  it("says so when it does not load, and shows no example in its place", async () => {
    const server = serve();
    server.instead.set("GET /evaluate/runs", [{ status: 503, body: { code: "busy", message: "Your runs cannot be read right now." } }]);
    await openRoom();
    const results = part("Results");
    expect(await within(results).findByText("Your runs cannot be read right now.")).toBeInTheDocument();
    expect(within(results).queryByText(/this is an example/)).toBeNull();
    await press("Try again", results);
    expect(await within(part("Results")).findByText(/this is an example/)).toBeInTheDocument();
  });

  it("goes back to the one before when the newest is deleted, and to the example after the last", async () => {
    const server = serve();
    const set = server.addSet("Mine", THREE);
    server.addRun(set, { metrics: ["hit"] });
    server.addRun(set, { metrics: ["mrr"] });
    await openRoom();
    await within(part("Results")).findByRole("button", { name: /^Place of the first right one/ });
    for (const next of [/^Found at all/, null]) {
      const button = within(part("Results")).getByRole("button", { name: /^Delete As the site does it/ });
      button.focus();
      await act(async () => { fireEvent.click(button); });
      await act(async () => { fireEvent.click(within(part("Results")).getByRole("button", { name: /^Delete run As the site does it/ })); });
      if (next) expect(await within(part("Results")).findByRole("button", { name: next })).toBeInTheDocument();
    }
    expect(await within(part("Results")).findByText(/this is an example/)).toBeInTheDocument();
    await waitFor(() => expect(part("Results")).toHaveFocus());
    expect(requests(server).filter((one) => one.startsWith("DELETE"))).toHaveLength(2);
  });
});

describe("comparing two", () => {
  it("shows both averages, the difference with its interval, and how many questions changed", async () => {
    const server = serve();
    const set = server.addSet("Mine", THREE);
    server.addRun(set);
    server.addRun(set);
    server.instead.set("GET /evaluate/compare", () => ({ status: 200, body: { questions: 3, warning: null, metrics: [
      { id: "recall", a: 0.5, b: 0.75, difference: 0.25, low: 0.05, high: 0.45, better: 2, worse: 0, same: 1 },
      { id: "time_to_find", a: 50, b: 100, difference: 50, low: -10, high: 110, better: 0, worse: 2, same: 1 },
    ] } }));
    await openRoom();
    const compare = within(part("Compare two"));
    expect(await compare.findByText("This finds large differences only.")).toBeInTheDocument();
    const [recall, time] = within(compare.getByRole("figure")).getAllByRole("listitem");
    expect(recall).toHaveTextContent(/A50%B75%.*B is higher by 25 points\+25 points, between \+5 and \+45With B, 2 questions got better, 0 worse, and 1 stayed\./);
    expect(time).toHaveTextContent(/No clear difference\+50 ms, between −10 ms and \+110 msWith B, 0 questions got better, 2 worse, and 1 stayed\./);
    expect(server.sent.at(-1)!.query!.toString()).toBe("a=run-2&b=run-3");
  });

  it("asks nothing about two that asked different questions, and says why", async () => {
    const server = serve();
    server.addRun(server.addSet("Mine", THREE));
    server.addRun(server.addSet("Other", THREE.slice(0, 1)));
    await openRoom();
    expect(await screen.findByText("These two asked different questions: “Mine” and “Other”. Only runs on the same test set can be compared.")).toBeInTheDocument();
    expect(requests(server)).not.toContain("GET /evaluate/compare");
  });

  it("tells what the server says when it refuses", async () => {
    const server = serve();
    const set = server.addSet("Mine", THREE);
    server.addRun(set);
    server.changeElsewhere(set, [{ id: "new", question: "New?", marks: [] }]);
    server.addRun(set);
    await openRoom();
    expect(await screen.findByText(/^These two runs were not made with the same test questions/)).toBeInTheDocument();
  });
});

it("breaks none of the rules of accessibility that a program can tell, empty and with a run", async () => {
  const server = serve();
  await openRoom();
  await expectAccessible();
  cleanup();
  room.forget();
  server.addSet("Exam week", THREE);
  await openRoom();
  await screen.findByRole("list", { name: "Your test questions" });
  await expectAccessible();
});
