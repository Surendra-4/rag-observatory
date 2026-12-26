"use client";

import * as React from "react";
import Link from "next/link";
import { useHasPipelines } from "@/lib/serverSays";

/** What the Build room has to do with a chapter. A server without pipelines has no such room, and then nothing of it is said, not even that it is not there. */
export function InBuild({ children }: { children: React.ReactNode }) {
  return useHasPipelines() === true && <p className="reading"><span className="font-semibold">In <Link href="/build" className="link">Build</Link>:</span> {children} What stands under “On this site” in this chapter holds for every question until you choose otherwise there.</p>;
}
