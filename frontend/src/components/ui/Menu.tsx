"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils/cn";
import { Arrow } from "./Arrow";
import { Floating, type Align } from "./Floating";
import { moveTo } from "./keys";
import type { Trigger } from "./Popover";

const MenuContext = React.createContext<() => void>(() => {});

const itemsOf = (menu: HTMLElement | null) => Array.from(menu?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []);

/**
 * A list of places to go, behind one button. Arrow keys, Home and End move through it, typing a letter jumps to
 * the next entry that starts with it, Enter or Space goes there, Escape or Tab leaves. For things to do rather than
 * places to go, put buttons in a `Popover`.
 */
export function Menu({ label, trigger, children, align = "start", className }: {
  label: string;
  trigger: Trigger;
  /** The `MenuItem`s, and nothing else. */
  children: React.ReactNode;
  align?: Align;
  /** Its width on a wide screen, such as "w-72". */
  className?: string;
}) {
  const id = React.useId();
  const menu = React.useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null);
  const [from, setFrom] = React.useState<"first" | "last">("first");
  const typed = React.useRef({ text: "", at: 0 });
  const close = React.useCallback(() => setAnchor(null), []);

  const open = (button: HTMLElement, at: "first" | "last") => {
    setFrom(at);
    setAnchor(button);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = itemsOf(menu.current);
    const now = items.indexOf(document.activeElement as HTMLElement);
    const to = moveTo(e, now, items.length);
    if (to !== null) {
      e.preventDefault();
      items[to]?.focus();
    } else if (e.ctrlKey || e.metaKey || e.altKey) {
      return;
    } else if (e.key === " " || e.key === "Enter") {
      if (now < 0) return;
      e.preventDefault(); // Space does nothing on a link, and would scroll the page
      items[now].click();
    } else if (e.key.length === 1) {
      const text = (e.timeStamp - typed.current.at < 600 ? typed.current.text : "") + e.key.toLowerCase();
      typed.current = { text, at: e.timeStamp };
      const after = text.length > 1 ? now : now + 1; // a second letter may still mean the entry it is on
      [...items.slice(after), ...items.slice(0, after)].find((item) => item.textContent?.trim().toLowerCase().startsWith(text))?.focus();
    }
  };

  return (
    <>
      {React.cloneElement(trigger, {
        "aria-haspopup": "menu",
        "aria-expanded": !!anchor,
        "aria-controls": anchor ? id : undefined,
        onClick: (e) => {
          trigger.props.onClick?.(e);
          if (anchor) close();
          else open(e.currentTarget, "first");
        },
        onKeyDown: (e) => {
          trigger.props.onKeyDown?.(e);
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          open(e.currentTarget, e.key === "ArrowDown" ? "first" : "last");
        },
      })}
      {anchor && (
        <Floating
          id={`${id}-panel`} anchor={anchor} onClose={close} label={label} bare align={align} className={className ?? "w-64"}
          firstFocus={(panel) => itemsOf(panel).at(from === "first" ? 0 : -1)}
        >
          <div ref={menu} id={id} role="menu" aria-label={label} onKeyDown={onKeyDown}>
            <MenuContext.Provider value={close}>{children}</MenuContext.Provider>
          </div>
        </Floating>
      )}
    </>
  );
}

const ITEM = "flex min-h-11 items-center rounded px-3 py-2 font-medium outline-none transition-colors hover:bg-surface-raised focus-visible:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent active:bg-sunken";

/**
 * One place to go. `current`: it is the one on screen. `about` is one line on what is there, under its name and with an arrow
 * beside it: for a menu whose names alone do not say. It describes the entry, which is still called by its name.
 */
export function MenuItem({ href, current, about, children }: { href: string; current?: boolean; about?: string; children: React.ReactNode }) {
  const close = React.useContext(MenuContext);
  const id = React.useId();
  return (
    <Link
      href={href} role="menuitem" tabIndex={-1} aria-current={current ? "page" : undefined} onClick={close}
      aria-labelledby={about ? `${id}-name` : undefined} aria-describedby={about ? `${id}-about` : undefined}
      className={cn(ITEM, about && "flex-col !items-start justify-center group", current && "bg-accent-soft font-semibold text-accent-text")}
    >
      {about ? (
        <>
          <span id={`${id}-name`}>{children}<Arrow /></span>
          <span id={`${id}-about`} className="text-sm font-normal leading-5 text-fg-muted">{about}</span>
        </>
      ) : children}
    </Link>
  );
}
