"use client";

import * as React from "react";
import Link from "next/link";
import { useHasPipelines } from "@/lib/serverSays";

/** What the Evaluate room has to do with a chapter, as `InBuild` says it of the Build room. */
export function InEvaluate({ children }: { children: React.ReactNode }) {
  return useHasPipelines() === true && <p className="reading"><span className="font-semibold">In <Link href="/evaluate" className="link">Evaluate</Link>:</span> {children}</p>;
}
