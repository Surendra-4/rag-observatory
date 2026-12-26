"use client";

import * as React from "react";
import { pageWith } from "@/lib/learn/addresses";
import { learnHref } from "@/lib/learn/terms";
import { useArrival } from "./useArrival";

/** Brings the reader to the place in the address of /learn, or on to the page that has it now. When the page is opened with an old address, `passOn` is there first. */
export function LeadOn() {
  const { arrival } = useArrival();
  React.useEffect(() => { if (pageWith(arrival.id)) window.location.replace(learnHref(arrival.id)); }, [arrival]);
  return null;
}
