"use client";

import { ErrorBox } from "@/components/ui/ErrorBox";
import { useAuth } from "@/lib/auth/AuthContext";
import { useSetup } from "@/lib/hooks/useSetup";
import { IndexLab } from "../IndexLab";
import { RoomSection } from "./RoomSection";

/**
 * The indexes a full server builds for itself. They answer everybody's questions, so only the admin gets the tools, and
 * everyone else is told that they exist. A server that keeps its files in a database has none, and then nothing is here.
 */
export function ServerIndexes() {
  return useAuth().user?.is_admin ? <IndexLab /> : <ForEveryone />;
}

function ForEveryone() {
  const { setup, error, reload } = useSetup();
  if (!setup && error) {
    return <RoomSection id="server-indexes" title="Server indexes"><ErrorBox title="The server did not say whether it has indexes of its own" error={error} onRetry={reload} /></RoomSection>;
  }
  if (!setup || setup.left_out.some(({ step }) => step === "server_indexes")) return null;
  return (
    <RoomSection
      id="server-indexes"
      title="Server indexes"
      description="This server also has indexes of its own, and only the admin can build them and choose the one that answers questions."
    />
  );
}
