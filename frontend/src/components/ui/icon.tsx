import * as React from "react";
import { cn } from "@/lib/utils/cn";

type IconProps = React.SVGProps<SVGSVGElement>;

/** Makes a stroke icon on a 24px grid, sized by the surrounding text. */
export function icon(paths: React.ReactNode, look?: string) {
  return function Icon({ className, ...rest }: IconProps) {
    return (
      <svg
        viewBox="0 0 24 24" width="1.15em" height="1.15em" fill="none" stroke="currentColor"
        strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
        className={cn("shrink-0", look, className)} {...rest}
      >
        {paths}
      </svg>
    );
  };
}
