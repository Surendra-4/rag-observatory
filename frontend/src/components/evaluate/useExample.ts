"use client";

import { loadExample } from "@/lib/evaluate/example";
import { useLatest } from "@/lib/hooks/useLatest";

/** The example run, once it is here. `wanted`: whether it is shown at all. */
export const useExample = (wanted: boolean) => useLatest(wanted ? { key: "example", ask: loadExample } : null);
