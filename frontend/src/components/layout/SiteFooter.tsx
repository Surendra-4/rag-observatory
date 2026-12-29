import Link from "next/link";
import { Logo } from "@/components/brand/Logo";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { FootForm } from "@/components/newsletter/AskForm";
import { TERMS_OF_USE } from "@/lib/site";
import { SUPPORT, waysToGive } from "@/lib/support";
import { cn } from "@/lib/utils/cn";
import { FooterRooms } from "./FooterRooms";
import { WRAP } from "./wrap";

export const REPO = "https://github.com/Surendra-4/rag-observatory";

const LINK = "inline-flex min-h-11 items-center rounded hover:text-fg hover:underline";

/** The foot of the pages for visitors: new findings by mail, the rooms, who makes the site, what is kept about whom, the terms, the code, and the theme. */
export function SiteFooter() {
  return (
    <footer className="border-t border-border">
      <FootForm />
      <div className={cn(WRAP, "flex flex-wrap items-center justify-between gap-x-4 gap-y-4 py-8 text-[0.9375rem] text-fg-muted")}>
        <Logo size="text-base sm:text-lg" className="text-fg" />
        <ThemeToggle />
        <nav aria-label="Footer" className="flex w-full flex-wrap gap-x-7">
          <FooterRooms className={LINK} />
          <Link href="/about" className={LINK}>About</Link>
          {waysToGive() && <Link href={SUPPORT} className={LINK}>Support</Link>}
          <Link href="/privacy" className={LINK}>Privacy</Link>
          <Link href={TERMS_OF_USE.page} className={LINK}>{TERMS_OF_USE.title}</Link>
          <a href={REPO} className={cn(LINK, "min-[53.75rem]:ml-auto")}>Run it on your own computer</a>
        </nav>
      </div>
    </footer>
  );
}
