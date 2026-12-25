import * as React from "react";
import { PartLinks } from "@/components/learn/PartLinks";
import { cn } from "@/lib/utils/cn";

/** What Settings and Account stand in: a menu beside one column of groups, and under each other where there is no room for both. */
export function SettingsFrame({ menu, children }: { menu: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-14 gap-y-8 lg:grid-cols-[13rem_minmax(0,1fr)]">
      {menu}
      <div className="min-w-0 lg:col-start-2">{children}</div>
    </div>
  );
}

/** The groups of a page as its menu, where that stands beside them. On anything narrower they follow at once, so it would only be in their way. */
export function PanelLinks({ parts, className }: { parts: readonly { id: string; title: string }[]; className?: string }) {
  return (
    <nav aria-label="Contents" className={cn("hidden lg:sticky lg:top-36 lg:block lg:self-start xl:top-28", className)}>
      <PartLinks parts={parts} current={undefined} />
    </nav>
  );
}
