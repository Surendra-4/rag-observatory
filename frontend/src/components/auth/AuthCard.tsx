"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button, buttonClass } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Field, Input } from "@/components/ui/Input";
import { ApiError, authApi } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { signedInHereBefore } from "@/lib/auth/beenHere";
import { wantedByOAuth } from "@/lib/auth/oauthTab";
import { signInPage } from "@/lib/auth/signInPage";
import { keepWaitingSignup, readWaitingSignup, type WaitingSignup } from "@/lib/auth/waitingSignup";
import type { SignInAsBuilt } from "@/lib/serverAsBuilt";
import { cn } from "@/lib/utils/cn";
import { AFTER_SIGN_IN, FIRST_STEP, safeNext } from "@/lib/utils/paths";
import { SheetFoot, SheetTitle } from "./AuthShell";
import { ConfirmEmail } from "./ConfirmEmail";
import { CountsLine } from "./CountsLine";
import { SHEETS } from "./sheets";
import { SocialButtons } from "./SocialButtons";
import { TermsLine } from "./TermsLine";
import { whyAccount } from "./whyAccount";
import { NOT_AN_ADDRESS, refusedFields, whyNot } from "./whyNot";

type Mode = "login" | "signup";

const ERROR_ID = "sign-error";
const NOTE_ID = "sign-note";
/** Nothing else signs anyone in while a sheet to sign in on is open, but for itself, and it leaves the sheet then. */
const unchanging = () => () => {};

/** The fields a refusal of the app is about (src/auth/service.py, src/auth/signups.py): they are marked, and named by it. */
function atFault(e: unknown): readonly string[] {
  const code = e instanceof ApiError ? e.code : "";
  if (code === "invalid_credentials") return ["email", "password"];
  if (code === "email_taken" || code === "invalid_email") return ["email"];
  if (code === "password_blank" || code === "password_too_long") return ["password"];
  if (code === "wrong_code" || code === "code_format" || code === "code_over") return ["code"];
  return refusedFields(e);
}

