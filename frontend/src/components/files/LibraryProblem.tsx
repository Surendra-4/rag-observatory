"use client";

import { ErrorBox } from "@/components/ui/ErrorBox";
import { useAuth } from "@/lib/auth/AuthContext";

/**
 * The server could not open its stored files at startup and is running without
 * them. Says so, so nobody takes the empty library for lost files.
 */
export function LibraryProblem({ problem, className }: { problem?: string | null; className?: string }) {
  const isAdmin = useAuth().user?.is_admin ?? false;
  if (!problem) return null;
  // The admin gets the server's reason under a heading. Anyone else gets one
  // sentence that already says it all, so a heading would only repeat it.
  return <ErrorBox title={isAdmin ? "The stored files could not be opened" : undefined} error={new Error(problem)} className={className} />;
}
