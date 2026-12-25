import * as React from "react";
import { ProblemIcon } from "./icons";

export function FormError({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2.5 rounded border border-danger/40 bg-danger/5 px-4 py-3 font-medium">
      <span aria-hidden="true" className="grid h-6 shrink-0 place-items-center text-lg text-danger"><ProblemIcon /></span>
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}