/** `asBuilt`: what the server offers, as far as the build of the site knew it. Its own answer comes after that, and counts. */
export function AuthCard({ mode, asBuilt = null }: { mode: Mode; asBuilt?: SignInAsBuilt | null }) {
  const router = useRouter();
  const params = useSearchParams();
  const { login, signup, confirmSignup } = useAuth();
  const isSignup = mode === "signup";
  const next = params.get("next");
  /** Why the page they were on their way to needs an account, said over the form that makes one. */
  const why = isSignup ? whyAccount(next) : null;
  /** On the sheet to sign in on, where nobody has signed in on this browser: "Welcome back" is not said to them, and the way
      to an account stands over the form, in the place of a line of the same length. The server draws the sheet as for one who has. */
  const stranger = !React.useSyncExternalStore(unchanging, signedInHereBefore, () => true) && !isSignup;
  /** A new account that was on its way nowhere goes to where its first thing is done. */
  const destination = () => {
    const to = safeNext(next);
    return isSignup && to === AFTER_SIGN_IN ? FIRST_STEP : to;
  };

  // Until the server has said that it does not count how it is used, whoever signs up is told that it does.
  const [providers, setProviders] = React.useState(asBuilt ?? { google: false, github: false, confirms: false, counts: true });
  /** The server did not say which of them there are. */
  const [unsaid, setUnsaid] = React.useState(false);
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
  const [fault, setFault] = React.useState<readonly string[]>([]);
  /** The field the keyboard goes to when the form comes back in the place of the code's sheet. */
  const [returnTo, setReturnTo] = React.useState<"email" | "password" | null>(null);
  const emailField = React.useRef<HTMLInputElement>(null);
  const passwordField = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (!returnTo || waiting) return;
    (returnTo === "email" ? emailField : passwordField).current?.focus();
    setReturnTo(null);
  }, [returnTo, waiting]);

  const askForProviders = React.useCallback(() => {
    setUnsaid(false);
    authApi.getProviders().then(
      (p) => setProviders({ google: p.google, github: p.github, confirms: p.confirm_email === true, counts: p.usage_counted === true }),
      () => setUnsaid(true),
    );
  }, []);
  React.useEffect(askForProviders, [askForProviders]);

  // A reload while the code was being looked up in the mail.
  React.useEffect(() => { if (isSignup) setWaiting(readWaitingSignup()); }, [isSignup]);

  // Google or GitHub, cancelled or failed, leads back here with ?error=... and without the place it was to lead to. This tab
  // kept that, so it goes into the address again, for whichever way they sign in now.
  React.useEffect(() => {
    const e = params.get("error");
    if (!e) return;
    setError(oauthErrorMessage(e));
    const page = isSignup ? "/signup" : "/login";
    const wanted = signInPage(page, wantedByOAuth());
    if (!next && wanted !== page) router.replace(`${wanted}&error=${encodeURIComponent(e)}`);
  }, [params, next, isSignup, router]);

  /** Runs one step, and goes on to the app once it has signed the person in (`true`). */
  const attempt = async (step: () => Promise<boolean>) => {
    setBusy(true);
    setError(null);
    setFault([]);
    setNote(null);
    try {
      if (await step()) router.replace(destination());
    } catch (e) {
      setError(refusedFields(e).includes("email") ? NOT_AN_ADDRESS : whyNot(e, "Something went wrong. Please try again."));
      setFault(atFault(e));
    } finally {
      setBusy(false);
    }
  };

  const waitFor = (code: WaitingSignup | null) => { keepWaitingSignup(code); setWaiting(code); };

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
      setFault([]);
      setNote(why);
      setReturnTo(why ? "password" : "email");
    };
    const sendAgain = async () => {
      setSentAgain(false); // and not said of this one before it has gone out
      setSending(true);
      await create();
      setSending(false);
    };
    return (
      <ConfirmEmail
        waiting={waiting} error={error} wrong={fault.includes("code")} busy={busy && !sending} sending={sending} sentAgain={sentAgain}
        onConfirm={(code) => void attempt(async () => { await confirmSignup(waiting.id, code); keepWaitingSignup(null); return true; })}
        // After a reload the password is gone from here, and it was never kept anywhere else.
        onSendAgain={() => (password ? void sendAgain() : back("Type your password again, and we’ll send you a new code."))}
        onChangeAddress={() => back(null)}
      />
    );
  }

  return (
    <div>
      <SheetTitle>{stranger ? "Sign in" : SHEETS[mode].title}</SheetTitle>
      <p className="mt-2 text-fg-muted">{stranger ? <>New here? <Link href={signInPage("/signup", next)} className="link">Create an account</Link>. It costs nothing.</> : SHEETS[mode].line}</p>
      {why && (
        <p className="mt-4 rounded-card border border-border bg-surface-raised px-4 py-3">
          {why} It costs nothing.{" "}
          <span className="whitespace-nowrap">Already have an account? <Link href={signInPage("/login", next)} className="link">Sign in</Link></span>
        </p>
      )}

      <div className="mt-6 space-y-5">
        <SocialButtons google={providers.google} github={providers.github} next={next}>
          {/* Whoever has no account yet gets one with these on either page. The sign-up page says it under its form, for every way to sign up. */}
          {!isSignup && <TermsLine />}
          {!isSignup && providers.counts && <CountsLine />}
        </SocialButtons>
        {unsaid && (
          <p role="status" className="text-sm text-fg-muted">
            We could not check whether you can use Google or GitHub here. <button type="button" onClick={askForProviders} className="link">Try again</button>
          </p>
        )}

        <form onSubmit={submit} className="space-y-4">
          {isSignup && (
            <Field label="Name" htmlFor="name">
              <Input id="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
            </Field>
          )}
          <Field label="Email" htmlFor="email" wrongAs={fault.includes("email") && ERROR_ID} hint={isSignup && providers.confirms ? "We’ll send a code there to confirm it’s yours." : undefined}>
            <Input ref={emailField} id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          </Field>
          <Field label="Password" htmlFor="password" wrongAs={fault.includes("password") && ERROR_ID} hint={isSignup ? "At least 8 characters." : undefined}>
            <Input
              ref={passwordField} id="password" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)}
              autoComplete={isSignup ? "new-password" : "current-password"}
              {...(note ? { "aria-describedby": cn(NOTE_ID, isSignup && "password-hint") } : {})}
            />
          </Field>
          {note && <p id={NOTE_ID} role="status" className="font-medium">{note}</p>}
          {error && <FormError id={ERROR_ID}>{error}</FormError>}
          <Button type="submit" loading={busy} className="!mt-6 w-full">{isSignup ? "Create account" : "Sign in"}</Button>
          {/* After the button, so that the Tab key leads through the form as it is filled in. */}
          {!isSignup && <p className="text-center text-[0.9375rem]"><Link href={signInPage("/reset", next)} className="link relative before:absolute before:-inset-x-3 before:-inset-y-2.5">Forgot your password?</Link></p>}
        </form>
        {isSignup && <TermsLine />}
        {isSignup && providers.counts && <CountsLine />}
      </div>

      {/* The header has only the way to sign in, so the way to an account is a button here. Where the sheet says why an account is
          needed, the way back to one stands there instead, above the fold. */}
      {!why && (
        <SheetFoot>
          {isSignup ? "Already have an account? " : "New to the RAG Observatory? "}
          <Link href={signInPage(isSignup ? "/login" : "/signup", next)} className={isSignup ? "link whitespace-nowrap" : buttonClass({ variant: "secondary" }, "mt-3 w-full")}>{isSignup ? "Sign in" : "Create an account"}</Link>
        </SheetFoot>
      )}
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
    // A first sign-in through Google or GitHub would have made an account where none are offered (src/where_offered.py).
    case "not_offered_here":
      return "Accounts are not offered where you are. The pages to read are open.";
    default:
      return "Sign-in failed. Please try again.";
  }
}
