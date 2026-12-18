"use client";

import * as React from "react";
import { CloseIcon } from "./icons";

/**
 * A panel that slides in from the right for a task with several steps. It is a
 * real modal dialog, so focus stays inside and Escape closes it.
 */
export function Sheet({ open, onClose, title, description, children, footer }: {
  open: boolean; onClose: () => void; title: string; description?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDialogElement>(null);
  React.useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal?.();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref} onClose={onClose} onCancel={onClose} aria-labelledby="sheet-title"
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className="m-0 ml-auto h-dvh max-h-dvh w-full max-w-[36rem] bg-transparent p-0 backdrop:bg-black/40 open:flex sm:p-3"
    >
      <div className="flex w-full flex-col overflow-hidden bg-surface text-fg shadow-float sm:rounded-panel">
        <div className="flex items-start justify-between gap-4 border-b border-border px-6 py-5">
          <div>
            <h2 id="sheet-title" className="text-xl font-extrabold">{title}</h2>
            {description && <p className="mt-0.5 text-fg-muted">{description}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-sunken"><CloseIcon /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-6">{children}</div>
        {footer && <div className="border-t border-border px-6 py-4">{footer}</div>}
      </div>
    </dialog>
  );
}
