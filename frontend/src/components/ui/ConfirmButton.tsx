"use client";

import * as React from "react";
import { Button } from "./Button";
import { TrashIcon } from "./icons";
import { quietIfPressed } from "./quietFocus";
import { Swap } from "./Swap";
import { useSay } from "./Toast";

/** What a screen reader is told after the first of the two presses. */
export const PRESS_AGAIN = "Press again to confirm.";

/** Deleting takes two presses, and a double click is one. The first is in ink; what it turns into is wine red, with its icon. Moving away, Escape or a few seconds of doubt put the button back. */
export function ConfirmButton({ children, confirm, about, onConfirm, loading, disabled }: {
  children: string;
  /** What the second press says: what it deletes, as in "Delete file". */
  confirm: string;
  /** Which one it deletes, for a list where every row has such a button: screen readers hear it after the words. */
  about?: string;
  onConfirm: () => void;
  /** It is deleting, and keeps the focus: deleting can fail, and then someone tries again from here. */
  loading?: boolean;
  disabled?: boolean;
}) {
  const [armed, setArmed] = React.useState(false);
  const say = useSay();
  React.useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 8000);
    return () => window.clearTimeout(timer);
  }, [armed]);
  return (
    <Button
      size="sm" variant={armed ? "danger" : "warn"} loading={loading} disabled={disabled} onBlur={() => setArmed(false)}
      aria-label={about && `${armed ? confirm : children} ${about}`}
      onKeyDown={(e) => { if (e.key === "Escape" && armed) { e.preventDefault(); setArmed(false); } }}
      onClick={(e) => {
        if (armed && e.detail > 1) return; // the second half of a double click
        if (armed) onConfirm();
        // Safari gives a pressed button no focus. Without it neither a press elsewhere nor Escape would reach an armed one.
        else {
          e.currentTarget.focus({ preventScroll: true });
          quietIfPressed();
          say(PRESS_AGAIN); // not every screen reader tells of a name that changes under the finger
        }
        setArmed(!armed);
      }}
    >
      <Swap show={armed ? "confirm" : "ask"} labels={{ ask: children, confirm: <><TrashIcon />{confirm}</> }} />
    </Button>
  );
}
