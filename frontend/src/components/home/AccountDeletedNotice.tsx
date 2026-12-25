"use client";

import * as React from "react";
import { Note } from "@/components/ui/Note";
import { useAuth } from "@/lib/auth/AuthContext";
import { notCleaned as leftBehind } from "@/lib/utils/notCleaned";

/** Says that the account is gone, to whoever has just deleted theirs. Focus lands here, since the form that held it is gone too. */
export function AccountDeletedNotice() {
  const { accountDeleted, notCleaned } = useAuth();
  const notice = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (accountDeleted) notice.current?.focus(); }, [accountDeleted]);
  if (!accountDeleted) return null;
  return (
    <div ref={notice} role="status" tabIndex={-1} className="mx-auto mt-8 w-fit focus:outline-none">
      {notCleaned > 0
        ? <Note tone="warning" title="Your account and files were deleted.">{leftBehind(notCleaned, "their")}</Note>
        : <p className="rounded-card border border-border bg-surface-raised px-5 py-3 font-semibold">Your account, your conversations and your files were deleted.</p>}
    </div>
  );
}
