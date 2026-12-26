import { chapterWith } from "@/lib/learn/addresses";
import { STEPS, type StepId } from "@/lib/learn/steps";
import { stepAnchor } from "./anchors";
import { Chapter } from "./Chapter";
import { Moved } from "./Moved";

/** One half of the pipeline, step by step: what each does, and the way to the chapter that tells it. */
export function Steps({ section, line, steps }: { section: "file" | "question"; line?: string; steps: readonly StepId[] }) {
  return (
    <Chapter id={section} line={line}>
      <ol>{steps.map((id, i) => <Moved key={id} anchor={stepAnchor(id)} n={i + 1} name={STEPS[id].name} lead={STEPS[id].what} chapter={chapterWith(stepAnchor(id))!} />)}</ol>
    </Chapter>
  );
}
