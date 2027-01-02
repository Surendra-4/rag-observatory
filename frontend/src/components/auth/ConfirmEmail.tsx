"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Field, Input } from "@/components/ui/Input";
import type { WaitingSignup } from "@/lib/auth/waitingSignup";
import { cn } from "@/lib/utils/cn";
import { SheetTitle } from "./AuthShell";

/** The second step of signing up, where the server confirms addresses: typing the code it sent. */
export function ConfirmEmail({ waiting, error, wrong, busy, sending, sentAgain, onConfirm, onSendAgain, onChangeAddress }: {
  waiting: WaitingSignup;
  error: string | null;
  /** The error is about the code that was typed. */
  wrong?: boolean;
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
      <SheetTitle>Check your email</SheetTitle>
      <p id="code-sent" className="mt-2 text-fg-muted">
        We sent an email to <span className="break-words font-semibold text-fg">{waiting.email}</span>. Type the code in it here to finish signing up. If you have an account already, the email says so instead.
      </p>

      <form onSubmit={(e) => { e.preventDefault(); onConfirm(code); }} className="mt-6 space-y-5">
        <Field label="Code" htmlFor="code">
          <Input
            id="code" required value={code} onChange={(e) => setTyped({ id: waiting.id, code: e.target.value })} autoFocus
            aria-invalid={wrong || undefined} data-unmarked={wrong || undefined} aria-describedby={cn(wrong && "code-error", "code-sent")}
            inputMode="numeric" autoComplete="one-time-code" className="text-xl font-semibold tabular-nums tracking-[0.12em]"
          />
        </Field>
        {error && <FormError id="code-error">{error}</FormError>}
        <Button type="submit" loading={busy} disabled={sending} className="w-full">Confirm</Button>
      </form>

      <div className="mt-7 border-t border-border pt-5 text-[0.9375rem]">
        {/* Said while it is going out too, so that each further code changes these words and is heard. */}
        <p role="status" className={sending || sentAgain ? "mb-2 font-medium" : "sr-only"}>
          {sending ? "Sending a new code…" : sentAgain && "We sent a new code. Use the one in the newest email."}
        </p>
        <p className="text-fg-muted">
          Nothing there? Look in your spam folder,{" "}
          {/* Not `disabled` while it is at work: that would take the keyboard from whoever pressed it. */}
          <button type="button" className="link" aria-disabled={busy || sending || undefined} onClick={() => { if (!busy && !sending) onSendAgain(); }}>send a new code</button> or{" "}
          <button type="button" className="link" aria-disabled={busy || sending || undefined} onClick={() => { if (!busy && !sending) onChangeAddress(); }}>change the address</button>.
        </p>
      </div>
    </div>
  );
}
