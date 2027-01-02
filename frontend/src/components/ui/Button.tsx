import * as React from "react";
import { cn } from "@/lib/utils/cn";

/** Coral: the one thing a page, or an open sheet, is for. */
const MAIN = "border-transparent bg-accent text-accent-fg hover:bg-accent-strong active:bg-accent-strong";
const OUTLINED = "border-border-strong bg-surface text-fg hover:border-fg hover:bg-surface-raised active:bg-sunken";

// Every one has a border, seen or not: high contrast mode draws it, and takes the fill away.
const VARIANTS = {
  /** The main action. One in sight, and everything beside it is outlined or plain. */
  primary: MAIN,
  /** Asking a question: the same look, under the name it has where questions are asked. */
  ask: MAIN,
  secondary: OUTLINED,
  /** The quietest: a faint border and no fill. It still says at rest that it can be pressed. */
  ghost: "border-border-strong/40 text-fg hover:border-fg hover:bg-fg/[0.06] active:bg-fg/[0.12]",
  /** Opens a confirmation. In ink like any other: wine red says that something is wrong or about to be destroyed, and nothing is yet. */
  warn: OUTLINED,
  /** The confirmation itself, the press that destroys: with an icon, and words that say what goes. */
  danger: "border-transparent bg-danger text-danger-fg hover:opacity-90 active:opacity-80",
} as const;

const SIZES = {
  // Short, but a thumb still finds it: the space above and below answers too.
  sm: "relative min-h-9 px-4 text-sm before:absolute before:inset-x-0 before:-inset-y-1",
  md: "min-h-11 px-5 text-base",
  lg: "min-h-[3.375rem] px-7 text-[1.0625rem]",
} as const;

type Look = { variant?: keyof typeof VARIANTS; size?: keyof typeof SIZES };

/** For links that act as buttons. */
export function buttonClass({ variant = "primary", size = "md" }: Look = {}, className?: string): string {
  return cn(
    "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded border font-semibold transition-[background-color,border-color,opacity] duration-150",
    "disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-fg-muted disabled:opacity-100",
    VARIANTS[variant], SIZES[size], className,
  );
}

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, Look {
  /** It is at work: it keeps its width, its name and the focus, and does nothing when it is pressed. */
  loading?: boolean;
}

/** The label is only unseen: it keeps its room and its name. */
const AT_WORK = "relative !cursor-progress !border-transparent !bg-sunken !text-transparent !opacity-100 [&>:not(:last-child)]:opacity-0";

/** Whoever presses again was heard the first time. Neither its form nor the row it sits in gets to know. */
const ignore = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); };

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, loading, disabled, onClick, children, type = "button", ...rest }, ref,
) {
  return (
    <button
      // `disabled` would take the focus away, and the keyboard would start again at the top of the page. So at work it is
      // not, even where the page turns off all of its buttons.
      ref={ref} type={type} disabled={disabled && !loading} aria-disabled={loading || undefined} aria-busy={loading || undefined}
      onClick={loading ? ignore : onClick} className={buttonClass({ variant, size }, cn(loading && AT_WORK, className))} {...rest}
    >
      {children}
      {loading && <span aria-hidden="true" className="absolute h-4 w-4 animate-spin rounded-full border-2 border-fg-muted border-r-transparent" />}
    </button>
  );
});
