import * as React from "react";

export function FormError({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="rounded border border-danger/50 bg-danger/10 px-4 py-3 font-medium">{children}</p>;
}
