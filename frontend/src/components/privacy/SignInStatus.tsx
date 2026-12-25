"use client";

import * as React from "react";
import { authApi } from "@/lib/api";

/**
 * Whether this server requires sign-in, as the server itself says. Much of the
 * privacy page holds only where it does. Shows nothing until the server answers.
 */
export function SignInStatus() {
  const [required, setRequired] = React.useState<boolean | "no answer" | null>(null);

  React.useEffect(() => {
    if (required !== null) return;
    const request = new AbortController();
    authApi.getProviders(request.signal).then(
      (p) => { if (typeof p.auth_required === "boolean") setRequired(p.auth_required); },
      () => { if (!request.signal.aborted) setRequired("no answer"); },
    );
    return () => request.abort();
  }, [required]);

  if (required === null) return null;
  if (required === "no answer") {
    return <p role="status" className="mt-4">This page could not ask the server whether it requires sign-in. <button type="button" onClick={() => setRequired(null)} className="link">Try again</button></p>;
  }
  return <p className="mt-4 font-semibold">{required ? "This server requires sign-in." : "This server does not require sign-in."}</p>;
}
