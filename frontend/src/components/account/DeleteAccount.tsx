"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Field, Input } from "@/components/ui/Input";
import { Panel } from "@/components/ui/Page";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { forgetAccount } from "@/lib/uploads/manager";

/** The server's own words, except where they are not meant for people. */
function problem(e: unknown): string {
  if (!(e instanceof ApiError)) return "Your account could not be deleted. Try again.";
  // It may have been deleted all the same, or still be about to be.
  if (e.unanswered) return "No answer came from the server. Check your connection, then reload this page to see whether your account is still there.";
  return e.message;
}

/**
 * Two steps: the first press asks, the second needs the password as well. An
 * account that signs in only with Google or GitHub has none, so there the
 * email address is typed out instead.
 */
export function DeleteAccount() {
  const { user, deleteAccount } = useAuth();
  const [asking, setAsking] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const start = React.useRef<HTMLButtonElement>(null);
  const field = React.useRef<HTMLInputElement>(null);
  const asked = React.useRef(false);

  // Focus follows the question: to what it asks for when it appears, back to the button when it goes.
  React.useEffect(() => {
    if (asking) field.current?.focus();
    else if (asked.current) start.current?.focus();
    asked.current = asking;
  }, [asking]);

  if (!user) return null;
  if (user.can_delete === false) {
    return (
      <Panel
        id="delete-account" title="Delete your account"
        description="You are the admin, so your account can’t be deleted here: someone else would become the admin. Whoever runs the server can name another admin first."
      />
    );
  }

  const keep = () => {
    setAsking(false);
    setTyped("");
    setError(null);
  };
  const submit: React.FormEventHandler = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await deleteAccount(user.has_password ? { password: typed } : { email: typed });
      forgetAccount(user.id); // the app has moved on to the home page by now
    } catch (err) {
      // The session is over, perhaps because an earlier try did delete the account: keep nothing more for it here.
      if (err instanceof ApiError && err.code === "unauthorized") forgetAccount(user.id);
      setError(problem(err));
      setBusy(false);
    }
  };

  return (
    <Panel
      id="delete-account" title="Delete your account"
      description="Deletes your account, your conversations and the files only you can search. This can’t be undone."
    >
      {asking ? (
        <form onSubmit={submit} aria-labelledby="delete-account-question" className="space-y-5">
          <p id="delete-account-question" className="font-bold">Delete your account, your conversations and your files now?</p>
          {user.has_password ? (
            <Field label="Your password" htmlFor="delete-account-proof">
              <Input ref={field} id="delete-account-proof" type="password" required value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="current-password" />
            </Field>
          ) : (
            <Field label="Your email address" htmlFor="delete-account-proof" hint={`Type ${user.email} to confirm.`}>
              <Input ref={field} id="delete-account-proof" type="email" required value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
            </Field>
          )}
          {error && <FormError>{error}</FormError>}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="danger" loading={busy}>Delete my account</Button>
            <Button variant="secondary" onClick={keep} disabled={busy}>Keep my account</Button>
          </div>
        </form>
      ) : (
        <Button ref={start} variant="warn" size="sm" onClick={() => setAsking(true)}>Delete my account</Button>
      )}
    </Panel>
  );
}
