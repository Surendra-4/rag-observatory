import { cn } from "@/lib/utils/cn";

/** What each question of the example is about. In full it stands on the card, or above the map. */
const ABOUT: Readonly<Record<string, string>> = { food: "Food", sleep: "Sleep", voyager: "Voyager", water: "Water", "milky-way": "Stars" };

/** The questions of the example to choose from, each by the word for what it is about. All five fit in a line on a phone. */
export function QuestionLinks<T extends { id: string; question: string }>({ label, questions, chosen, onChoose, className }: {
  label: string;
  questions: readonly T[];
  /** The id of the question that is on show. */
  chosen: string;
  onChoose: (question: T) => void;
  className?: string;
}) {
  return (
    // The site's chip for an example question: a border says that it can be pressed, and the chosen one is filled.
    <div role="group" aria-label={label} className={cn("flex flex-wrap items-center gap-2 text-[0.9375rem]", className)}>
      <span aria-hidden="true" className="me-1 text-fg-muted max-sm:w-full">Ask about</span>
      {questions.map((one) => (
        <button
          key={one.id} type="button" aria-pressed={one.id === chosen} aria-label={`${ABOUT[one.id]}: ${one.question}`} title={one.question} onClick={() => onChoose(one)}
          className="chip !px-3 font-semibold"
        >
          {ABOUT[one.id]}
        </button>
      ))}
    </div>
  );
}
