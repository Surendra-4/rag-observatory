import type { PageEvent, PUBLIC_PAGES } from "./usage";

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
