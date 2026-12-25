"use client";

import { ErrorBox } from "@/components/ui/ErrorBox";
import { useAuth } from "@/lib/auth/AuthContext";

/** Says on every page that the server has not heard of a sign-out, to whoever has just signed out, and tells it again when asked. */
export function StillOpen() {
  const { status, stillOpen } = useAuth();
  if (!stillOpen || status === "authenticated") return null;
  return (
    <div className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-[30rem] overflow-hidden rounded-card border border-danger/40 bg-surface shadow-float">
      {/* The card that floats has the edge and the corners. */}
      <ErrorBox className="!rounded-none !border-0" title="You are signed out here, but your session is still open on the server" error={stillOpen.why} onRetry={stillOpen.end} />
    </div>
  );
}
