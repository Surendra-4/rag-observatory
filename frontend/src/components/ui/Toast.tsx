"use client";

import * as React from "react";
import { CheckIcon, CloseIcon } from "./icons";
import { cn } from "@/lib/utils/cn";

interface Toast {
  id: number;
  text: string;
  tone: "done" | "problem";
}

const ToastContext = React.createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});

/** Short confirmations ("Saved", "Index built") that fade away on their own. They rise above the uploads dock while it shows (it sets --uploads-dock to its height). */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = React.useState<Toast[]>([]);
  const dismiss = (id: number) => setToasts((all) => all.filter((t) => t.id !== id));
  const show = React.useCallback((text: string, tone: Toast["tone"] = "done") => {
    const id = Date.now() + Math.random();
    setToasts((all) => [...all.slice(-2), { id, text, tone }]);
    window.setTimeout(() => dismiss(id), tone === "problem" ? 8000 : 4000);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[calc(1.5rem_+_var(--uploads-dock,0px))] z-50 flex flex-col items-center gap-2 px-4">
        {toasts.map((t) => (
          <div key={t.id} className="rise pointer-events-auto flex items-center gap-3 rounded-full bg-ink py-2.5 pl-4 pr-2 font-semibold text-ink-fg shadow-float">
            <span className={cn("grid h-6 w-6 place-items-center rounded-full", t.tone === "done" ? "bg-[#1E9E6A] text-white" : "bg-danger text-white")}>
              {t.tone === "done" ? <CheckIcon /> : "!"}
            </span>
            {t.text}
            <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)} className="grid h-8 w-8 place-items-center rounded-full opacity-70 hover:opacity-100"><CloseIcon /></button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => React.useContext(ToastContext);
