"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Panel } from "@/components/ui/Page";
import { useAuth } from "@/lib/auth/AuthContext";

/** Two presses, as deleting every file is: the second one signs this device out too. */
export function SignOutEverywhere() {
  const { signOutEverywhere } = useAuth();
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<Error | null>(null);
  const start = React.useRef<HTMLButtonElement>(null);
  const stay = React.useRef<HTMLButtonElement>(null);
  const asked = React.useRef(false);

  // Focus follows the question: to the safe answer when it appears, back to the button when it goes.
  React.useEffect(() => {
    if (confirming) stay.current?.focus();
    else if (asked.current) start.current?.focus();
    asked.current = confirming;
  }, [confirming]);

  const end = async () => {
    setBusy(true);
    setError(null);
    try {
      await signOutEverywhere(); // this page then gives way to the sign-in page, so it stays busy
    } catch (e) {
      setError(e instanceof Error ? e : new Error("You could not be signed out everywhere. Try again."));
      setBusy(false);
    }
  };

  return (
    <Panel
      id="sessions" title="Sign out everywhere"
      description="Ends your session on every device, including this one. Use it if you left yourself signed in somewhere."
    >
      {confirming ? (
        <div role="group" aria-labelledby="sessions-question" className="flex flex-wrap items-center gap-3">
          <p id="sessions-question" className="w-full font-bold">Sign out on every device now?</p>
          <Button variant="danger" onClick={end} loading={busy}>Sign out everywhere</Button>
          <Button ref={stay} variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>Stay signed in</Button>
        </div>
      ) : (
        <Button ref={start} variant="warn" size="sm" onClick={() => setConfirming(true)}>Sign out everywhere</Button>
      )}
      <ErrorBox error={error} className="mt-4" />
    </Panel>
  );
}
