"use client";

import * as React from "react";
import { room, type RoomState } from "@/lib/evaluate/room";

/** How things stand in the Evaluate room. What can be done is on `room` itself. */
export const useRoom = (): RoomState => React.useSyncExternalStore(room.subscribe, room.getSnapshot, room.getSnapshot);
