import * as React from "react";

/**
 * The sign that words lead somewhere, drawn with the pen of the engraving, longer and finer than an icon. It stands next to
 * the words, not at the far end of their line, and moves along when a `group` around it is pointed at.
 */
export const Arrow = () => (
  <svg viewBox="0 0 16 10" aria-hidden="true" className="ml-[0.5625rem] inline-block h-2.5 w-4 fill-none stroke-accent [stroke-width:1.4] transition-transform duration-300 group-hover:translate-x-1 rtl:-scale-x-100 rtl:group-hover:-translate-x-1"><path d="M0 5H14M10 1l4 4-4 4" /></svg>
);

/** Holds a sign after words to the last of them (`.onward` in globals.css), so that it never stands alone on a line. */
export const Held = ({ children }: { children: React.ReactNode }) => <span className="onward">{children}</span>;

/** The arrow after a title. */
export const Onward = () => <Held><Arrow /></Held>;
