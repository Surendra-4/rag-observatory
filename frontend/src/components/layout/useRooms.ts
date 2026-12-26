"use client";

import { useHasPipelines } from "@/lib/serverSays";
import { kindOf, roomsOf, type PageKind, type Room } from "./rooms";

/** The rooms of this server. Build and Evaluate come once it has said that it has pipelines, and never on one that has none. */
export const useRooms = (): readonly Room[] => roomsOf(useHasPipelines() === true);

/** What the page at `pathname` needs around it on this server. */
export const useKindOf = (pathname: string): PageKind => kindOf(pathname, useHasPipelines() === true);
