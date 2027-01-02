"use client";

import { Button, buttonClass } from "@/components/ui/Button";
import { ArrowRightIcon, ChevronIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/cn";
import { RoomLink, useSignedIn } from "./WayIn";

/** The button that opens the steps behind the answer. */
export interface SeeHow {
  id: string;
  controls: string;
  open: boolean;
  onPress: () => void;
  /** Said when the keyboard or the pointer gets to it, so that the steps are fetched before they are asked for. */
  onReach: () => void;
}

/**
 * What to do once an answer is on the card, in order: see how this answer was made, try another question, ask a file of your own.
 * Without `made` it stands at the end of the steps, which have then been seen.
 */
export function NextSteps({ made, onAnother, className }: { made?: SeeHow; onAnother: () => void; className?: string }) {
  const signedIn = useSignedIn();
  return (
    <div className={className}>
      <ol aria-label="What to do next" className="flex flex-wrap gap-3 max-sm:flex-col [&>li]:flex [&>li>*]:max-sm:w-full">
        {made && (
          <li>
            <Button id={made.id} aria-expanded={made.open} aria-controls={made.controls} onClick={made.onPress} onPointerEnter={made.onReach} onFocus={made.onReach}>
              How this answer was made
              <ChevronIcon className={cn("transition-transform duration-200", made.open && "rotate-180")} />
            </Button>
          </li>
        )}
        <li><Button variant="secondary" onClick={onAnother}>Try another question<ArrowRightIcon /></Button></li>
        <li>
          <RoomLink room={signedIn ? "/ask" : "/files"} className={buttonClass({ variant: "secondary" })}>
            Ask your own file<ArrowRightIcon />
          </RoomLink>
        </li>
      </ol>
      {!signedIn && <p className="mt-3 text-sm text-fg-muted">To ask a question of your own, add a file. That needs an account, which costs nothing.</p>}
    </div>
  );
}
