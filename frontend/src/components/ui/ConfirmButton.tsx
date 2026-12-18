"use client";

import * as React from "react";
import { Button } from "./Button";

/** Deleting takes two presses. Moving away puts the button back. */
export function ConfirmButton({ children, confirm, onConfirm, disabled }: { children: string; confirm: string; onConfirm: () => void; disabled?: boolean }) {
  const [armed, setArmed] = React.useState(false);
  return (
    <Button
      size="sm" variant={armed ? "danger" : "ghost"} disabled={disabled} onBlur={() => setArmed(false)}
      onClick={() => { if (armed) onConfirm(); setArmed(!armed); }}
    >
      {armed ? confirm : children}
    </Button>
  );
}
