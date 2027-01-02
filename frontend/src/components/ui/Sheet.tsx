"use client";

import * as React from "react";
import { IconButton } from "./IconButton";
import { CloseIcon } from "./icons";
import { quietIfPressed } from "./quietFocus";
import { ToastOutlet } from "./Toast";
import { useBackCloses } from "./useBackCloses";

/**
 * A panel that slides in from the side for a task with several steps. It is a
 * real modal dialog, so focus stays inside, and Escape or Back closes it.
 */
export function Sheet({ open, onClose, title, description, children, footer }: {
  open: boolean; onClose: () => void; title: string; description?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  // A press that starts inside and ends outside is someone selecting text, not leaving.
  const pressedOutside = React.useRef(false);
  React.useEffect(() => {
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
      ref={ref} aria-labelledby={titleId}
      onClose={(e) => { if (e.target === e.currentTarget) onClose(); }} // React passes on that of a dialog inside it too
      onPointerDown={(e) => { pressedOutside.current = e.target === ref.current; }}
      onClick={(e) => { if (e.target === ref.current && pressedOutside.current) onClose(); }}
      // The margins hold against a parent that spaces its children (space-y-*): a sheet is not one of them.
      className="from-side on-card !m-0 !ms-auto h-dvh max-h-dvh w-full max-w-[36rem] bg-transparent p-0 open:flex sm:p-3"
    >
      <div className="flex w-full flex-col overflow-hidden bg-surface text-fg shadow-float sm:rounded-card">
        <div className="flex items-start justify-between gap-4 border-b border-border py-4 pe-3 ps-6">
          <div className="min-w-0 py-1">
            <h2 id={titleId} className="break-words font-display text-[1.75rem] leading-tight">{title}</h2>
            {description && <p className="mt-1 text-fg-muted">{description}</p>}
          </div>
          <IconButton label="Close" onClick={onClose}><CloseIcon /></IconButton>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-6 py-6">{children}</div>
        <div className="relative">
          {/* Over the end of the content, so that the buttons below it stay free. */}
          {open && <ToastOutlet className="absolute inset-x-0 bottom-full px-4 pb-[max(1rem,env(safe-area-inset-bottom))]" />}
          {footer && <div className="border-t border-border px-6 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4">{footer}</div>}
        </div>
      </div>
    </dialog>
  );
}
