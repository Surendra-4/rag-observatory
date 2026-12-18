"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...rest }, ref) {
    return <input ref={ref} className={cn("field", className)} {...rest} />;
  },
);

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return <textarea ref={ref} className={cn("field resize-y", className)} {...rest} />;
  },
);

/** A visible label above its control. `aside` sits outside the label so it never joins the control's name. */
export function Field({ label, htmlFor, aside, hint, children, className }: {
  label: string; htmlFor: string; aside?: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode; className?: string;
}) {
  return (
    <div className={className}>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <label htmlFor={htmlFor} className="font-semibold">{label}</label>
        {aside}
      </div>
      {children}
      {hint && <p className="mt-1.5 text-sm text-fg-muted">{hint}</p>}
    </div>
  );
}
