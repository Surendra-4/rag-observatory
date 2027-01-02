import * as React from "react";
import { ProblemIcon } from "./icons";

/** `id`: for the fields it is about, which name it (`wrongAs` of `Field`). */
export function FormError({ id, children }: { id?: string; children: React.ReactNode }) {
  return (
    <p id={id} role="alert" className="flex items-start gap-2.5 rounded border border-danger/40 bg-danger/5 px-4 py-3 font-medium">
      <span aria-hidden="true" className="grid h-6 shrink-0 place-items-center text-lg text-danger"><ProblemIcon /></span>
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}
