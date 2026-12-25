"use client";

import * as React from "react";
import { authApi } from "@/lib/api";

/**
 * Whether this server requires sign-in, as the server itself says. Much of the
 * privacy page holds only where it does. Until the server answers it says what the site was `built` with, or nothing where
 * that is not known.
 */
export function SignInStatus({ built = null }: { built?: boolean | null }) {
  const [said, setSaid] = React.useState<boolean | "no answer" | null>(null);

  React.useEffect(() => {
    if (said !== null) return;
    const request = new AbortController();
    authApi.getProviders(request.signal).then(
      (p) => { if (typeof p.auth_required === "boolean") setSaid(p.auth_required); },
      () => { if (!request.signal.aborted) setSaid("no answer"); },
    );
    return () => request.abort();
  }, [said]);

  const required = said ?? built;
  if (required === null) return null;
  if (required === "no answer") {
    return <p role="status" className="mt-4">This page could not ask the server whether it requires sign-in. <button type="button" onClick={() => setSaid(null)} className="link">Try again</button></p>;
  }
  return <p className="mt-4 font-semibold">{required ? "This server requires sign-in." : "This server does not require sign-in."}</p>;
}
