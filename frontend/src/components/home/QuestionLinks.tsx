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
    <div role="group" aria-label={label} className={cn("flex flex-wrap items-center gap-x-5 text-[0.9375rem]", className)}>
      <span aria-hidden="true" className="text-fg-muted max-sm:w-full">Ask about</span>
      {questions.map((one) => (
        <button
          key={one.id} type="button" aria-pressed={one.id === chosen} aria-label={`${ABOUT[one.id]}: ${one.question}`} title={one.question} onClick={() => onChoose(one)}
          className={cn(
            "group min-h-11 rounded font-semibold transition-colors",
            one.id === chosen ? "text-accent-text" : "hover:text-accent-text",
          )}
        >
          <span className={cn("border-b pb-0.5 transition-colors", one.id === chosen ? "border-accent" : "border-border-strong/50 group-hover:border-accent")}>{ABOUT[one.id]}</span>
        </button>
      ))}
    </div>
  );
}
