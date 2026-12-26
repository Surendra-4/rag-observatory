"use client";

import { Note } from "@/components/ui/Note";
import { useSetup } from "@/lib/hooks/useSetup";
import { whyNoServerIndexes } from "../StepFacts";

/** The admin's own indexes, which some servers cannot keep. Said to a member of such a server, and to nobody else. */
export function NoServerIndexes() {
  const { setup } = useSetup();
  const why = setup && whyNoServerIndexes(setup);
  return why ? <Note className="mt-14 max-w-[var(--measure)]" title="Server indexes are left out on this server">{why}</Note> : null;
}
