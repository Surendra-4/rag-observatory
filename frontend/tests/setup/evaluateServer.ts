import type { Budget } from "@/lib/api/budget";
import type { ComparedMetric, Mark, NewRun, QuestionResult, RunCosts, RunEntry, Stretch, TestQuestion, Verdict, WholeRun } from "@/lib/api/evaluate";
import type { SavedPipeline } from "@/lib/api/pipelines";
import { DEFAULTS, METRICS } from "@/content/pipelines";
import { inkOf, isThere } from "@/lib/evaluate/marks";
import { workedOut } from "@/lib/evaluate/worked";

/*
 * A stand-in for the server's side of the Evaluate room, in the shapes of lib/api/evaluate.ts: test sets are kept, quotes are looked
 * for, and a run is made up. Its search is a simple count of shared words over the files it is given. It knows neither `fetch` nor
 * a browser, so that the tests and the pictures of the room can both be answered from it.
 */

/** A file with its passages as they are stored: each may begin with the end of the one before. */
export interface FileOf { doc_id: string; name: string; passages: Array<{ text: string; page?: number | null }> }

export interface Ask { method: string; path: string; query?: URLSearchParams; body?: unknown }
/** Null: no answer ever comes. */
export type Told = { status: number; body: object } | null;

type NewQuestion = { question: string; answer?: string; not_in_files?: boolean; quotes?: Array<[file: string, quote: string, degree?: 1 | 2 | 3]> };
/** What one call to /go brings, in place of all that is left. */
export interface Slice { measures?: number; wait_s?: number; why?: string }

const squeezed = (text: string) => [...text.normalize("NFC")].filter((sign) => inkOf(sign) || sign === "\u0300").join("");
const words = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length > 3).map((word) => word.slice(0, 6)));
const refused = (status: number, code: string, message: string, details?: object): Told => ({ status, body: { code, message, details: details ?? null, request_id: "req-1" } });

interface Piece extends Stretch { text: string }

export class EvaluateServer {
  /** Every request, in the order they came. */
  readonly sent: Ask[] = [];
  /** By request ("PUT /evaluate/test-sets/set-1"): what comes instead of the answer, a function for every time, a list for the next times. */
  readonly instead = new Map<string, Told[] | (() => Told)>();
  slices: Slice[] = [];
  offered = METRICS.map(({ id }) => id);
  most = 10;
  budget: Omit<Budget, "request_id"> = {
    calls: { left: 38, of: 100, resets_at: null }, yours: { questions: { left: 24, of: 30, resets_at: null }, measuring: { left: 7, of: 10, resets_at: null } }, passages: { left: 1088, of: 1500, resets_at: null },
  };
  pipelines: SavedPipeline[] = [];
  now = 1_798_200_000;
  verdicts: Record<string, Verdict> = {};
  answers: Record<string, { answer: string; declined?: boolean; cited?: number[]; alike?: number }> = {};
  private sets = new Map<string, { name: string; rev: number; at: number; questions: TestQuestion[] }>();
  private runs = new Map<string, { run: Omit<WholeRun, "request_id">; metrics: string[]; judged: number; pieces: Piece[] }>();
  private ink = new Map<string, string>();
  private stored = new Map<string, Piece[]>();
  private n = 0;

  constructor(readonly files: FileOf[]) {
    for (const { doc_id, passages } of files) {
      let all = "";
      this.stored.set(doc_id, passages.map(({ text, page = null }) => {
        const own = squeezed(text);
        let over = Math.min(own.length, all.length, 80);
        while (over && !all.endsWith(own.slice(0, over))) over--;
        const start = all.length - over;
        all += own.slice(over);
        return { doc_id, start, end: start + own.length, chars: text.length, page, text };
      }));
      this.ink.set(doc_id, all);
    }
  }

  // ---- To begin with -------------------------------------------------------- //

  /** The mark for some words of a file, by the file's name. */
  mark(file: string, quote: string, degree: 1 | 2 | 3 = 3): Mark {
    const { doc_id } = this.files.find(({ name }) => name === file)!;
    return this.placed({ doc_id, quote, degree });
  }

  addSet(name: string, questions: NewQuestion[]): string {
    const id = `set-${++this.n}`;
    this.sets.set(id, {
      name, rev: 1, at: this.now + this.n,
      questions: questions.map(({ question, answer = null, not_in_files = false, quotes = [] }, i) => ({ id: `${id}-q${i + 1}`, question, answer, not_in_files, marks: quotes.map((one) => this.mark(...one)) })),
    });
    return id;
  }

