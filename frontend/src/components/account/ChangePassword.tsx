"use client";

import * as React from "react";
import { FormError } from "@/components/auth/AuthCard";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Input";
import { Panel } from "@/components/ui/Page";
import { useToast } from "@/components/ui/Toast";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";

/** The server's own words, except where they are not meant for people. */
function problem(e: unknown): string {
  if (!(e instanceof ApiError)) return "Your password could not be changed. Try again.";
  if (e.code === "validation_error") {
    const errors = e.details?.errors as Array<{ type?: string }> | undefined;
    return errors?.some((x) => x.type === "string_too_long")
      ? "That password is too long. Use at most 72 characters."
      : "The new password needs at least 8 characters.";
  }
  if (e.code === "network_error") return "The server could not be reached. Check your connection and try again.";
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

  const submit: React.FormEventHandler = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await changePassword(current, next);
      setCurrent("");
      setNext("");
      setShown(false);
      toast("Password changed");
    } catch (err) {
      setError(problem(err));
    } finally {
      setBusy(false);
    }
  };

  const type = shown ? "text" : "password";
  return (
    <Panel id="password" title="Change password" description="You stay signed in here. Everywhere else you will need the new password.">
      <form onSubmit={submit} className="space-y-5">
        <Field label="Current password" htmlFor="current-password">
          <Input id="current-password" type={type} required value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
        </Field>
        <Field label="New password" htmlFor="new-password" hint="At least 8 characters.">
          <Input id="new-password" type={type} required minLength={8} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
        </Field>
        <label className="flex w-fit cursor-pointer items-center gap-3">
          <input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} className="h-4 w-4 shrink-0" />
          Show passwords
        </label>
        {error && <FormError>{error}</FormError>}
        <Button type="submit" loading={busy}>Change password</Button>
      </form>
    </Panel>
  );
}
