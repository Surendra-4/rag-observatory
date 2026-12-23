"use client";

import * as React from "react";
import { useAuth } from "@/lib/auth/AuthContext";

/** Says that the account is gone, to whoever has just deleted theirs. Focus lands here, since the form that held it is gone too. */
export function AccountDeletedNotice() {
  const { accountDeleted } = useAuth();
  const notice = React.useRef<HTMLParagraphElement>(null);
  React.useEffect(() => { if (accountDeleted) notice.current?.focus(); }, [accountDeleted]);
  if (!accountDeleted) return null;
  return (
    <p
      ref={notice} role="status" tabIndex={-1}
      className="mx-auto mt-8 w-fit rounded-card border border-border bg-surface-raised px-5 py-3 font-semibold focus:outline-none"
    >
      Your account, your conversations and your files were deleted.
    </p>
  );
}
