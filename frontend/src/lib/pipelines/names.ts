/**
 * What an option or a setting of a pipeline is called: the plain name first, then the usual term. In the Build room it is chosen by
 * that name, and an answer says by the same what it did. Here stand those that both rooms speak of, apart from what Build
 * says besides (./words.ts), so that Ask need not load all of that.
 */
export interface Called { name: string; term: string }

export const NAMES = {
  "cutting.large": { name: "Search small, send large", term: "parent-child retrieval" },
  "copies.exact": { name: "Exact copies", term: "exact de-duplication" },
  "copies.near": { name: "Near copies", term: "near-duplicate detection" },
  "question.route_by_rules": { name: "By rules", term: "query routing" },
  "searching.by_score": { name: "Merge by score", term: "weighted score fusion" },
  "sent.characters": { name: "An amount of text", term: "context budget" },
  "sent.nothing_below": { name: "Nothing below a limit", term: "similarity threshold" },
  "sent.variety": { name: "Not the same thing twice", term: "MMR" },
  "sent.neighbours": { name: "Send the neighbours too", term: "sentence window" },
  "sent.order": { name: "In what order", term: "context ordering" },
} as const satisfies Record<string, Called>;

/** The settings that keep a search to some passages. They have no usual term each: together they are metadata filtering. */
export const ONLY_NAMES = {
  "searching.only.documents": "Only these files",
  "searching.only.kinds": "Only these kinds of file",
  "searching.only.labels": "Only files with these labels",
  "searching.only.added_after": "Only files added after a certain day",
  "searching.only.names_year": "Only passages that name a certain year",
} as const;

/** The ways to work on a question in more than one step, by the pipeline's `steps.mode`, each with what it does in one sentence. */
export const MODES: Readonly<Record<string, Called & { does: string }>> = {
  files_first: { name: "Files first", term: "hierarchical retrieval", does: "Finds the files that fit best, then passages in those alone." },
  names: { name: "Follow the names", term: "graph-assisted retrieval", does: "Also brings in passages that share a rare name with the ones found." },
  look_again: { name: "Look again if it was poor", term: "corrective RAG", does: "If nothing good was found, the question is reworded and searched for once more." },
  step_by_step: { name: "Step by step", term: "multi-hop retrieval", does: "Searches, reads, and searches again for what is still missing." },
  model_decides: { name: "The model decides", term: "agentic RAG", does: "The chat model says what to search for next, or that it has enough." },
};
