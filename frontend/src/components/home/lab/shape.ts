/** What the parts of the lab share. The placeholder has its frames too, so that nothing moves when the lab takes its place. */

import { cn } from "@/lib/utils/cn";
import { SPREAD } from "../look";

/**
 * The columns of the page: at the left the section's title and under it the way to build an index, at the right the map. In one
 * column the map comes under the title, and what builds an index under the map.
 */
export const COLUMNS = cn(SPREAD, "min-[56.3125rem]:grid-rows-[auto_1fr] min-[56.3125rem]:items-start");
export const MAP_SIDE = "min-w-0 min-[56.3125rem]:col-start-2 min-[56.3125rem]:row-span-2 min-[56.3125rem]:row-start-1";
export const BUILD_SIDE = "min-w-0 min-[56.3125rem]:col-start-1 min-[56.3125rem]:row-start-2";

/** The ways to build an index, between fine rules. */
export const BOARD = "divide-y divide-border border-y border-border";

/** A small link that answers around it too, so that a thumb can find it. */
export const SMALL_LINK = "link relative text-sm before:absolute before:-inset-x-2 before:-inset-y-3";

/** The map's place on the page, to go to from what builds an index. */
export const MAP_ID = "lab-map";
