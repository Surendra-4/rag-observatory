"use client";

import * as React from "react";
import { forgetProgress } from "@/components/learn/progress";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { ProblemIcon, TrashIcon } from "@/components/ui/icons";
import { Field, Input } from "@/components/ui/Input";
import { Panel } from "@/components/ui/Page";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { forgetSignIn } from "@/lib/auth/beenHere";
import { useFocusFollows } from "@/lib/hooks/useFocusFollows";
import { forgetAdminTold } from "@/lib/adminTold";
import { forgetAccount } from "@/lib/uploads/manager";
import { forgetTold } from "@/lib/usageTold";

/** What signing out leaves in this browser goes with the account. */
function forgetHere(account: string) {
  forgetSignIn();
  forgetAccount(account);
  forgetProgress(account);
  forgetTold(account);
  forgetAdminTold(account);
}

/** The server's own words, except where they are not meant for people. */
function problem(e: unknown): string {
  if (!(e instanceof ApiError)) return "Your account could not be deleted. Try again.";
  // It may have been deleted all the same, or still be about to be.
  if (e.unanswered) return "No answer came from the server. Check your connection, then reload this page to see whether your account is still there.";
  return e.message;
}

/**
 * Two steps, as wherever something is deleted: the first press only asks, and
 * Escape or "Keep my account" takes it back. The second, in wine red, needs the
 * password as well. An account that signs in only with Google or
 * GitHub has none, so there the email address is typed out instead.
 */
export function DeleteAccount() {
  const { user, deleteAccount } = useAuth();
  const [asking, setAsking] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const start = React.useRef<HTMLButtonElement>(null);
  const field = React.useRef<HTMLInputElement>(null);
  /** The refusal is about what was typed (src/auth/service.py): the field is marked, and named by it. */
  const [wrong, setWrong] = React.useState(false);

  // Focus follows the question: to what it asks for when it appears, back to the button when it goes.
  useFocusFollows(asking, field, start);

  if (!user) return null;
  if (user.can_delete === false) {
    return (
      <Panel
        id="delete-account" title="Delete your account"
        description="You are the admin, so your account can’t be deleted here: someone else would become the admin."
      />
    );
  }

  const keep = () => {
    setAsking(false);
    setTyped("");
    setError(null);
    setWrong(false);
  };
  const submit: React.FormEventHandler = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setWrong(false);
    try {
      await deleteAccount(user.has_password ? { password: typed } : { email: typed });
      forgetHere(user.id); // the app has moved on to the home page by now
    } catch (err) {
      // The session is over, perhaps because an earlier try did delete the account: keep nothing more for it here.
      if (err instanceof ApiError && err.code === "unauthorized") forgetHere(user.id);
      setError(problem(err));
      setWrong(err instanceof ApiError && ["invalid_credentials", "password_needed", "wrong_email"].includes(err.code));
      setBusy(false);
    }
  };

  return (
    <Panel
      id="delete-account" title="Delete your account"
      description="Deletes your account, your conversations and the files only you can search. This can’t be undone."
      actions={!asking && <Button ref={start} variant="warn" size="sm" onClick={() => setAsking(true)}>Delete my account</Button>}
    >
      {asking && (
        <form
          onSubmit={submit} aria-labelledby="delete-account-question" className="max-w-md space-y-5"
          onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.preventDefault(); keep(); } }}
        >
          <div className="flex gap-2.5 border-t border-danger pt-4 font-semibold text-danger">
            <ProblemIcon className="mt-1 shrink-0" />
            <p id="delete-account-question">Delete your account, your conversations and your files now?</p>
          </div>
          {user.has_password ? (
            <Field label="Your password" htmlFor="delete-account-proof" wrongAs={wrong && "delete-account-error"}>
              <Input ref={field} id="delete-account-proof" type="password" required value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="current-password" />
            </Field>
          ) : (
            <Field label="Your email address" htmlFor="delete-account-proof" wrongAs={wrong && "delete-account-error"} hint={`Type ${user.email} to confirm.`}>
              <Input ref={field} id="delete-account-proof" type="email" required value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
            </Field>
          )}
          {error && <FormError id="delete-account-error">{error}</FormError>}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="danger" loading={busy}><TrashIcon />Delete my account</Button>
            <Button variant="secondary" onClick={keep} disabled={busy}>Keep my account</Button>
          </div>
        </form>
      )}
    </Panel>
  );
}
