import Link from "next/link";
import { Logo } from "@/components/brand/Logo";
import { ThemeToggle } from "@/components/layout/ThemeToggle";

export const REPO = "https://github.com/Surendra-4/rag-observatory";

/** The foot of the public pages: what is kept about you, the code, and the theme. */
export function SiteFooter() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-[90rem] flex-wrap items-center justify-between gap-4 px-4 py-8 text-fg-muted sm:px-8">
        <Logo className="text-fg" />
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2">
          <Link href="/privacy" className="rounded hover:text-fg hover:underline">Privacy</Link>
          <a href={REPO} className="rounded hover:text-fg hover:underline">Run it on your own computer</a>
        </nav>
        <ThemeToggle />
      </div>
    </footer>
  );
}
