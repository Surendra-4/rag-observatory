"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Field, Input } from "@/components/ui/Input";
import { ApiError, authApi } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { APP_HOME } from "@/lib/utils/paths";

export function ResetCard() {
  const token = useSearchParams().get("token");
  return token ? <ConfirmReset token={token} /> : <RequestReset />;
}

function Frame({ title, intro, children }: { title: string; intro: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div>
      <h1 className="text-3xl font-extrabold tracking-[-0.02em]">{title}</h1>
      <p className="mt-2 text-fg-muted">{intro}</p>
      {children}
      <Link href="/login" className="link mt-8 inline-block">Back to sign in</Link>
    </div>
  );
}

function RequestReset() {
  const [email, setEmail] = React.useState("");
  const [sent, setSent] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  // Until the server says otherwise the form shows, as it does where email is set up.
  const [possible, setPossible] = React.useState(true);

  React.useEffect(() => {
    authApi.getProviders().then((p) => setPossible(p.password_reset !== false)).catch(() => {});
  }, []);

  const submit: React.FormEventHandler = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await authApi.resetRequest(email);
    } catch {
      // Same screen either way: never reveal whether the account exists.
    } finally {
      setSent(true);
      setBusy(false);
    }
  };

  if (!possible) {
    // Saying "a link is on its way" here would be untrue: this server cannot send one.
    return <Frame title="Reset your password" intro="This server can’t send password reset emails yet. Ask whoever runs it for help. If you are still signed in on another device, you can change your password there under Account." />;
  }
  if (sent) {
    return <Frame title="Check your email" intro={<>If <span className="font-semibold text-fg">{email}</span> has an account, a link to set a new password is on its way.</>} />;
  }
  return (
    <Frame title="Reset your password" intro="Enter your email and we’ll send you a link to set a new one.">
      <form onSubmit={submit} className="mt-8 space-y-5">
        <Field label="Email" htmlFor="email"><Input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></Field>
        <Button type="submit" loading={busy} className="w-full">Send the link</Button>
      </form>
    </Frame>
  );
}

function ConfirmReset({ token }: { token: string }) {
  const router = useRouter();
  const { adoptToken } = useAuth();
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const submit: React.FormEventHandler = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await authApi.resetConfirm(token, password);
      await adoptToken(res.access_token);
      router.replace(APP_HOME);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Your password couldn’t be changed. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Frame title="Set a new password" intro="You’ll be signed in straight after.">
      <form onSubmit={submit} className="mt-8 space-y-5">
        <Field label="New password" htmlFor="password" hint="At least 8 characters.">
          <Input id="password" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </Field>
        {error && <FormError>{error}</FormError>}
        <Button type="submit" loading={busy} className="w-full">Save password</Button>
      </form>
    </Frame>
  );
}
