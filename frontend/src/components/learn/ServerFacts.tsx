import { MinusIcon } from "@/components/ui/icons";
import { Facts } from "@/components/ui/Section";
import type { SetupStep, StudySetup } from "@/lib/api/study";
import type { UseSetup } from "@/lib/hooks/useSetup";
import { inARow } from "@/lib/lab/words";
import { GLOSSARY, type GlossaryId } from "@/lib/learn/glossary";
import type { StepId } from "@/lib/learn/steps";
import { formatBytes, formatNumber, modelName, plural } from "@/lib/utils/format";
import { LABEL } from "./Part";
import { useVisitor } from "./useVisitor";

/** `noDefault`: it depends on the machine the server runs on, so there is nothing to say of it to someone who has no server yet. */
type Fact = [label: string, value: (setup: StudySetup) => string, noDefault?: true];

const limit = (passages: number | null) => (passages === null ? "no limit" : formatNumber(passages));

/** The ways to reword a question, by the names the server has for them. A new one there has to come here too: a test holds the two equal. */
export type RewordingMethod = "multi_query" | "hyde";
const REWORDINGS: Record<RewordingMethod, { id: GlossaryId; adds: string }> = {
  multi_query: { id: "multi-query", adds: "other wordings" },
  hyde: { id: "hyde", adds: "imagined answers" },
};
const rewordingOf = (method: string) => (Object.hasOwn(REWORDINGS, method) ? REWORDINGS[method as RewordingMethod] : null);
const NOT_KNOWN = "way of rewording this page does not know yet";

/** One of them by its plain name. A server newer than this page may use one that has none here. */
export const rewordingName = (method: string): string => {
  const known = rewordingOf(method);
  return known ? GLOSSARY[known.id].name : `A ${NOT_KNOWN}`;
};
/** What they search for beside the question, inside a sentence: "other wordings and imagined answers". */
export const rewordingsAdd = (methods: readonly string[]): string => inARow(methods.map((method) => rewordingOf(method)?.adds ?? `a ${NOT_KNOWN}`));

const VECTOR_MODEL: Fact = ["Model", ({ embedding }) => modelName(embedding.model)];
const CHAT_MODEL: Fact = ["Chat model", ({ chat_model }) => (chat_model ? modelName(chat_model.model) : "none")];
const HANDED_ON: Fact = ["Passages it hands on", ({ search }) => formatNumber(search.passages_fetched)];
const SENT_ON: Fact = ["Passages kept", ({ search }) => formatNumber(search.passages_sent)];

/** What each step works with here. A step that no setting of the server steers has none. */
const FACTS: Partial<Record<StepId, readonly Fact[]>> = {
  read: [
    ["Largest file", ({ limits }) => formatBytes(limits.largest_file_bytes)],
    ["Text in image files", ({ left_out }) => (left_out.some(({ step }) => step === "text_in_pictures") ? "not read" : "read"), true],
  ],
  cut: [["Passage size", ({ cut }) => plural(cut.chunk_size, "character")], ["Overlap", ({ cut }) => plural(cut.overlap, "character")]],
  embed: [VECTOR_MODEL, ["Numbers per vector", ({ embedding }) => formatNumber(embedding.dimension)], ["Scaled to length 1", ({ embedding }) => (embedding.normalized ? "yes" : "no")]],
  store: [["Passages per person", ({ limits }) => limit(limits.passages_per_account)], ["Passages in all", ({ limits }) => limit(limits.passages_in_all)]],
  restated: [CHAT_MODEL],
  reworded: [CHAT_MODEL, ["It adds", ({ search }) => rewordingsAdd(search.question_rewriting.methods)]],
  question_vector: [VECTOR_MODEL],
  meaning_search: [HANDED_ON],
  word_search: [HANDED_ON],
  merge: [["Merging constant", ({ search }) => formatNumber(search.merge_constant)]],
  second_reading: [["Model", ({ search }) => modelName(search.second_reading.model)]],
  sent_on: [SENT_ON],
  prompt: [["Passages in it", SENT_ON[1]]],
  answer: [CHAT_MODEL, ["Provider", ({ chat_model }) => chat_model?.provider_label ?? "none"]],
};

/** What the setup calls a step that is left out. Without a chat model there is no answer, and nothing that prepares one. */
const LEFT_OUT: Partial<Record<StepId, SetupStep>> = {
  restated: "answer", reworded: "question_rewriting", second_reading: "second_reading", prompt: "answer", answer: "answer",
};

const whyLeftOut = (setup: StudySetup | null, step: SetupStep | undefined) => setup?.left_out.find((one) => one.step === step)?.why;

/**
 * A step in the numbers of the reader's own server, or why it does not happen there. The rows are in place before their
 * numbers are. If those cannot be had there is nothing: the page says so once, for all steps. Someone without an account
 * has no server to speak of, and reads what a new one does.
 */
export function ServerFacts({ id, server: { setup, loading } }: { id: StepId; server: UseSetup }) {
  const visitor = useVisitor();
  const facts = FACTS[id]?.filter(([, , noDefault]) => !(visitor && noDefault));
  if (!facts || (!setup && !loading)) return null;
  const why = whyLeftOut(setup, LEFT_OUT[id]);
  const note = id === "read" ? whyLeftOut(setup, "text_in_pictures") : undefined;
  return (
    <div>
      <p className={LABEL}>{visitor ? "By default" : "On this server"}</p>
      {why ? (
        <p className="mt-1.5 border-t border-accent pt-2 text-fg-muted">
          <span className="flex items-center gap-1.5 font-semibold text-fg"><MinusIcon />Left out</span>
          {why}
        </p>
      ) : (
        <Facts className="mt-1.5 border-b border-t border-b-border border-t-accent [&>div]:!py-1.5" rows={facts.map(([label, value]) => [label, setup ? value(setup) : <span key="waiting" className="waiting inline-block h-3 w-16" />])} />
      )}
      {note && <p className="mt-2 text-fg-muted">{note}</p>}
    </div>
  );
}

/** For the kinds of index: the admin's own ones, which some servers cannot keep. */
export const whyNoServerIndexes = (setup: StudySetup | null) => whyLeftOut(setup, "server_indexes");
