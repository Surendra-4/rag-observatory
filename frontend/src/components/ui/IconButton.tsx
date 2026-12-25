import * as React from "react";
import { cn } from "@/lib/utils/cn";

/** A button that is only a picture, so it always has a name. Large enough for a thumb on a phone. */
export const IconButton = React.forwardRef<HTMLButtonElement, Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & { label: string }>(
  function IconButton({ label, className, type = "button", ...rest }, ref) {
    return (
      <button
        ref={ref} type={type} aria-label={label} title={label}
        className={cn("grid h-11 w-11 shrink-0 place-items-center rounded transition-colors hover:bg-fg/[0.06] active:bg-fg/[0.12] disabled:cursor-not-allowed disabled:opacity-40 sm:h-10 sm:w-10", className)}
        {...rest}
      />
    );
  },
);
