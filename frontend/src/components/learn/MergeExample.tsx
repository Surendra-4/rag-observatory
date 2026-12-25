import { RankShift } from "@/components/charts/RankShift";
import type { Outcome, Ranking } from "@/components/charts/shifts";
import { STEPS } from "@/lib/learn/steps";
import { termOf } from "@/lib/learn/terms";
import { Captioned } from "./drawings/Picture";

const ranking = (step: "word_search" | "meaning_search" | "merge", said: string, order: Ranking["order"]): Ranking =>
  ({ name: STEPS[step].name, term: termOf(STEPS[step].term).term, said, order });

/** The case the explanation beside it gives, with its 60: fifth in both lists against first in only one. Other passages hold the places between. */
const FROM = [
  ranking("word_search", "in word search", ["B", null, null, null, "A"]),
  ranking("meaning_search", "in meaning search", ["C", null, null, null, "A"]),
] as const;

const PASSAGES = ["A", "B", "C"].map((id) => {
  const under = FROM.map(({ order }) => order.indexOf(id)).filter((i) => i >= 0).map((i) => 60 + i + 1);
  const score = under.reduce((sum, n) => sum + 1 / n, 0);
  return { id, title: `Passage ${id}`, score, detail: `${under.map((n) => `1/${n}`).join(" + ")} = ${score.toFixed(3)}` };
});

const MERGED: Outcome = ranking("merge", "after the merge", [...PASSAGES].sort((a, b) => b.score - a.score).map(({ id }) => id));

/** The merge drawn on three made-up passages. */
export function MergeExample() {
  return (
    <Captioned className="py-3" caption="An example with the default 60: how two made-up lists become one.">
      <RankShift label="How two made-up lists are merged" passages={PASSAGES} from={FROM} to={MERGED} />
    </Captioned>
  );
}
