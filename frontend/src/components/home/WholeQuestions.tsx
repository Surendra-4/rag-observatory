import { cn } from "@/lib/utils/cn";

/** The questions of the example, each a button with the question as it is asked: what can be asked here without an account. */
export function WholeQuestions<T extends { id: string; question: string }>({ label, questions, chosen, onChoose, className }: {
  label: string;
  questions: readonly T[];
  /** The id of the question that is on show. None, where none of them is. */
  chosen: string;
  onChoose: (question: T) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("flex flex-wrap gap-2", className)}>
      {questions.map((one) => (
        <button
          key={one.id} type="button" aria-pressed={one.id === chosen} onClick={() => onChoose(one)}
          // Smaller on a phone, so that the five leave the answer under them in sight.
          className="chip !whitespace-normal py-2 text-start font-semibold leading-snug max-sm:w-full max-sm:!px-3 max-sm:!py-1.5 max-sm:text-sm"
        >
          {one.question}
        </button>
      ))}
    </div>
  );
}
