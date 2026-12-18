import * as React from "react";
import Link from "next/link";
import { Logo } from "@/components/brand/Logo";

export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center bg-surface-raised px-4 py-8 sm:py-14">
      <Link href="/" aria-label="VectorFlow home" className="rounded-xl"><Logo /></Link>
      <main className="my-8 w-full max-w-[28rem] rounded-panel border border-border bg-surface p-7 shadow-float sm:my-auto sm:p-10">{children}</main>
    </div>
  );
}
