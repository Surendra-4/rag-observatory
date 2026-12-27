import { cn } from "@/lib/utils/cn";

/** The observatory as a crest: its dome stands open towards a star. In the dark the paper shows through it. app/icon.svg is the same drawing in the light colours, and the star is large enough to be one at 16 pixels. */
export function Crest({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 34 40" className={cn("h-[1.82em] w-[1.545em] shrink-0", className)} aria-hidden="true">
      <path d="M1 1H33V21C33 30 26 35.5 17 39 8 35.5 1 30 1 21Z" fill="rgb(var(--accent))" />
      <path d="M6.6 23.2A10.4 10.4 0 0 1 11.2 14.6L16.2 23.2ZM15 12.9A10.4 10.4 0 0 1 27.4 23.2H20.9Z" fill="rgb(var(--accent-fg))" />
      <path d="M6.6 25.4H27.4V27.4H6.6Z" fill="rgb(var(--accent-fg))" />
      <path d="M10.6 3.6l1.5 3.5 3.5 1.5-3.5 1.5-1.5 3.5-1.5-3.5-3.5-1.5 3.5-1.5z" fill="rgb(var(--marker))" />
    </svg>
  );
}

/** The crest and the name. `size` is that of the name, as a class: the crest goes by it. `name` is a class for the name alone. */
export function Logo({ size = "text-[1.375rem]", className, name }: { size?: string; className?: string; name?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-[0.59em] whitespace-nowrap font-display leading-none tracking-[-0.005em]", size, className)}>
      <Crest />
      {/* Where letters are set wider than ours the name gives way, and not what stands at the other end of the header. */}
      <span className={cn("min-w-0 overflow-x-clip text-ellipsis", name)}>The RAG Observatory</span>
    </span>
  );
}
