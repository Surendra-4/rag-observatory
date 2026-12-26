import type { PageEvent, PUBLIC_PAGES, SENT_WITH_PIPELINES } from "./usage";

/** What the server counts by itself, as it does the work. */
export type ServerEvent = "signed_in" | "file_added" | "file_deleted" | "asked" | "cut_tried" | "setting_changed";

/**
 * Everything that is counted of an account, by the name it has on the server (EVENTS in src/usage.py). `what` is how the
 * Dashboard and the Privacy page call it, `facts` what the Privacy page says is kept beside it.
 */
export const COUNTED: Readonly<Record<PageEvent | ServerEvent, { what: string; facts: string }>> = {
  signed_in: { what: "Sign-ins", facts: "Whether with a password, Google or GitHub." },
  file_added: { what: "Files added", facts: "The type of the file, such as PDF, or text for what you pasted in. If it was sent to the server on its own, also how many passages it added and how long that took. Not its name." },
  file_deleted: { what: "Files deleted", facts: "Only that you deleted one." },
  asked: {
    what: "Questions asked",
    facts: "How it ended (answered, passages only, nothing to read, failed, stopped or cut short), how many passages were found for it, and how long it took. A search with “Passages only” counts as one.",
  },
  steps_opened: { what: "Steps opened", facts: "Whether they were the steps of an answer or of a file." },
  cut_tried: { what: "Other cuts tried", facts: "Only that you tried another way to cut a text." },
  index_built: { what: "Indexes built", facts: "The kind of index, how many passages are in it, and how long building it took." },
  benchmark_run: { what: "Benchmarks run", facts: "How many indexes were measured." },
  stress_run: { what: "Stress tests run", facts: "How many made-up vectors were used." },
  question_tried: { what: "Questions tried on an index", facts: "The kind of index." },
  page_read: {
    what: "Pages opened",
    facts: "Which page: home, How it works, Findings, a post, Privacy, Ask, Files, a file, Indexes, Settings, Account or Dashboard. Not which post, and not which file.",
  },
  setting_changed: { what: "Settings changed", facts: "Whether it was the search or the models. Only the admin can change them." },
};

/** The pages that everyone can read, as the Dashboard calls them. */
export const PUBLIC_PAGE_NAMES: Readonly<Record<(typeof PUBLIC_PAGES)[number], string>> = {
  home: "Home", learn: "How it works", findings: "Findings", post: "Posts of Findings", privacy: "Privacy",
};

/** What the server counts by itself beside that, where it has pipelines. */
export type ServerEventWithPipelines = "pipeline_saved" | "set_made" | "measured";

/**
 * The same for what is counted only on a server with pipelines (WITH_PIPELINES in src/usage.py): `page_read` with the words here
 * in place of its own, the others beside those above.
 */
export const COUNTED_WITH_PIPELINES: Readonly<Record<keyof typeof SENT_WITH_PIPELINES | ServerEventWithPipelines | "page_read", { what: string; facts: string }>> = {
  page_read: {
    what: "Pages opened",
    facts: "Which page: home, How it works, Findings, a post, Privacy, a shared pipeline, Ask, Files, a file, Build, Evaluate, Indexes, Settings, Account or Dashboard. Not which post, not which file, and not which pipeline.",
  },
  pipeline_saved: { what: "Pipelines saved", facts: "Only that you saved or changed one. Not its name, and not what you chose in it." },
  set_made: { what: "Passages made for a pipeline", facts: "How many passages were made, and how long that took." },
  pipeline_exported: { what: "Pipelines taken elsewhere", facts: "Whether as a file, as a link, or as code for LangChain or LlamaIndex. Not what is in it." },
  test_set_made: { what: "Test questions made", facts: "Whether you wrote them by hand, took ones you had asked before, imported them, or had them suggested by the chat model. Not the questions." },
  measured: { what: "Pipelines measured", facts: "Whether the searches or the answers were measured, on how many questions, and how long it took." },
};

/** What the Privacy page lists, on a server with pipelines or without. */
export const countedWith = (pipelines: boolean): Readonly<Record<string, { what: string; facts: string }>> => (pipelines ? { ...COUNTED, ...COUNTED_WITH_PIPELINES } : COUNTED);

/** A page more that everyone can read, on such a server. */
export const PUBLIC_PAGE_NAMES_WITH_PIPELINES = { shared: "Shared pipelines" } as const;
