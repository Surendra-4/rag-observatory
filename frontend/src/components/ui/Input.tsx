"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { ProblemIcon } from "./icons";

/** What a `Field` knows about the control inside it, so that the hint and the error are read out with it. */
const FieldContext = React.createContext<{ id: string; describedBy?: string; invalid: boolean; unmarked: boolean } | null>(null);

/** For a control that may sit in a `Field`: the attributes that tie it to the field's hint and error. */
export function useField(id: string | undefined): { "aria-describedby"?: string; "aria-invalid"?: true; "data-unmarked"?: true } {
  const field = React.useContext(FieldContext);
  if (!field || field.id !== id) return {};
  return { "aria-describedby": field.describedBy, "aria-invalid": field.invalid || undefined, "data-unmarked": field.unmarked || undefined };
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...rest }, ref) {
    return <input ref={ref} className={cn("field", className)} {...useField(rest.id)} {...rest} />;
  },
);

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return <textarea ref={ref} className={cn("field resize-y", className)} {...useField(rest.id)} {...rest} />;
  },
);

/** A visible label above its control. Neither `term` nor `aside` is in the label, so they never join the control's name. */
export function Field({ label, term, htmlFor, aside, hint, error, wrongAs, children, className }: {
  label: React.ReactNode;
  /** Right beside the label: its usual name, as a `TermPill`. */
  term?: React.ReactNode;
  htmlFor: string;
  /** At the far end of the label's line, such as a link. */
  aside?: React.ReactNode;
  hint?: React.ReactNode;
  /** What is wrong and how to put it right. Shown under the control, which is then marked. */
  error?: React.ReactNode;
  /**
   * The id of what says that the control is wrong, where that stands elsewhere, over the form say: a screen reader is told of
   * the control that it is wrong and why. It draws no mark of its own, as the words it stands by are the mark.
   */
  wrongAs?: string | false;
  children: React.ReactNode; className?: string;
}) {
  const describedBy = cn(!!error && `${htmlFor}-error`, wrongAs, !!hint && `${htmlFor}-hint`) || undefined;
  return (
    <div className={className}>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <label htmlFor={htmlFor} className="font-semibold">{label}</label>
          {term}
        </span>
        {aside}
      </div>
      <FieldContext.Provider value={{ id: htmlFor, describedBy, invalid: !!error || !!wrongAs, unmarked: !error && !!wrongAs }}>{children}</FieldContext.Provider>
      {error && <p id={`${htmlFor}-error`} role="alert" className="mt-1.5 flex max-w-[50ch] gap-1.5 text-sm font-medium text-danger"><ProblemIcon className="mt-0.5" /><span className="min-w-0">{error}</span></p>}
      {hint && <p id={`${htmlFor}-hint`} className="mt-1.5 max-w-[50ch] text-sm text-fg-muted">{hint}</p>}
    </div>
  );
}
