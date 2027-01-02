"use client";

import { useEffect, useState } from "react";
import { useSay } from "@/components/ui/Toast";
import { statusApi } from "@/lib/api";
import { cn } from "@/lib/utils/cn";

const DOWN = "Server can't be reached";

/**
 * Checks the server once, when shown. `unsaid`: it stands in a menu that is opened again and again, where a screen reader
 * reads it among the rest and is not told of it each time. It is still told that the server cannot be reached.
 */
export function StatusBadge({ unsaid }: { unsaid?: boolean }) {
  const [online, setOnline] = useState<boolean | null>(null);
  const say = useSay();
  useEffect(() => {
    let shown = true;
    statusApi.getHealth().then(() => shown && setOnline(true), () => shown && setOnline(false));
    return () => { shown = false; };
  }, []);
  useEffect(() => {
    if (unsaid && online === false) say(DOWN);
  }, [unsaid, online, say]);
  return (
    <span role={unsaid ? undefined : "status"} className="inline-flex items-center gap-2 text-sm text-fg-muted">
      <span aria-hidden="true" className={cn("h-2 w-2 rounded-full", online === null ? "bg-border" : online ? "bg-success" : "bg-danger")} />
      {online === null ? "Checking the server" : online ? "Server is running" : DOWN}
    </span>
  );
}
