"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/Button";

export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error("[page error]", error); }, [error]);
  return (
    <div className="mx-auto max-w-[40rem] space-y-4 p-6 sm:p-10">
      <h1 className="text-3xl font-extrabold tracking-[-0.02em]">This page stopped working</h1>
      <p className="text-lg text-fg-muted">Your documents are safe. Try again, and reload the page if it keeps happening.</p>
      <Button onClick={reset}>Try again</Button>
    </div>
  );
}
