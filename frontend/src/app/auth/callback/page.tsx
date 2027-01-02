"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthShell, SheetTitle } from "@/components/auth/AuthShell";
import { buttonClass } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { useWrittenAgain } from "@/components/ui/useWrittenAgain";
import { useAuth } from "@/lib/auth/AuthContext";
import { justMade } from "@/lib/auth/justMade";
import { answersOAuth, wantedByOAuth } from "@/lib/auth/oauthTab";
import { signInPage } from "@/lib/auth/signInPage";
import { AFTER_SIGN_IN, FIRST_STEP } from "@/lib/utils/paths";

/**
 * Where Google and GitHub sign-in ends. The token arrives in the URL fragment,
 * which never reaches a server, and is dropped from history straight away. It is
 * taken only as the answer to a sign-in that this tab began: anyone can send a
 * link to this page with a token of their own in it.
 */
export default function AuthCallbackPage() {
  const router = useRouter();
  const { adoptToken, user } = useAuth();
  /** Where the sign-in leads, once it has been taken. */
  const [leadsTo, setLeadsTo] = React.useState<string | null>(null);
  /** Set once it is refused: where that sign-in was to lead, for the next try. */
  const [refused, setRefused] = React.useState<string | null>(null);
  /** The address can be read once: after that the token is gone from it, and the sign-in is over. */
  const read = React.useRef(false);
  const written = useWrittenAgain();

  React.useEffect(() => {
    if (read.current) return;
    read.current = true;
    const answer = new URLSearchParams(window.location.hash.slice(1));
    // The entry stays the router's own, or Back would not lead to this page.
    window.history.replaceState(window.history.state, "", window.location.pathname);
    const token = answer.get("access_token");
    const asked = answersOAuth(answer.get("tab"));
    const wanted = wantedByOAuth(); // whatever comes of it: a later sign-in has a wanted place of its own
    if (token && asked) void adoptToken(token).then(() => setLeadsTo(wanted));
    else setRefused(wanted);
  }, [adoptToken]);

  // A new account that was on its way nowhere goes to where its first thing is done.
  React.useEffect(() => {
    if (leadsTo) router.replace(leadsTo === AFTER_SIGN_IN && user && justMade(user) ? FIRST_STEP : leadsTo);
  }, [leadsTo, user, router]);

  if (refused) return <Refused wanted={refused} />;
  return (
    <AuthShell>
      <p role="status" className="text-center font-display text-2xl leading-snug"><span key={written}>Signing you in</span></p>
      <div aria-hidden="true" className="waiting mx-auto mt-5 h-1 w-40" />
    </AuthShell>
  );
}

/** Whoever was signed in before still is. */
function Refused({ wanted }: { wanted: string }) {
  const { status, ready, user } = useAuth();
  const member = status === "authenticated" && user;
  return (
    <AuthShell>
      <SheetTitle>This sign-in was not used</SheetTitle>
      <div className="mt-5">
        <FormError>
          It did not start in this tab, so it could belong to someone else. If you pressed the button for Google or GitHub yourself, please press it again.
        </FormError>
      </div>
      {ready && (
        <>
          {member && <p className="mt-4">You are still signed in as <span className="break-words font-semibold">{user.email}</span>.</p>}
          <Link href={member ? AFTER_SIGN_IN : signInPage("/login", wanted)} className={buttonClass({}, "mt-6 w-full")}>{member ? "Continue" : "Sign in"}</Link>
        </>
      )}
    </AuthShell>
  );
}
