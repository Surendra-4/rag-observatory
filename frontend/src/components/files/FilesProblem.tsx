"use client";

import { ErrorBox } from "@/components/ui/ErrorBox";
import { useAsk } from "@/lib/ask/AskContext";

/** The list of files could not be read, which is not the same as having none. */
export function FilesProblem({ className }: { className?: string }) {
  const { library, libraryError, refreshLibrary } = useAsk();
  return (
    <ErrorBox
      title={library ? "The list of your files could not be updated" : "Your files could not be loaded"}
      error={libraryError}
      onRetry={() => {
        void refreshLibrary();
        document.getElementById("main")?.focus({ preventScroll: true }); // the button goes, and the focus with it
      }}
      className={className}
    />
  );
}
