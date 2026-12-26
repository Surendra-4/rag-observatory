"use client";

import * as React from "react";
import { useSetup } from "@/lib/hooks/useSetup";
import { DEFAULTS } from "@/lib/learn/defaults";
import type { StepId } from "@/lib/learn/steps";
import { ServerFacts } from "../StepFacts";

/** The numbers a step works with: those of a new server in the page that is sent, and a member's own once their server has said them. */
export function FactsHere({ id }: { id: StepId }) {
  const { setup } = useSetup();
  return <ServerFacts id={id} server={setup ? { setup } : { setup: DEFAULTS, byDefault: true }} />;
}
