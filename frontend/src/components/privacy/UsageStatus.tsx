"use client";

import * as React from "react";
import { useAuth } from "@/lib/auth/AuthContext";
import { counting, type Counting } from "@/lib/usage";

/** Whether this server counts how it is used, and the reader with it, as the server itself says. Until it answers this says what the site was `built` with, or nothing where that is not known. */
export function UsageStatus({ built = null }: { built?: boolean | null }) {
  const account = useAuth().user?.id;
  const [now, setNow] = React.useState<Counting | null>(built === null ? null : { server: built, here: built });
  React.useEffect(() => {
    let wanted = true;
    counting().then((said) => { if (wanted) setNow(said); }, () => {});
    return () => { wanted = false; };
  }, [account]);
  if (!now) return null;
  return (
    <p className="mt-6 font-semibold">
      {!now.server ? "This server does not count how it is used." : now.here ? "This server counts how it is used." : "You have turned this off for your account."}
    </p>
  );
}
