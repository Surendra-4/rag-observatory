import * as React from "react";
import Link from "next/link";
import { Crest } from "@/components/brand/Logo";

/** One sheet in the middle of the page, under the crest. On a phone the page itself is the sheet. */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center px-5 pb-8 pt-8 sm:justify-center sm:px-4 sm:py-10">
      <header>
        <Link href="/" aria-label="The RAG Observatory home" className="flex flex-col items-center gap-3 rounded text-center">
          <Crest className="text-[1.75rem]" />
          <span className="font-display text-[1.375rem] leading-none tracking-[-0.005em]">The RAG Observatory</span>
        </Link>
      </header>
      <main className="mt-8 w-full max-w-[27rem] sm:mt-7 sm:rounded-card sm:border sm:border-border sm:bg-surface sm:px-10 sm:pb-8 sm:pt-9 sm:shadow-card">{children}</main>
      {/* The link stays under the sheet, not at the foot of the window, where a preview build's notice sits. */}
      <footer className="mt-6 text-sm text-fg-muted">
        <Link href="/privacy" className="relative rounded before:absolute before:-inset-x-4 before:-inset-y-3 hover:text-fg hover:underline">Privacy</Link>
      </footer>
    </div>
  );
}

/** What a sheet is for. */
export function SheetTitle({ children }: { children: React.ReactNode }) {
  return <h1 className="font-display text-[2.125rem] font-normal leading-[1.1] tracking-[-0.015em]">{children}</h1>;
}

/** The way to another sheet, at the foot of this one. */
export function SheetFoot({ children }: { children: React.ReactNode }) {
  return <p className="mt-7 border-t border-border pt-5 text-[0.9375rem] text-fg-muted">{children}</p>;
}