  /** A run that is done, or done as far as `done`. */
  addRun(set: string, { pipeline = null, metrics = ["hit", "recall", "within_a_prompt", "mrr", "time_to_find"], k = 5, judged = 0, done = Infinity }: { pipeline?: string | null; metrics?: string[]; k?: number; judged?: number; done?: number } = {}): string {
    const id = this.makeRun({ test_set: set, pipeline, metrics, k, judged });
    this.measure(id, done);
    return id;
  }

  run = (id: string) => this.runs.get(id)!.run;
  set = (id: string) => this.sets.get(id);

  // ---- Answers ---------------------------------------------------------------- //

  /** What the server says to a request under /api/v1. Undefined: it is not one of this room. */
  answer(ask: Ask): Told | undefined {
    const path = ask.path.replace("/api/v1", "");
    if (!/^\/(evaluate|budget|pipelines)/.test(path)) return undefined;
    this.sent.push({ ...ask, path });
    const instead = this.instead.get(`${ask.method} ${path}`);
    if (typeof instead === "function") return instead();
    if (instead?.length) return instead.shift()!;
    const told = this.told(ask.method, path, ask.query ?? new URLSearchParams(), (ask.body ?? {}) as Record<string, never>);
    return told && { ...told, body: { request_id: "req-1", ...told.body } };
  }

  private told(method: string, path: string, query: URLSearchParams, body: Record<string, never>): Told {
    const ok = (answer: object, status = 200): Told => ({ status, body: answer });
    if (path === "/budget") return ok(this.budget);
    if (path === "/pipelines") return ok({ pipelines: this.pipelines, most: 5, server: DEFAULTS, offered: [] });
    if (path === "/evaluate/find") return ok({ places: this.places(body.doc_id, body.quote) });
    if (path === "/evaluate/compare") return this.compare(query.get("a")!, query.get("b")!);
    const [, , kind, id, does] = path.split("/");
    if (kind === "test-sets") {
      if (!id && method === "GET") return ok({ test_sets: [...this.sets.keys()].map(this.entry).sort((a, b) => b.updated_at - a.updated_at), most: this.most, most_questions: 200 });
      if (!id) {
        if (this.sets.size >= this.most) return refused(409, "too_many_test_sets", `You can have up to ${this.most} test sets. Delete one first.`);
        const made = `set-${++this.n}`;
        this.sets.set(made, { name: body.name, rev: 1, at: this.now + this.n, questions: this.kept(body.questions) });
        return ok(this.whole(made), 201);
      }
      const set = this.sets.get(id);
      if (!set) return refused(404, "not_found", "There is no such test set.");
      if (does === "import") return ok(this.import(id, body.form, body.text));
      if (method === "GET") return ok(this.whole(id));
      if (method === "DELETE") {
        for (const [run, { run: { entry } }] of this.runs) if (entry.test_set === id) this.runs.delete(run);
        return ok({ deleted: this.sets.delete(id) });
      }
      if (body.rev !== set.rev) return refused(409, "changed_elsewhere", "This test set was changed somewhere else in the meantime. Load it again, and make your change to that copy.");
      Object.assign(set, { name: body.name, rev: set.rev + 1, at: this.now + ++this.n, questions: this.kept(body.questions) });
      return ok(this.whole(id));
    }
    if (!id && method === "GET") return ok({ runs: [...this.runs.values()].map(({ run }) => run.entry).sort((a, b) => b.made_at - a.made_at), offered: this.offered });
    if (!id) return ok({ ...this.costs(body as never), id: this.makeRun(body as never) }, 201);
    if (id === "check") return ok(this.costs(body as never));
    const kept = this.runs.get(id);
    if (!kept) return refused(404, "not_found", "There is no such run.");
    if (method === "DELETE") return ok({ deleted: this.runs.delete(id) });
    if (does === "go") {
      const { measures = Infinity, wait_s = 0, why = null } = this.slices.shift() ?? {};
      const before = kept.run.results.length;
      this.measure(id, before + measures);
      if (wait_s) kept.run.entry = { ...kept.run.entry, state: "waiting", goes_on_at: Math.ceil(Date.now() / 1000 + wait_s), why };
      return ok({ entry: kept.run.entry, results: kept.run.results.slice(before), wait_s, why });
    }
    return ok(kept.run);
  }

  // ---- Test sets ---------------------------------------------------------------- //

  private entry = (id: string) => { const { name, rev, at, questions } = this.sets.get(id)!; return { id, name, questions: questions.length, rev, updated_at: at }; };
  private whole = (id: string) => ({ entry: this.entry(id), questions: this.sets.get(id)!.questions.map((one) => ({ ...one, marks: one.marks.map((mark) => this.placed(mark)) })) });
  private kept = (questions: TestQuestion[] = []): TestQuestion[] => questions.map((one) => ({ ...one, answer: one.answer ?? null, not_in_files: one.not_in_files ?? false, marks: one.marks.map((mark) => this.placed({ degree: 3, ...mark })) }));

