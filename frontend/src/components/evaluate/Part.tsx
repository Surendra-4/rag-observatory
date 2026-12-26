import * as React from "react";

/** A named part of what a question opens to. */
export function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <h5 className="mb-2.5 font-semibold">{title}</h5>
      {children}
    </div>
  );
}
