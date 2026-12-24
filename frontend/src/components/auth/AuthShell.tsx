import * as React from "react";
import Link from "next/link";
import { Logo } from "@/components/brand/Logo";

export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center bg-surface-raised px-4 py-8 sm:py-14">
      <Link href="/" aria-label="The RAG Observatory home" className="rounded-xl"><Logo /></Link>
      {/* The link stays under the card, not at the foot of the window, where a preview build's notice sits. */}
      <div className="my-8 w-full max-w-[28rem] sm:my-auto">
        <main className="rounded-panel border border-border bg-surface p-7 shadow-float sm:p-10">{children}</main>
        <p className="mt-5 text-center text-fg-muted">
          <Link href="/privacy" className="rounded hover:text-fg hover:underline">Privacy</Link>
        </p>
      </div>
    </div>
  );
}
