"use client";

import * as React from "react";
import { authApi } from "@/lib/api";
import { useHasNewsletter } from "@/lib/serverSays";

/** The question that is on its way, so that two places on a page ask once. */
let asking: Promise<unknown> | null = null;

/**
 * Whether this server mails new findings (`newsletter` in the answer of `getProviders`): null until it is known. Most pages
 * have asked already, to know whether they count; where none has, it is asked here, once, and only when `wanted`. A question
 * that got nothing is asked again the next time something wants to know.
 */
export function useNewsletterOffered(wanted: boolean): boolean | null {
  const known = useHasNewsletter();
  React.useEffect(() => {
    if (!wanted || known !== null || asking) return;
    asking = authApi.getProviders().catch(() => {}).finally(() => { asking = null; });
  }, [wanted, known]);
  return known;
}
