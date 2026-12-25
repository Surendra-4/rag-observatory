import { cn } from "@/lib/utils/cn";

/** The site's own rule, a thick line over a fine one: under the header, and once more where a page opens its main list. */
export function DoubleRule({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("h-1.5 border-b border-t-[3px] border-accent", className)} />;
}
