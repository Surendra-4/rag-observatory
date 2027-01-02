"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { FormError } from "@/components/ui/FormError";
import { Field, Input } from "@/components/ui/Input";
import { useToast } from "@/components/ui/Toast";
import { Panel } from "@/components/ui/Page";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { refusedFields } from "@/components/auth/whyNot";

const ERROR_ID = "password-error";

/** Which of the two fields a refusal is about (src/auth/service.py): it is marked, and named by it. */
function atFault(e: unknown): "current" | "new" | null {
  const code = e instanceof ApiError ? e.code : "";
  if (code === "invalid_credentials") return "current";
  if (code === "password_blank" || code === "password_too_long") return "new";
  if (code === "validation_error") return refusedFields(e).includes("current_password") ? "current" : "new";
  return null;
}

/** The server's own words, except where they are not meant for people. */
function problem(e: unknown): string {
  if (!(e instanceof ApiError)) return "Your password could not be changed. Try again.";
  // It may have been changed all the same, and that ends the session this page still has.
  if (e.unanswered) return "No answer came from the server. Check your connection, then reload this page: if you have to sign in again, your password was changed, so use the new one.";
  if (e.code === "validation_error") {
    const errors = e.details?.errors as Array<{ type?: string }> | undefined;
    return errors?.some((x) => x.type === "string_too_long")
      ? "That password is too long. Use at most 72 characters."
      : "The new password needs at least 8 characters.";
  }
  return e.message;
}

export function ChangePassword() {
  const { changePassword } = useAuth();
  const toast = useToast();
  const [current, setCurrent] = React.useState("");
  const [next, setNext] = React.useState("");
  const [shown, setShown] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [fault, setFault] = React.useState<"current" | "new" | null>(null);

  const submit: React.FormEventHandler = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFault(null);
    try {
      await changePassword(current, next);
      setCurrent("");
      setNext("");
      setShown(false);
      toast("Password changed");
    } catch (err) {
      setError(problem(err));
      setFault(atFault(err));
    } finally {
      setBusy(false);
    }
  };

  const type = shown ? "text" : "password";
  return (
    <Panel id="password" title="Change password" description="You stay signed in here. Everywhere else you will need the new password.">
      <form onSubmit={submit} className="space-y-5">
        <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
          <Field label="Current password" htmlFor="current-password" wrongAs={fault === "current" && ERROR_ID}>
            <Input id="current-password" type={type} required value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
          </Field>
          <Field label="New password" htmlFor="new-password" hint="At least 8 characters." wrongAs={fault === "new" && ERROR_ID}>
            <Input id="new-password" type={type} required minLength={8} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
          </Field>
        </div>
        {error && <FormError id={ERROR_ID}>{error}</FormError>}
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
          <Checkbox label="Show passwords" checked={shown} onChange={setShown} className="w-fit" />
          <Button type="submit" loading={busy}>Change password</Button>
        </div>
      </form>
    </Panel>
  );
}
