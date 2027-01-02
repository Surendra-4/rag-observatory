"use client";

import * as React from "react";
import { quietIfPressed } from "@/components/ui/quietFocus";
import { ToastOutlet } from "@/components/ui/Toast";
import { useBackCloses } from "@/components/ui/useBackCloses";
import { cn } from "@/lib/utils/cn";

/**
 * A side column where the window has no room for it: it slides in over the conversation. It is a real modal dialog, so the
 * keyboard stays inside, and Escape, Back or a press outside closes it. What it holds is made when it is first opened, and
 * stays as it was left.
 */
export function Drawer({ open, onClose, from, label, className, children }: {
  open: boolean;
  onClose: () => void;
  from: "start" | "end";
  label: string;
  className: string;
  children: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const [made, setMade] = React.useState(open);
  if (open && !made) setMade(true);
  // Before the press that closed it is over: whoever closes it may want to put the focus somewhere.
  React.useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal?.();
      quietIfPressed();
    }
    if (!open && dialog.open) {
      dialog.close(); // which hands the focus back
      quietIfPressed();
    }
  }, [open]);
  useBackCloses(open, onClose);
  return (
    <dialog
      ref={ref} aria-label={label} data-from={from} className={cn("ask-drawer w-full bg-bg p-0 text-fg shadow-float", className)}
      onClose={(e) => { if (e.target === e.currentTarget) onClose(); }} // React passes on that of a dialog inside it too
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="relative flex min-h-0 w-full flex-col">
        {(open || made) && children}
        {open && <ToastOutlet className="absolute inset-x-0 bottom-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]" />}
      </div>
    </dialog>
  );
}
