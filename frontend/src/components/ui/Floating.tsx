"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils/cn";
import { IconButton } from "./IconButton";
import { quietIfPressed } from "./quietFocus";
import { CloseIcon } from "./icons";
import { ToastOutlet } from "./Toast";
import { useBackCloses } from "./useBackCloses";
import { useMedia } from "./useMedia";

export type Align = "start" | "end";

interface FloatingProps {
  id: string;
  /** The button that opened it: the panel sits beside it, and gives it the focus back. */
  anchor: HTMLElement;
  onClose: () => void;
  /** What it is called: for screen readers, and at the top of the sheet on a phone. */
  label: string;
  /** The content names itself, as a menu does: on a wide screen it is then only a box. */
  bare?: boolean;
  /** The edge of the button it lines up with. */
  align?: Align;
  /** What takes the focus when it opens; without it, the panel itself. */
  firstFocus?: (panel: HTMLElement) => HTMLElement | null | undefined;
  className?: string;
  children: React.ReactNode;
}

/**
 * The one way anything floats over the page (Popover, Term and Menu are made of it): beside its button on a
 * wide screen, up from the bottom edge on a phone. Escape or a press outside closes it, on a phone Back too. Render it only while
 * it is open. Inside a side sheet it stays part of that sheet, or the sheet would lock it out.
 */
export function Floating(props: FloatingProps) {
  const phone = useMedia("(max-width: 39.9375rem)");
  return createPortal(phone ? <FromBelow {...props} /> : <Beside {...props} />, props.anchor.closest("dialog") ?? document.body);
}

/** Panels on screen, the newest last. Escape is for the newest, and a press inside it is not outside the ones under it. */
const layers: HTMLElement[] = [];

const giveBack = (anchor: HTMLElement) => {
  anchor.focus({ preventScroll: true });
  quietIfPressed();
};

/** What both forms share: the first focus, Escape, and the focus going back to the button. */
function useLayer(ref: React.RefObject<HTMLElement | null>, { anchor, onClose, firstFocus }: FloatingProps, show: (panel: HTMLElement) => () => void) {
  const close = React.useEffectEvent(onClose);
  const appear = React.useEffectEvent((panel: HTMLElement) => {
    const hide = show(panel);
    (firstFocus?.(panel) ?? panel).focus({ preventScroll: true });
    quietIfPressed();
    return hide;
  });
  React.useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    layers.push(panel);
    const hide = appear(panel);
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || layers.at(-1) !== panel) return;
      e.preventDefault(); // or a sheet this sits in would close as well
      close();
    };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      const at = document.activeElement;
      const held = !at || at === document.body || panel.contains(at);
      hide();
      layers.splice(layers.indexOf(panel), 1);
      if (held) giveBack(anchor);
    };
  }, [ref, anchor]);
}

const GAP = 8;
const EDGE = 12;

/** Under the button, or over it where there is more room; always inside the window. */
function put(panel: HTMLElement, anchor: HTMLElement, align: Align) {
  const a = anchor.getBoundingClientRect();
  const { clientWidth: width, clientHeight: height } = document.documentElement;
  const below = height - a.bottom - GAP - EDGE;
  const above = a.top - GAP - EDGE;
  const over = panel.scrollHeight > below && above > below;
  const fromLeft = (align === "start") !== (getComputedStyle(anchor).direction === "rtl");
  const left = fromLeft ? a.left : a.right - panel.offsetWidth;
  panel.style.maxHeight = `${Math.max(over ? above : below, 160)}px`;
  panel.style.left = `${Math.max(EDGE, Math.min(left, width - panel.offsetWidth - EDGE))}px`;
  panel.style.top = over ? "auto" : `${a.bottom + GAP}px`;
  panel.style.bottom = over ? `${height - a.top + GAP}px` : "auto";
}

