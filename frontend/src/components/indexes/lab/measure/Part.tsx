import * as React from "react";
import { Fold } from "../Fold";

/**
 * A named part of the benchmark's set-up. It stands beside the figure or over its whole width, so what is in it goes by its
 * own width and not by the window's. `folded`: a closed line that opens into it.
 */
export function Part({ title, description, aside, folded, children }: {
  title: string; description?: React.ReactNode; aside?: React.ReactNode; folded?: boolean; children: React.ReactNode;
}) {
  const id = React.useId();
  const what = description && <p className="max-w-[50ch] text-sm text-fg-muted">{description}</p>;
  if (folded) {
    return (
      <Fold title={title} className="min-w-0 [container-type:inline-size] [&>summary]:w-full [&>summary]:justify-between">
        <div className="pb-6">
          {what}
          <div className="mt-2">{children}</div>
          {aside && <div className="-ms-4 mt-3 flex">{aside}</div>}
        </div>
      </Fold>
    );
  }
  return (
    <section aria-labelledby={id} className="min-w-0 [container-type:inline-size]">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h3 id={id} className="font-semibold">{title}</h3>
        {aside}
      </div>
      {what}
      <div className="mt-2">{children}</div>
    </section>
  );
}