  /** Another tab changes the set. */
  changeElsewhere(id: string, more: TestQuestion[] = []) {
    const set = this.sets.get(id)!;
    Object.assign(set, { rev: set.rev + 1, questions: [...set.questions, ...this.kept(more)] });
  }

  private places(docId: string, quote: string) {
    const [all, wanted] = [this.ink.get(docId) ?? "", squeezed(quote)];
    const found: Array<{ start: number; end: number; page: number | null }> = [];
    for (let at = wanted ? all.indexOf(wanted) : -1; at >= 0; at = all.indexOf(wanted, at + 1)) {
      found.push({ start: at, end: at + wanted.length, page: this.stored.get(docId)!.find(({ start, end }) => start <= at && at < end)?.page ?? null });
    }
    return found;
  }

  private placed(mark: Mark): Mark {
    const all = this.places(mark.doc_id, mark.quote);
    const near = [...all].sort((a, b) => Math.abs(a.start - (mark.start ?? 0)) - Math.abs(b.start - (mark.start ?? 0)))[0];
    return { ...mark, start: near?.start ?? null, end: near?.end ?? null };
  }

  /** Lines of "question,right answer,file,quoted words", with no more of CSV than the tests need. */
  private import(id: string, form: string, text: string) {
    const set = this.sets.get(id)!;
    const problems: Array<{ line: number; message: string }> = [];
    let added = 0;
    text.split(/\r?\n/).forEach((written, i) => {
      const line = i + 1;
      if (!written.trim() || (form === "csv" && line === 1 && /^question/i.test(written))) return;
      let cells: string[];
      if (form === "csv") cells = [...written.matchAll(/("([^"]*)"|[^,]*)(?:,|$)/g)].map(([, plain, quoted]) => quoted ?? plain).slice(0, 4);
      else {
        try {
          const { question = "", answer = "", file = "", quote = "" } = JSON.parse(written);
          cells = [question, answer, file, quote];
        } catch { return void problems.push({ line, message: "This line is not JSON." }); }
      }
      const [question = "", answer = "", file = "", quote = ""] = cells;
      const known = this.files.find(({ name }) => name === file);
      if (!question) return void problems.push({ line, message: "There is no question in this line." });
      if (file && !known) return void problems.push({ line, message: `You have no file called “${file}”.` });
      if (file && !quote) return void problems.push({ line, message: "It names a file and quotes no words of it." });
      if (known && !this.places(known.doc_id, quote).length) return void problems.push({ line, message: `These words are not in “${file}”.` });
      set.questions.push({ id: `${id}-i${++this.n}`, question, answer: answer || null, not_in_files: false, marks: known ? [this.placed({ doc_id: known.doc_id, quote, degree: 3 })] : [] });
      added++;
    });
    if (added) set.rev++;
    return { added, problems };
  }

  // ---- Runs ------------------------------------------------------------------------ //

  /** How many questions get an answer, and how many of these a verdict: `amounts` and `takes` in src/evaluation/runs.py. */
  private costs({ test_set, metrics, judged: most = 0 }: NewRun): Omit<RunCosts, "request_id"> {
    const searches = this.sets.get(test_set)!.questions.length;
    const kinds = METRICS.filter(({ id }) => metrics.includes(id));
    const judged = kinds.some(({ kind }) => kind === "judged") ? Math.min(most, searches) : 0;
    const answers = kinds.some(({ kind }) => kind === "answer") ? searches : judged || (kinds.some(({ kind, needs }) => kind === "cost" && needs.includes("answer")) ? searches : 0);
    const calls = answers + judged;
    const [left, of] = calls ? [this.budget.yours!.measuring!.left, this.budget.yours!.measuring!.of] : [null, null];
    const short = calls - (left ?? calls);
    const days = short > 0 ? Math.ceil(short / of!) + (left ? 1 : 0) : 1;
    const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
    const why = short > 0 ? `This run can take ${many(calls, "call")} to the chat model, and you have ${left} left for measuring today. Every search is measured now. The ${many(answers, "answer")}${judged ? ` with ${many(judged, "verdict")}` : ""} follow as there are calls.${days > 1 ? ` That is spread over ${days} days at least.` : ""}` : null;
    return { searches, answers, judged, calls, seconds: searches * 0.05 + answers * 30 + judged * 60, calls_left: left, calls_a_day: of, days, why };
  }

  private makeRun({ test_set, pipeline, metrics, k = 5, judged = 0 }: { test_set: string; pipeline: string | null; metrics: string[]; k?: number; judged?: number }): string {
    const id = `run-${++this.n}`;
    const { name, questions } = this.whole(test_set) && { ...this.sets.get(test_set)!, questions: this.whole(test_set).questions };
    const saved = this.pipelines.find((one) => one.id === pipeline);
    const size = saved?.pipeline.cutting.size;
    const pieces = [...this.stored.values()].flatMap((stored) => (size && size !== DEFAULTS.cutting.size ? cutAgain(stored, size) : stored));
    this.runs.set(id, {
      metrics, judged, pieces,
      run: {
        entry: { id, made_at: this.now + this.n * 60, state: "going", done: 0, of: questions.length, test_set, test_set_name: name, pipeline_name: saved?.name ?? null, k, averages: {}, metrics, judged, goes_on_at: null, why: null } satisfies RunEntry,
        pipeline: saved?.pipeline ?? DEFAULTS, questions, results: [], texts: {}, texts_left_out: 0,
      },
    });
    return id;
  }

  private measure(id: string, until: number) {
    const { run, metrics, judged, pieces } = this.runs.get(id)!;
    run.results = [...run.results];
    while (run.results.length < Math.min(until, run.questions.length)) run.results.push(this.result(run.questions[run.results.length], run.results.length, { metrics, judged, pieces, k: run.entry.k, sends: run.pipeline.sent.count }));
    const done = run.results.length;
    run.entry = { ...run.entry, done, state: done === run.entry.of ? "done" : "going", goes_on_at: null, why: null, averages: this.averages(run.results, metrics) };
    for (const { found, sent } of run.results) for (const { doc_id, start, end } of [...found, ...sent]) {
      run.texts[`${doc_id}:${start}:${end}`] = { text: pieces.find((one) => one.doc_id === doc_id && one.start === start && one.end === end)?.text ?? null, document_name: this.files.find((file) => file.doc_id === doc_id)?.name ?? null };
    }
  }

  averages = (results: readonly QuestionResult[], metrics: readonly string[]): Record<string, number | null> => Object.fromEntries(metrics.map((id) => {
    const values = results.flatMap(({ scores, problem }) => (problem === null && scores[id] != null ? [scores[id]] : []));
    return [id, values.length ? values.reduce((sum, one) => sum + one, 0) / values.length : null];
  }));

  private result(question: TestQuestion, at: number, { metrics, judged, pieces, k, sends }: { metrics: string[]; judged: number; pieces: Piece[]; k: number; sends: number }): QuestionResult {
    const asked = words(question.question);
    const ranked = pieces.map((piece) => ({ piece, score: [...words(piece.text)].filter((word) => asked.has(word)).length / Math.sqrt(piece.text.length + 200) })).sort((a, b) => b.score - a.score).slice(0, 10).map(({ piece: { text: _, ...stretch } }) => stretch);
    const apart = question.marks.flatMap((mark, n) => (isThere(mark) && !pieces.some((one) => one.doc_id === mark.doc_id && one.start <= mark.start && mark.end <= one.end) ? [n] : []));
    const answered = at < judged || metrics.some((id) => METRICS.find((metric) => metric.id === id)?.kind === "answer");
    const said = answered ? this.answers[question.question] ?? { answer: question.not_in_files ? "Your files do not say." : `${question.answer ?? "It is in the passages"} [1]`, declined: !!question.not_in_files, cited: question.not_in_files ? [] : [1], alike: 0.91 } : null;
    const result: QuestionResult = {
      question_id: question.id, found: ranked, sent: ranked.slice(0, sends), cut_apart: apart, answer: said?.answer ?? null, declined: said ? said.declined ?? false : null, cited: said?.cited ?? [], alike: question.answer ? said?.alike ?? null : null,
      verdict: at < judged ? this.verdicts[question.question] ?? null : null, ms: { searching: 50 + 50 * (at % 3 === 1 ? 1 : 0), ...(said && { writing: 1050 + 150 * (at % 5) }) },
      read: said ? 760 + 35 * (at % 4) : 0, wrote: said ? 60 + 11 * (at % 6) : 0, usd: said ? ((760 + 35 * (at % 4)) * 0.33 + (60 + 11 * (at % 6)) * 0.71) / 1e6 : null, scores: {}, why_none: {}, no_answer: null, no_verdict: null, problem: null,
    };
    result.scores = Object.fromEntries(metrics.map((id) => [id, this.score(id, question, result, k)]));
    result.why_none = Object.fromEntries(metrics.filter((id) => result.scores[id] === null).map((id) => [id, whyNone(id, question, result)]));
    return result;
  }

  private score(id: string, question: TestQuestion, result: QuestionResult, k: number): number | null {
    const needs = METRICS.find((metric) => metric.id === id)?.needs ?? [];
    if (needs.includes("marks") && !question.marks.some(isThere)) return null;
    if (needs.includes("answer") && result.answer === null) return null;
    if (needs.includes("right_answer") && !question.answer) return null;
    if (needs.includes("judge") && !result.verdict) return null;
    if (id === "declined_rightly") return question.not_in_files ? Number(result.declined) : null;
    if (id === "declined_wrongly") return question.not_in_files ? null : Number(result.declined);
    if (id === "citations_present" && result.declined) return null;
    if (id === "exact_match") return 0;
    if (id === "citation_recall" || id === "citation_precision") return result.verdict!.claims.length ? 0.75 : null;
    const value = workedOut(id, { k, questions: [question], results: [result] })?.value;
    // A passage with two marks could gain more than the simple sum allows for.
    return value === undefined || Number.isNaN(value) ? null : METRICS.find((metric) => metric.id === id)!.share ? Math.min(1, value) : value;
  }

  private compare(a: string, b: string): Told {
    const [one, two] = [this.runs.get(a)!, this.runs.get(b)!];
    if (JSON.stringify(one.run.questions) !== JSON.stringify(two.run.questions)) return refused(409, "other_questions", "These two runs were not made with the same test questions, so they cannot be compared. Measure both pipelines on the test set as it is now.");
    const metrics = one.metrics.filter((id) => two.metrics.includes(id)).map((id): ComparedMetric => {
      const pairs = one.run.results.flatMap((result, i) => { const [x, y] = [result.scores[id], two.run.results[i]?.scores[id]]; return x != null && y != null ? [[x, y]] : []; });
      if (!pairs.length) return { id, a: null, b: null, difference: null, low: null, high: null, better: 0, worse: 0, same: 0 };
      const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
      const apart = pairs.map(([x, y]) => y - x);
      const wide = 1.96 * Math.sqrt(mean(apart.map((value) => (value - mean(apart)) ** 2)) / apart.length);
      const less = METRICS.find((metric) => metric.id === id)?.more_is_better === false ? -1 : 1;
      const [better, worse] = [apart.filter((value) => value * less > 1e-9).length, apart.filter((value) => value * less < -1e-9).length];
      return { id, a: mean(pairs.map(([x]) => x)), b: mean(pairs.map(([, y]) => y)), difference: mean(apart), low: mean(apart) - wide, high: mean(apart) + wide, better, worse, same: pairs.length - better - worse };
    });
    return { status: 200, body: { metrics, questions: one.run.results.length, warning: one.run.results.length < 30 ? "This finds large differences only." : null } };
  }
}

/** `_why_none` in src/evaluation/runs.py, with the words of the metrics there. */
function whyNone(id: string, question: TestQuestion, { answer, verdict, declined }: QuestionResult): string {
  const needs = METRICS.find((metric) => metric.id === id)?.needs ?? [];
  if (needs.includes("answer") && answer === null) return "no answer was asked for";
  if (needs.includes("judge") && !verdict) return "not one of the answers that are judged";
  if (needs.includes("marks") && !question.marks.length) return "no marks";
  if (needs.includes("marks") && !question.marks.some(isThere)) return "the marked words are no longer in their file";
  if (needs.includes("right_answer") && !question.answer) return "no right answer";
  if (id === "declined_rightly") return "the files have the answer";
  if (id === "declined_wrongly") return "the files do not have the answer";
  if (id === "citations_present" && declined) return "it says that the files do not have the answer";
  return "no value";
}

/** The same text in pieces of another size, one after the other, cut at white space. */
function cutAgain(stored: readonly Piece[], size: number): Piece[] {
  const pieces: Piece[] = [];
  let until = 0;
  let now: Piece | null = null;
  for (const { doc_id, page, text, start } of stored) {
    let ink = start;
    for (const word of text.split(/(?<=\s)/)) {
      const own = inkOf(word);
      ink += own;
      if (ink <= until) continue;
      if (!now || now.text.length + word.length > size) pieces.push((now = { doc_id, page, text: "", chars: 0, start: ink - own, end: ink }));
      now.text += word;
      Object.assign(now, { chars: now.text.trim().length, end: ink });
      until = ink;
    }
  }
  return pieces.map((piece) => ({ ...piece, text: piece.text.trim() }));
}
