"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { SheetFoot, SheetTitle } from "@/components/auth/AuthShell";
import { whyNot } from "@/components/auth/whyNot";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { ApiError, newsletterApi } from "@/lib/api";
import { CONFIRM_TITLE, STOP_TITLE } from "./words";

/*
 * The two pages that the links in a mail lead to. Arriving changes nothing: mail scanners open every link they see. Only the
 * press sends the token, with a POST.
 */

/** The way on, once there is nothing left to press. */
const TO_FINDINGS = <Link href="/findings" className="link py-1">Read the findings</Link>;

function Sheet({ title, intro, press, done, unusable, failed, after, send }: {
  title: string;
  intro?: string;
  /** What the button says. */
  press: string;
  /** What is said once the server has done it. */
  done: string;
  /** What is said of an address without a token: the link was cut, or typed by hand. */
  unusable: React.ReactNode;
  /** What is said where the server gave no words of its own. */
  failed: string;
  /** Under the sheet's rule: the way on, when it is done and when the link does not work. */
  after: { done?: React.ReactNode; unusable: React.ReactNode };
  send: (token: string) => Promise<unknown>;
}) {
  const token = useSearchParams().get("t");
  const [came, setCame] = React.useState<{ words: React.ReactNode; foot?: React.ReactNode } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const going = React.useRef(false);
  const said = React.useRef<HTMLParagraphElement>(null);
  // The button goes with the answer, so the keyboard and a screen reader are taken to what it says.
  React.useEffect(() => { if (came) said.current?.focus(); }, [came]);
  const now = token ? came : { words: unusable, foot: after.unusable };

  const onPress = async () => {
    if (going.current || !token) return;
    going.current = true;
    setBusy(true);
    setError(null);
    try {
      await send(token);
      setCame({ words: done, foot: after.done });
    } catch (e) {
      // A link the server turns down stays turned down: pressing again would change nothing. A token it cannot even read is
      // no link of its own, and its words for that are not meant for people.
      if (e instanceof ApiError && e.code === "invalid_link") setCame({ words: e.message, foot: after.unusable });
      else if (e instanceof ApiError && e.code === "validation_error") setCame({ words: unusable, foot: after.unusable });
      else setError(whyNot(e, failed));
    } finally {
      going.current = false;
      setBusy(false);
    }
  };

  return (
    <div>
      <SheetTitle>{title}</SheetTitle>
      {now ? (
        <>
          <p ref={said} role="status" tabIndex={-1} className="mt-4 text-pretty focus:outline-none">{now.words}</p>
          {now.foot && <SheetFoot>{now.foot}</SheetFoot>}
        </>
      ) : (
        <>
          {intro && <p className="mt-2 text-pretty text-fg-muted">{intro}</p>}
          {error && <div className="mt-4"><FormError>{error}</FormError></div>}
          <Button className="mt-6 w-full" loading={busy} onClick={() => void onPress()}>{press}</Button>
        </>
      )}
    </div>
  );
}

export function ConfirmSignup() {
  return (
    <Sheet
      title={CONFIRM_TITLE} intro="Press the button and I mail you each new finding." press="Yes, send me new findings"
      done="Done. You get the next finding by mail."
      unusable="This link does not work. Open it again from the mail, or ask for new findings again."
      failed="We can’t say whether that arrived. Please press the button again."
      after={{ done: TO_FINDINGS, unusable: TO_FINDINGS }}
      send={newsletterApi.confirm}
    />
  );
}

export function StopMails() {
  return (
    <Sheet
      title={STOP_TITLE} press="Stop them"
      done="Done. You get no more of these mails. A code to sign up, or a link for a new password, still comes when you ask for one."
      unusable="This link does not work. Use the link in one of the mails, or the switch on your Account page."
      failed="We can’t say whether that arrived. Please press the button again."
      after={{ unusable: <Link href="/account" className="link py-1">Your account</Link> }}
      send={newsletterApi.stop}
    />
  );
}
