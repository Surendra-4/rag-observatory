import { cn } from "@/lib/utils/cn";

/**
 * An observatory on an orange tile: the dome stands open towards a star. Its lines lie on whole pixels at 16 px, and
 * app/icon.svg is the same drawing. `compact` leaves only the mark on a phone.
 */
export function Logo({ className, compact }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5 text-[1.375rem] font-extrabold tracking-[-0.02em]", className)}>
      <svg viewBox="0 0 32 32" className="h-9 w-9 shrink-0" aria-hidden="true">
        <rect width="32" height="32" rx="9" fill="rgb(var(--accent))" />
        <path d="M6 16a10 10 0 0 1 20 0z" fill="#fff" />
        <path d="M15.8 16.6 25.4 5.6" stroke="rgb(var(--accent))" strokeWidth="3.2" />
        <path d="M8 17.6h16v6.6a1.8 1.8 0 0 1-1.8 1.8h-3.6v-2.6a2.6 2.6 0 0 0-5.2 0V26H9.8A1.8 1.8 0 0 1 8 24.2z" fill="#fff" />
        <circle cx="25.4" cy="5.8" r="1.9" fill="#FFD2BC" />
      </svg>
      <span className={cn("whitespace-nowrap", compact && "max-sm:sr-only")}>The RAG Observatory</span>
    </span>
  );
}
