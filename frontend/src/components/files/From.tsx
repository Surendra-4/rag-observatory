"use client";

import { useAsk } from "@/lib/ask/AskContext";
import { fileOrigin } from "./origin";

/** Where a file came from. Only the list of files says it, which can fail while the rest of the page is there. `source` is undefined until it has. */
export function From({ source }: { source: string | null | undefined }) {
  const { library, libraryError, refreshLibrary } = useAsk();
  if (source !== undefined) return <span className="break-all">{fileOrigin(source)}</span>;
  if (!libraryError) return <span className="font-normal text-fg-muted">{library ? "Not known" : "Loading"}</span>;
  const again = () => {
    void refreshLibrary();
    document.getElementById("main")?.focus({ preventScroll: true }); // the button goes, and the focus with it
  };
  return (
    <>
      Could not be loaded. <button type="button" onClick={again} className="link">Try again</button>
      <span className="block text-sm font-normal text-fg-muted">{libraryError.message}</span>
    </>
  );
}
