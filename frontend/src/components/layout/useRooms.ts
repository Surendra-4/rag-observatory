"use client";

import { useHasPipelines } from "@/lib/serverSays";
import { ROOMS, kindOf, roomsOf, type PageKind, type Room } from "./rooms";

/** The rooms of this server. Build and Evaluate come once it has said that it has pipelines, and never on one that has none. */
export const useRooms = (): readonly Room[] => roomsOf(useHasPipelines() === true);

/** Whether they are more than the five of every server: side by side, those need a window of 1000px and not of 860px (62.5rem and 53.75rem). */
export const useMoreRooms = (): boolean => useRooms().length > ROOMS.length;

/** What the page at `pathname` needs around it on this server. */
export const useKindOf = (pathname: string): PageKind => kindOf(pathname, useHasPipelines() === true);
