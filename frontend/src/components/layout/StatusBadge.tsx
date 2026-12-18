"use client";

import { useEffect, useState } from "react";
import { statusApi } from "@/lib/api";
import { cn } from "@/lib/utils/cn";

/** Checks the server once, when shown. */
export function StatusBadge() {
  const [online, setOnline] = useState<boolean | null>(null);
  useEffect(() => {
    let shown = true;
    statusApi.getHealth().then(() => shown && setOnline(true), () => shown && setOnline(false));
    return () => { shown = false; };
  }, []);
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-fg-muted">
      <span aria-hidden="true" className={cn("h-2.5 w-2.5 rounded-full", online === null ? "bg-border" : online ? "bg-[#1E9E6A]" : "bg-danger")} />
      {online === null ? "Checking the server" : online ? "Server is running" : "Server can't be reached"}
    </span>
  );
}
