import { cn } from "@/lib/utils/cn";

/** A page with its answer marked, on an orange tile. */
export function Logo({ className, compact }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5 text-[1.375rem] font-extrabold tracking-[-0.02em]", className)}>
      <svg viewBox="0 0 32 32" className="h-9 w-9 shrink-0" aria-hidden="true">
        <rect width="32" height="32" rx="9" fill="rgb(var(--accent))" />
        <path d="M9 7.5A2.5 2.5 0 0 1 11.5 5H18l6 6v13.5a2.5 2.5 0 0 1-2.5 2.5h-10A2.5 2.5 0 0 1 9 24.5z" fill="#fff" />
        <rect x="12" y="14" width="9" height="2.6" rx="1.3" fill="#EE5A1F" />
        <rect x="12" y="19" width="6" height="2.2" rx="1.1" fill="#FFD2BC" />
      </svg>
      <span className={cn(compact && "max-sm:sr-only")}>VectorFlow</span>
    </span>
  );
}
