import * as React from "react";
import { cn } from "@/lib/utils/cn";

const VARIANTS = {
  /** Black: every action except asking. */
  primary: "bg-ink text-ink-fg hover:opacity-90",
  /** Orange: asking. Only at the large size, where white text on it is readable. */
  ask: "bg-accent text-accent-fg hover:bg-accent-strong",
  secondary: "border border-border-strong bg-surface text-fg hover:border-fg hover:bg-surface-raised",
  ghost: "text-fg hover:bg-sunken",
  /** Opens a confirmation; `danger` is the confirmation itself. */
  warn: "border border-border-strong bg-surface text-danger hover:border-danger",
  danger: "bg-danger text-white hover:opacity-90 dark:text-bg",
} as const;

const SIZES = { sm: "min-h-9 px-4 text-sm", md: "min-h-11 px-5 text-base", lg: "min-h-[3.25rem] px-6 text-[1.1875rem]" } as const;

type Look = { variant?: keyof typeof VARIANTS; size?: keyof typeof SIZES };

/** For links that act as buttons. */
export function buttonClass({ variant = "primary", size = "md" }: Look = {}, className?: string): string {
  return cn(
    "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full font-bold transition-[background-color,border-color,opacity] duration-150",
    "disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-fg-muted disabled:hover:opacity-100",
    VARIANTS[variant], SIZES[size], className,
  );
}

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, Look {
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, loading, disabled, children, type = "button", ...rest }, ref,
) {
  return (
    <button ref={ref} type={type} disabled={disabled || loading} aria-busy={loading || undefined} className={buttonClass({ variant, size }, className)} {...rest}>
      {loading && <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent" />}
      {children}
    </button>
  );
});
