"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button, buttonClass } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Field, Input } from "@/components/ui/Input";
import { ApiError, authApi } from "@/lib/api";
import { signInPage } from "@/lib/auth/signInPage";
import { SheetFoot, SheetTitle } from "./AuthShell";
import { whyNot } from "./whyNot";

/** Why the server turned a link down, by the code of its answer (complete_password_reset in src/auth/service.py). */
const OVER: Readonly<Record<string, string>> = {
  expired_reset: "The new password was not saved: this link is too old.",
  invalid_reset: "The new password was not saved: this link was used already, or is not the newest one we sent.",
};

/** What the field for the address is about, for a screen reader that is taken straight to it. */
const INTRO_ID = "about-reset";

export function ResetCard() {
  const token = useSearchParams().get("token");
  return token ? <ConfirmReset token={token} /> : <RequestReset />;
}

function Frame({ title, intro, done, children }: {
  title: string;
  intro: React.ReactNode;
  /** Nothing is left to do here but to sign in. */
  done?: boolean;
  children?: React.ReactNode;
}) {
  const signIn = signInPage("/login", useSearchParams().get("next"));
  return (
    <div>
      <SheetTitle>{title}</SheetTitle>
      <p id={INTRO_ID} className="mt-2 text-fg-muted">{intro}</p>
      {children}
      {done ? <Link href={signIn} className={buttonClass({}, "mt-6 w-full")}>Sign in</Link> : <SheetFoot><Link href={signIn} className="link">Back to sign in</Link></SheetFoot>}
    </div>
  );
}

/** `over`: why the link that led here did not work, where one did. */
function RequestReset({ over }: { over?: string }) {
  const [email, setEmail] = React.useState("");
  const [sent, setSent] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  /** Whether this server can send the link. Until it says that it cannot, the form shows. */
  const [possible, setPossible] = React.useState<boolean | null>(null);

  const askIfPossible = React.useCallback(async () => {
    const can = (await authApi.getProviders()).password_reset !== false;
    setPossible(can);
    return can;
  }, []);
  React.useEffect(() => { askIfPossible().catch(() => {}); }, [askIfPossible]); // asked again when the form is sent, and said then

  const submit: React.FormEventHandler = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (!(possible ?? await askIfPossible())) return;
      // The server's answer, and its refusals too, are the same whether the address has an account or not.
      await authApi.resetRequest(email);
      setSent(true);
    } catch (e) {
      setError(whyNot(e, "We can’t say whether a link is on its way. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  const title = over ? "This link no longer works" : "Reset your password";
  if (possible === false) {
    // Saying "a link is on its way" here would be untrue: this server cannot send one.
    return <Frame title={title} intro={`${over ? `${over} ` : ""}This server can’t send password reset emails yet. Ask whoever runs it for help. If you are still signed in on another device, you can change your password there under Account.`} />;
  }
  if (sent) {
    return <Frame title="Check your email" intro={<>If <span className="font-semibold text-fg">{email}</span> has an account, a link to set a new password is on its way.</>} />;
  }
  return (
    <Frame title={title} intro={over ? `${over} Enter your email and we’ll send you a new one.` : "Enter your email and we’ll send you a link to set a new one."}>
      <form onSubmit={submit} className="mt-6 space-y-5">
        <Field label="Email" htmlFor="email"><Input id="email" type="email" required autoFocus={!!over} aria-describedby={over && INTRO_ID} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></Field>
        {error && <FormError>{error}</FormError>}
        <Button type="submit" loading={busy} className="w-full">Send the link</Button>
      </form>
    </Frame>
  );
}

/**
 * The link says nothing of whose it is, and anyone can send one of their own. So it signs nobody in: whoever took it for
 * theirs reads whose password they set, and their own address does not go with it when they sign in.
 */
function ConfirmReset({ token }: { token: string }) {
  /** Whose password was set. */
  const [owner, setOwner] = React.useState<string | null>(null);
  const [over, setOver] = React.useState<string | null>(null);
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const submit: React.FormEventHandler = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setOwner((await authApi.resetConfirm(token, password)).user.email);
    } catch (e) {
      if (e instanceof ApiError && Object.hasOwn(OVER, e.code)) setOver(OVER[e.code]);
      else setError(whyNot(e, "Your password couldn’t be changed. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  if (over) return <RequestReset over={over} />;
  if (owner !== null) {
    return <Frame title="Your password is changed" intro={<>Sign in as <span className="break-words font-semibold text-fg">{owner}</span> with the new one.</>} done />;
  }
  return (
    <Frame title="Set a new password" intro="Then sign in with it.">
      <form onSubmit={submit} className="mt-6 space-y-5">
        <Field label="New password" htmlFor="password" hint="At least 8 characters.">
          <Input id="password" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </Field>
        {error && <FormError>{error}</FormError>}
        <Button type="submit" loading={busy} className="w-full">Save password</Button>
      </form>
    </Frame>
  );
}
