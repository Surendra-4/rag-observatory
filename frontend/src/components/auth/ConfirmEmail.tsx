"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Field, Input } from "@/components/ui/Input";
import type { WaitingSignup } from "@/lib/auth/waitingSignup";

/** The second step of signing up, where the server confirms addresses: typing the code it sent. */
export function ConfirmEmail({ waiting, error, busy, sending, sentAgain, onConfirm, onSendAgain, onChangeAddress }: {
  waiting: WaitingSignup;
  error: string | null;
  /** The code that was typed is being checked. */
  busy: boolean;
  /** Another code is on its way to the mail server. */
  sending: boolean;
  /** True once a second code has gone out: the first no longer works here. */
  sentAgain: boolean;
  onConfirm: (code: string) => void;
  onSendAgain: () => void;
  onChangeAddress: () => void;
}) {
  const [typed, setTyped] = React.useState({ id: waiting.id, code: "" });
  const code = typed.id === waiting.id ? typed.code : ""; // what was typed is not the new code

  return (
    <div>
      <h1 className="text-3xl font-extrabold tracking-[-0.02em]">Check your email</h1>
      <p id="code-sent" className="mt-2 text-fg-muted">
        We sent a code to <span className="break-words font-semibold text-fg">{waiting.email}</span>. Type it here to finish signing up.
      </p>

      <form onSubmit={(e) => { e.preventDefault(); onConfirm(code); }} className="mt-8 space-y-5">
        <Field label="Code" htmlFor="code">
          <Input
            id="code" required value={code} onChange={(e) => setTyped({ id: waiting.id, code: e.target.value })} aria-describedby="code-sent" autoFocus
            inputMode="numeric" autoComplete="one-time-code" className="text-xl font-semibold tabular-nums tracking-[0.12em]"
          />
        </Field>
        {error && <FormError>{error}</FormError>}
        <Button type="submit" loading={busy} disabled={sending} className="w-full">Confirm</Button>
      </form>

      {/* Said while it is going out too, so that each further code changes these words and is heard. */}
      <p role="status" className={sending || sentAgain ? "mt-6 font-medium" : "sr-only"}>
        {sending ? "Sending a new code…" : sentAgain && "We sent a new code. Use the one in the newest email."}
      </p>
      <p className={sending || sentAgain ? "mt-2 text-fg-muted" : "mt-6 text-fg-muted"}>
        Nothing there? Look in your spam folder,{" "}
        <button type="button" className="link" disabled={busy || sending} onClick={onSendAgain}>send a new code</button> or{" "}
        <button type="button" className="link" disabled={busy || sending} onClick={onChangeAddress}>change the address</button>.
      </p>
    </div>
  );
}
