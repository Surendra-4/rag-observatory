import { ProblemIcon } from "@/components/ui/icons";
import type { roomFor } from "@/lib/ask/question";
import { cn } from "@/lib/utils/cn";

/** Under a box for a question that is not in a `Field`: how much of it is taken, once the end is near, and why it is not sent. */
export function Length({ id, count, refusal, className }: ReturnType<typeof roomFor> & { id: string; className?: string }) {
  if (!count) return null;
  return (
    <div id={id} className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-1 text-sm", className)}>
      {refusal && <p role="alert" className="flex gap-1.5 font-medium text-danger"><ProblemIcon className="mt-0.5" /><span className="min-w-0">{refusal}</span></p>}
      <p className="ms-auto tabular-nums text-fg-muted">{count}</p>
    </div>
  );
}
