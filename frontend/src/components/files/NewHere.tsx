"use client";

import { Note } from "@/components/ui/Note";
import { useAsk } from "@/lib/ask/AskContext";
import { useAuth } from "@/lib/auth/AuthContext";
import { justMade } from "@/lib/auth/justMade";

/** Over the Files page, for someone who has just made their account and has no file yet: that they are in, and the one thing to do. */
export function NewHere() {
  const { user } = useAuth();
  const { library } = useAsk();
  if (!user || !justMade(user) || !library || library.length) return null;
  return <Note tone="success" title="Your account is ready" className="mt-6">One thing first: add a file. Then ask it something.</Note>;
}
