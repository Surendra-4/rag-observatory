"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Input";
import { ApiError, authApi } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { safeNext } from "@/lib/utils/paths";
import { SocialButtons } from "./SocialButtons";

type Mode = "login" | "signup";

export function AuthCard({ mode }: { mode: Mode }) {
  const router = useRouter();
  const params = useSearchParams();
  const { login, signup } = useAuth();

  const [providers, setProviders] = React.useState<{ google: boolean; github: boolean }>({
    google: false,
    github: false,
  });
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    authApi
      .getProviders()
      .then((p) => setProviders({ google: p.google, github: p.github }))
      .catch(() => {});
  }, []);

  // Surface OAuth errors bounced back as ?error=...
  React.useEffect(() => {
    const e = params.get("error");
    if (e) setError(oauthErrorMessage(e));
  }, [params]);

  const submit: React.FormEventHandler = async (ev) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "signup") await signup(email, password, name || undefined);
      else await login(email, password);
      router.replace(safeNext(params.get("next")));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const isSignup = mode === "signup";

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
          <Field label="Email" htmlFor="email">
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
          {error && <FormError>{error}</FormError>}
          <Button type="submit" loading={busy} className="w-full">{isSignup ? "Create account" : "Sign in"}</Button>
        </form>
      </div>

      <p className="mt-8 text-fg-muted">
        {isSignup ? "Already have an account? " : "New to VectorFlow? "}
        <Link href={isSignup ? "/login" : "/signup"} className="link">{isSignup ? "Sign in" : "Create an account"}</Link>
      </p>
    </div>
  );
}

export function FormError({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="rounded border border-danger/50 bg-danger/10 px-4 py-3 font-medium">{children}</p>;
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
