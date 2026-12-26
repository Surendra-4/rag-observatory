"use client";

import dynamic from "next/dynamic";

/**
 * The drawing of a kind of index in a page that the server draws. In some of them the reader can change something, so it runs in the
 * browser. It comes by itself: all chapters are one route, and the others should not load the code of the lab for it.
 */
export const KindDrawing = dynamic(() => import("../drawings/Drawing").then(({ Drawing }) => Drawing));
