"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { useField } from "./Input";

interface SelectOption {
  value: string | number;
  label: string;
}

interface SelectProps extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "children"> {
  options: SelectOption[];
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(function Select({ className, options, ...rest }, ref) {
  return (
    <select ref={ref} className={cn("field", className)} {...useField(rest.id)} {...rest}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
});