function Beside(props: FloatingProps) {
  const { id, anchor, label, bare, align = "start", onClose, className, children } = props;
  const ref = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();
  const close = React.useEffectEvent(onClose);
  useLayer(ref, props, (panel) => {
    panel.showPopover?.(); // the browser's top layer: nothing on the page can cover or crop it
    put(panel, anchor, align);
    return () => panel.hidePopover?.();
  });

  React.useEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const elsewhere = (target: EventTarget | null) =>
      !anchor.contains(target as Node) && !layers.slice(layers.indexOf(panel)).some((layer) => layer.contains(target as Node));

    const follow = () => {
      const { top, bottom } = anchor.getBoundingClientRect();
      if (bottom < 0 || top > document.documentElement.clientHeight) close();
      else put(panel, anchor, align);
    };
    const pressed = (e: PointerEvent) => {
      if (!elsewhere(e.target)) return;
      close();
      // The press moves the focus next. If it lands on nothing, the button takes it back.
      window.setTimeout(() => {
        const now = document.activeElement;
        if (!now || now === document.body || (now as HTMLElement).tabIndex < 0) giveBack(anchor);
      });
    };
    const focused = (e: FocusEvent) => { if (elsewhere(e.target)) close(); };
    // The panel is at the end of the page but belongs beside its button, so Tab goes on from there.
    const tab = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const stops = Array.from(panel.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]"))
        .filter((el) => el.tabIndex >= 0 && !el.matches(":disabled"));
      const last = e.shiftKey ? stops[0] : stops.at(-1);
      const at = document.activeElement;
      if (last && at !== last && !(e.shiftKey && at === panel)) return;
      if (e.shiftKey) e.preventDefault();
      giveBack(anchor);
      close();
    };

    document.addEventListener("scroll", follow, { capture: true, passive: true });
    window.addEventListener("resize", follow);
    document.addEventListener("pointerdown", pressed);
    document.addEventListener("focusin", focused);
    panel.addEventListener("keydown", tab);
    return () => {
      document.removeEventListener("scroll", follow, { capture: true });
      window.removeEventListener("resize", follow);
      document.removeEventListener("pointerdown", pressed);
      document.removeEventListener("focusin", focused);
      panel.removeEventListener("keydown", tab);
    };
  }, [anchor, align]);

  return (
    <div
      ref={ref} id={id} popover="manual" role={bare ? undefined : "dialog"} aria-labelledby={bare ? undefined : titleId} tabIndex={-1}
      // What is pressed in here is no business of the row or the form the button sits in.
      onClick={(e) => e.stopPropagation()}
      className={cn("floating on-card fixed inset-auto z-50 m-0 overflow-y-auto overscroll-contain rounded-card border border-border bg-surface text-start text-base font-normal text-fg shadow-float outline-none", bare ? "p-1.5" : "p-5", "max-w-[calc(100vw-1.5rem)]", className ?? "w-[22rem]")}
    >
      {!bare && <h2 id={titleId} className="mb-1.5 font-display text-xl leading-snug">{label}</h2>}
      {children}
    </div>
  );
}

function FromBelow(props: FloatingProps) {
  const { id, label, bare, onClose, children } = props;
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  useLayer(ref, props, () => {
    const dialog = ref.current;
    dialog?.showModal?.();
    return () => dialog?.close?.();
  });
  useBackCloses(true, onClose);
  return (
    <dialog
      ref={ref} id={id} aria-labelledby={titleId} tabIndex={-1}
      // Some phones close it themselves at their "back". React passes on that of a panel opened from this one too.
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}
      className="from-below on-card m-0 mt-auto max-h-[85dvh] w-full max-w-none overflow-y-auto overscroll-contain rounded-t-panel bg-surface p-0 text-start text-base font-normal text-fg shadow-float outline-none"
    >
      <div className={cn("pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3", bare ? "px-2" : "px-5")}>
        <div className={cn("mb-1 flex items-center justify-between gap-4", bare && "px-3")}>
          <h2 id={titleId} className="font-display text-2xl leading-snug">{label}</h2>
          <IconButton label="Close" onClick={onClose} className="-me-2"><CloseIcon /></IconButton>
        </div>
        {children}
      </div>
      {/* Over the sheet, which leaves that much of the screen free however long it is. */}
      <ToastOutlet className="fixed inset-x-0 top-[max(1rem,env(safe-area-inset-top))] px-4" />
    </dialog>
  );
}
