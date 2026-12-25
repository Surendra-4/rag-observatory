"use client";

import * as React from "react";
import { Floating, type Align } from "./Floating";

/** A button, or a component that passes on what a button takes. */
export type Trigger = React.ReactElement<React.ButtonHTMLAttributes<HTMLButtonElement>>;

/**
 * More about something, one press away: a panel beside `trigger` on a wide screen, a sheet from the bottom on
 * a phone. Pressing the button again, Escape or a press outside closes it. `children` may be a function that is
 * given `close`, for a panel with a button of its own.
 */
export function Popover({ title, trigger, children, align, className }: {
  title: string;
  trigger: Trigger;
  children: React.ReactNode | ((close: () => void) => React.ReactNode);
  align?: Align;
  /** Its width on a wide screen, such as "w-96". */
  className?: string;
}) {
  const id = React.useId();
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  return (
    <>
      {React.cloneElement(trigger, {
        "aria-haspopup": "dialog",
        "aria-expanded": !!anchor,
        "aria-controls": anchor ? id : undefined,
        onClick: (e) => {
          trigger.props.onClick?.(e);
          setAnchor(anchor ? null : e.currentTarget);
        },
      })}
      {anchor && (
        <Floating id={id} anchor={anchor} onClose={close} label={title} align={align} className={className}>
          {typeof children === "function" ? children(close) : children}
        </Floating>
      )}
    </>
  );
}
