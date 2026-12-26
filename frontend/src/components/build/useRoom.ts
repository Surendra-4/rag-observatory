"use client";

import * as React from "react";
import type { Pipeline } from "@/lib/api/pipelines";
import { useSetup } from "@/lib/hooks/useSetup";
import type { Server } from "@/lib/pipelines/pipeline";
import { room, type Opened, type RoomState } from "@/lib/pipelines/room";

/** How things stand in the Build room. What can be done is on `room` itself. */
export const useRoom = (): RoomState => React.useSyncExternalStore(room.subscribe, room.getSnapshot, room.getSnapshot);

/** What stands open, for the parts that are only there once something does. */
export interface Work {
  opened: Opened;
  draft: Pipeline;
  /** As the site does it. */
  site: Pipeline;
  server: Server;
}

export function useWork(): Work {
  const { opened, answer } = useRoom();
  const { setup } = useSetup();
  if (!opened || !answer) throw new Error("There is no pipeline open yet.");
  const hosted = setup?.hosted ?? false;
  const server = React.useMemo(() => ({ offered: new Set(answer.offered), hosted }), [answer.offered, hosted]);
  return { opened, draft: opened.draft, site: answer.server, server };
}
