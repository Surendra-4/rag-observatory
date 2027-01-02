import * as React from "react";
import Link from "next/link";

/** One sheet in the middle of what the header leaves of the window. On a phone the page itself is the sheet. */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center px-4 py-8 sm:justify-center sm:py-10">
      <div className="w-full max-w-[27rem] sm:rounded-card sm:border sm:border-border sm:bg-surface sm:px-10 sm:pb-8 sm:pt-9 sm:shadow-card">{children}</div>
      {/* The link stays under the sheet, not at the foot of the window, where a preview build's notice sits. */}
      <p className="mt-6 text-sm text-fg-muted">
        <Link href="/privacy" className="relative rounded underline underline-offset-4 before:absolute before:-inset-x-4 before:-inset-y-3 hover:text-fg">Privacy</Link>
      </p>
    </div>
  );
}

/** What a sheet is for. */
export function SheetTitle({ ref, describedBy, children }: {
  /** To take the focus to, where what was pressed has made way for this sheet. */
  ref?: React.Ref<HTMLHeadingElement>;
  describedBy?: string;
  children: React.ReactNode;
}) {
  return <h1 ref={ref} tabIndex={ref ? -1 : undefined} aria-describedby={describedBy} className="font-display text-[2.125rem] font-normal leading-[1.1] tracking-[-0.015em] focus:outline-none">{children}</h1>;
}

/** The way to another sheet, at the foot of this one. */
export function SheetFoot({ children }: { children: React.ReactNode }) {
  return <p className="mt-7 border-t border-border pt-5 text-[0.9375rem] text-fg-muted">{children}</p>;
}
