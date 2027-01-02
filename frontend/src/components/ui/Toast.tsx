"use client";

import * as React from "react";
import { CheckIcon, CloseIcon, ProblemIcon } from "./icons";
import { cn } from "@/lib/utils/cn";

interface Toast {
  id: number;
  text: string;
  /** `heard`: only for a screen reader, of something that is plain to see. */
  tone: "done" | "problem" | "heard";
  /** The outlet it is shown in, `PAGE` or that of a dialog. */
  outlet: string;
}

const PAGE = "page";

const ToastContext = React.createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});

/** What the outlets share. Null where there is no `ToastProvider`, and then nothing is shown. */
const OutletContext = React.createContext<{
  toasts: readonly Toast[];
  dismiss: (id: number) => void;
  /** Messages go to the outlet opened last. Returns what closes it. */
  open: (outlet: string) => () => void;
} | null>(null);

/** Short confirmations ("Saved", "Index built") that go away on their own. They rise above the uploads dock while it shows (it sets --uploads-dock to its height). */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = React.useState<readonly Toast[]>([]);
  const outlets = React.useRef([PAGE]);
  const dismiss = React.useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);
  const show = React.useCallback((text: string, tone: Toast["tone"] = "done") => {
    const outlet = outlets.current.at(-1) ?? PAGE;
    // Three at most of each kind: words for a screen reader alone push out no message that is in sight.
    setToasts((all) => {
      const alike = all.filter((t) => (t.tone === "heard") === (tone === "heard"));
      const drop = alike.length > 2 ? alike[0].id : undefined;
      return [...all.filter((t) => t.id !== drop), { id: Date.now() + Math.random(), text, tone, outlet }];
    });
  }, []);
  const open = React.useCallback((outlet: string) => {
    outlets.current = [...outlets.current, outlet];
    return () => {
      outlets.current = outlets.current.filter((other) => other !== outlet);
      const next = outlets.current.at(-1) ?? PAGE;
      // What it still showed goes on in the one under it.
      setToasts((all) => all.map((t) => (t.outlet === outlet ? { ...t, outlet: next } : t)));
    };
  }, []);
  const shared = React.useMemo(() => ({ toasts, dismiss, open }), [toasts, dismiss, open]);
  return (
    <ToastContext.Provider value={show}>
      <OutletContext.Provider value={shared}>
        {children}
        <Messages outlet={PAGE} clear className="fixed inset-x-0 bottom-[calc(1.5rem_+_var(--uploads-dock,0px))] z-50 px-4 sm:px-8" />
      </OutletContext.Provider>
    </ToastContext.Provider>
  );
}

/**
 * For a modal dialog: where it shows the messages that come while it is open. It locks out everything outside it, the
 * messages of the page included. `className` says where in the dialog they lie.
 */
export function ToastOutlet({ className }: { className: string }) {
  const outlet = React.useId();
  const open = React.useContext(OutletContext)?.open;
  React.useLayoutEffect(() => open?.(outlet), [open, outlet]);
  return <Messages outlet={outlet} className={className} />;
}

/** The messages of one outlet. It is there before the first one comes, or a screen reader would not announce that. */
function Messages({ outlet, clear, className }: { outlet: string; /** Keeps them off what can be pressed. */ clear?: boolean; className: string }) {
  const shared = React.useContext(OutletContext);
  const list = React.useRef<HTMLDivElement>(null);
  const toasts = shared?.toasts.filter((t) => t.outlet === outlet) ?? [];
  const newest = toasts.at(-1)?.id;
  React.useLayoutEffect(() => {
    // Not from under a pointer: someone is about to press or read one of them.
    if (clear && newest !== undefined && list.current && !list.current.matches(":hover")) keepClear(list.current);
  }, [clear, newest]);
  if (!shared) return null;
  return (
    <div
      ref={list} role="status" aria-live="polite" data-place="center"
      className={cn("pointer-events-none flex flex-col items-center gap-2 data-[place=end]:items-end data-[place=start]:items-start", className)}
    >
      {toasts.map((t) => (t.tone === "heard" ? <Heard key={t.id} toast={t} onDismiss={shared.dismiss} /> : <Message key={t.id} toast={t} onDismiss={shared.dismiss} />))}
    </div>
  );
}

const PLACES = ["center", "start", "end"] as const;
const TO_PRESS = "a[href], summary, button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)";
/** Room to spare around a message, which also comes up from a little below its place. */
const AROUND = 8;

/**
 * Puts the messages where they cover the least of what can be pressed, in the middle if they can lie there. Someone who has
 * just built an index is about to press the button beside it, and a message about the first may not lie on the second.
 */
function keepClear(list: HTMLElement) {
  const others = [...document.querySelectorAll(TO_PRESS)].filter((element) => !list.contains(element)).map((element) => element.getBoundingClientRect());
  const covered = PLACES.map((place) => {
    list.dataset.place = place;
    const messages = [...list.children].filter((element) => !element.classList.contains("sr-only")).map((element) => element.getBoundingClientRect());
    return others.filter((other) => messages.some((message) => (
      other.width > 0 && other.right > message.left - AROUND && other.left < message.right + AROUND
      && other.bottom > message.top - AROUND && other.top < message.bottom + AROUND
    ))).length;
  });
  list.dataset.place = PLACES[covered.indexOf(Math.min(...covered))];
}

function Heard({ toast: { id, text }, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  React.useEffect(() => {
    const timer = window.setTimeout(() => onDismiss(id), 4000);
    return () => window.clearTimeout(timer);
  }, [id, onDismiss]);
  return <p className="sr-only">{text}</p>;
}

/** Stays while it is pointed at or holds the focus, so it can be read to the end. */
function Message({ toast: { id, text, tone }, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const [held, setHeld] = React.useState(false);
  React.useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => onDismiss(id), tone === "problem" ? 8000 : 4000);
    return () => window.clearTimeout(timer);
  }, [held, id, tone, onDismiss]);
  return (
    <div
      onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}
      className="rise pointer-events-auto flex max-w-[34rem] items-center gap-3 rounded-card border border-border bg-surface py-1.5 pe-1.5 ps-4 font-medium text-fg shadow-float"
    >
      <span aria-hidden="true" className={cn("grid h-6 shrink-0 place-items-center text-xl", tone === "done" ? "text-success" : "text-danger")}>
        {tone === "done" ? <CheckIcon /> : <ProblemIcon />}
      </span>
      <span className="min-w-0 break-words py-1">{text}</span>
      <button type="button" aria-label="Dismiss" onClick={() => onDismiss(id)} className="grid h-10 w-10 shrink-0 place-items-center rounded text-fg-muted transition-colors hover:bg-fg/[0.06] hover:text-fg"><CloseIcon /></button>
    </div>
  );
}

export const useToast = () => React.useContext(ToastContext);

/** Says something to a screen reader alone: where what a press did is plain to see and its name does not tell it. */
export function useSay(): (text: string) => void {
  const show = React.useContext(ToastContext);
  return React.useCallback((text: string) => show(text, "heard"), [show]);
}
