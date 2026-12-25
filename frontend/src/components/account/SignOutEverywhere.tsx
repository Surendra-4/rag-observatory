"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { ProblemIcon } from "@/components/ui/icons";
import { Panel } from "@/components/ui/Page";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { useFocusFollows } from "@/lib/hooks/useFocusFollows";

/** The server's own words, except where there are none. */
function problem(e: unknown): Error {
  if (!(e instanceof ApiError)) return new Error("You could not be signed out everywhere. Try again.");
  // It may have happened all the same, and this session has then ended with the others.
  if (e.unanswered) return new Error("No answer came from the server. Check your connection, then reload this page: if you have to sign in again, you were signed out everywhere.");
  return e;
}

/** Two presses, as deleting every file is: the second one signs this device out too. */
export function SignOutEverywhere() {
  const { signOutEverywhere } = useAuth();
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<Error | null>(null);
  const start = React.useRef<HTMLButtonElement>(null);
  const stay = React.useRef<HTMLButtonElement>(null);

  // Focus follows the question: to the safe answer when it appears, back to the button when it goes.
  useFocusFollows(confirming, stay, start);

  const end = async () => {
    setBusy(true);
    setError(null);
    try {
      await signOutEverywhere(); // this page then gives way to the sign-in page, so it stays busy
    } catch (e) {
      setError(problem(e));
      setBusy(false);
    }
  };

  return (
    <Panel
      id="sessions" title="Sign out everywhere"
      description="Ends your session on every device, including this one. Use it if you left yourself signed in somewhere."
      actions={!confirming && <Button ref={start} variant="warn" size="sm" onClick={() => setConfirming(true)}>Sign out everywhere</Button>}
    >
      {confirming && (
        <div role="group" aria-labelledby="sessions-question" className="flex flex-wrap items-center gap-3">
          <p id="sessions-question" className="w-full font-semibold">Sign out on every device now?</p>
          <Button variant="danger" onClick={end} loading={busy}><ProblemIcon />Sign out everywhere</Button>
          <Button ref={stay} variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>Stay signed in</Button>
        </div>
      )}
      {error && <ErrorBox error={error} className="mt-4" />}
    </Panel>
  );
}
