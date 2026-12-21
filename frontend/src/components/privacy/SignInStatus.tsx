"use client";

import * as React from "react";
import { authApi } from "@/lib/api";

/**
 * Whether this server requires sign-in, as the server itself says. Much of the
 * privacy page holds only where it does. Shows nothing until the server answers,
 * or if it cannot be reached.
 */
export function SignInStatus() {
  const [required, setRequired] = React.useState<boolean | null>(null);

  React.useEffect(() => {
    const request = new AbortController();
    authApi.getProviders(request.signal).then(
      (p) => { if (typeof p.auth_required === "boolean") setRequired(p.auth_required); },
      () => {},
    );
    return () => request.abort();
  }, []);

  if (required === null) return null;
  return <p className="mt-3 font-bold">{required ? "This server requires sign-in." : "This server does not require sign-in."}</p>;
}
