"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Field, Input } from "@/components/ui/Input";
import { ApiError, authApi } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { keepWaitingSignup, readWaitingSignup, type WaitingSignup } from "@/lib/auth/waitingSignup";
import { safeNext } from "@/lib/utils/paths";
import { ConfirmEmail } from "./ConfirmEmail";
import { SocialButtons } from "./SocialButtons";

type Mode = "login" | "signup";

export function AuthCard({ mode }: { mode: Mode }) {
  const router = useRouter();
  const params = useSearchParams();
  const { login, signup, confirmSignup } = useAuth();
  const isSignup = mode === "signup";

  const [providers, setProviders] = React.useState({ google: false, github: false, confirms: false });
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  // Signing up, the code still to be typed. `sentAgain` once there has been more than one.
  const [waiting, setWaiting] = React.useState<WaitingSignup | null>(null);
  const [sentAgain, setSentAgain] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);

  React.useEffect(() => {
    authApi
      .getProviders()
      .then((p) => setProviders({ google: p.google, github: p.github, confirms: p.confirm_email === true }))
      .catch(() => {});
  }, []);

  // A reload while the code was being looked up in the mail.
  React.useEffect(() => { if (isSignup) setWaiting(readWaitingSignup()); }, [isSignup]);

  // Surface OAuth errors bounced back as ?error=...
  React.useEffect(() => {
    const e = params.get("error");
    if (e) setError(oauthErrorMessage(e));
  }, [params]);

  /** Runs one step, and goes on to the app once it has signed the person in (`true`). */
  const attempt = async (step: () => Promise<boolean>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      if (await step()) router.replace(safeNext(params.get("next")));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const waitFor = (next: WaitingSignup | null) => { keepWaitingSignup(next); setWaiting(next); };

  const create = () => attempt(async () => {
    const sent = await signup(email, password, name || undefined);
    if (!sent) {
      keepWaitingSignup(null);
      return true;
    }
    setSentAgain(waiting !== null);
    waitFor({ id: sent.signup_id, email: sent.email, until: Date.now() + sent.expires_in * 1000 });
    return false;
  });

  const submit: React.FormEventHandler = (ev) => {
    ev.preventDefault();
    if (isSignup) void create();
    else void attempt(async () => { await login(email, password); return true; });
  };

  if (isSignup && waiting) {
    const back = (why: string | null) => {
      if (!email) setEmail(waiting.email);
      waitFor(null);
      setSentAgain(false);
      setError(null);
      setNote(why);
    };
    const sendAgain = async () => {
      setSending(true);
      await create();
      setSending(false);
    };
    return (
      <ConfirmEmail
        waiting={waiting} error={error} busy={busy && !sending} sending={sending} sentAgain={sentAgain}
        onConfirm={(code) => void attempt(async () => { await confirmSignup(waiting.id, code); keepWaitingSignup(null); return true; })}
        // After a reload the password is gone from here, and it was never kept anywhere else.
        onSendAgain={() => (password ? void sendAgain() : back("Type your password again, and we’ll send you a new code."))}
        onChangeAddress={() => back(null)}
      />
    );
  }

  return (
    <div>
      <h1 className="text-3xl font-extrabold tracking-[-0.02em]">{isSignup ? "Create your account" : "Welcome back"}</h1>
      <p className="mt-2 text-fg-muted">
        {isSignup
          ? "Files you add are private: only you can search them."
          : "Sign in to ask a question."}
      </p>

      <div className="mt-8 space-y-5">
        <SocialButtons google={providers.google} github={providers.github} />

        <form onSubmit={submit} className="space-y-5">
          {isSignup && (
            <Field label="Name" htmlFor="name">
              <Input id="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
            </Field>
          )}
          <Field label="Email" htmlFor="email" hint={isSignup && providers.confirms ? "We’ll send a code there to confirm it’s yours." : undefined}>
            <Input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          </Field>
          <Field
            label="Password" htmlFor="password" hint={isSignup ? "At least 8 characters." : undefined}
            aside={!isSignup && <Link href="/reset" className="link text-sm">Forgot it?</Link>}
          >
            <Input
              id="password" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)}
              autoComplete={isSignup ? "new-password" : "current-password"}
            />
          </Field>
          {note && <p role="status" className="font-medium">{note}</p>}
          {error && <FormError>{error}</FormError>}
          <Button type="submit" loading={busy} className="w-full">{isSignup ? "Create account" : "Sign in"}</Button>
        </form>
      </div>

      <p className="mt-8 text-fg-muted">
        {isSignup ? "Already have an account? " : "New to the RAG Observatory? "}
        <Link href={isSignup ? "/login" : "/signup"} className="link whitespace-nowrap">{isSignup ? "Sign in" : "Create an account"}</Link>
      </p>
    </div>
  );
}

function oauthErrorMessage(code: string): string {
  switch (code) {
    case "state_mismatch":
      return "Sign-in expired or was tampered with. Please try again.";
    case "access_denied":
      return "Sign-in was cancelled.";
    case "too_many_attempts":
      return "Too many sign-in attempts. Try again in a few minutes.";
    case "provider_unavailable":
      return "That sign-in method isn't available right now.";
    default:
      return "Sign-in failed. Please try again.";
  }
}
