"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { NOT_AN_ADDRESS, whyNot } from "@/components/auth/whyNot";
import { WRAP } from "@/components/layout/wrap";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Field, Input } from "@/components/ui/Input";
import { ApiError, newsletterApi } from "@/lib/api";
import { useAuth } from "@/lib/auth/AuthContext";
import { NEWSLETTER_FROM_AGE } from "@/lib/site";
import { useNewsletterOffered } from "./useOffered";

/** Said once the address is sent, whether or not it was new: the server answers the same, so that nobody learns who asked. */
export const SENT = "Check your mail and press the button in it. If nothing comes, look in spam.";

/** How far below the screen the place of the form begins to count: there is time to ask before someone gets there. */
const NEAR = "100% 0px";

function useNear(): [boolean, (place: HTMLElement | null) => void] {
  const [near, setNear] = React.useState(false);
  const watch = React.useCallback((place: HTMLElement | null) => {
    if (!place) return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setNear(true); }, { rootMargin: NEAR });
    observer.observe(place);
    return () => observer.disconnect();
  }, []);
  return [near, watch];
}

type Look = {
  /** Around the whole part, such as the rule and the room above it. */
  className?: string;
  /** Around what is in it, where the part runs across the page and its words do not. */
  within?: string;
};

/**
 * The form to ask for new findings by mail, for whoever is not signed in: who is has the switch on the Account page. It is
 * there only where the server says that it mails findings. A place that is far down a page asks about that only when it comes
 * near, so that a page asks the server nothing for a form that nobody sees.
 */
export function AskForm(look: Look) {
  const { ready, status } = useAuth();
  const visitor = ready && status === "anonymous";
  const [near, watch] = useNear();
  const offered = useNewsletterOffered(visitor && near);
  if (!visitor || offered === false) return null;
  return offered ? <Form {...look} /> : <div ref={watch} />;
}

/** Pages that have the form just above the foot, or where it would be beside the point: the pages a mail leads to. */
const OWN_FORM = /^\/(findings(\/[^/]+)?|newsletter\/.*)$/;

/** The form at the foot of a page for visitors, unless the page has one of its own: two of them under each other would be one too many. */
export function FootForm() {
  const path = usePathname();
  if (path && OWN_FORM.test(path)) return null;
  return <AskForm className="border-b border-border py-9" within={WRAP} />;
}

function Form({ className, within }: Look) {
  const id = React.useId();
  const [email, setEmail] = React.useState("");
  const [sent, setSent] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [badAddress, setBadAddress] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const going = React.useRef(false);
  const said = React.useRef<HTMLParagraphElement>(null);
  // The button that was pressed goes with the form, so the keyboard and a screen reader are taken to what came of it.
  React.useEffect(() => { if (sent) said.current?.focus(); }, [sent]);

  const submit: React.FormEventHandler = async (e) => {
    e.preventDefault();
    if (going.current) return;
    going.current = true;
    setBusy(true);
    setError(null);
    setBadAddress(false);
    try {
      await newsletterApi.ask(email);
      setSent(true);
    } catch (e) {
      // A browser takes some addresses that the server does not, such as one without a dot, and the server's words for
      // that are not meant for people.
      setBadAddress(e instanceof ApiError && e.code === "validation_error");
      setError(e instanceof ApiError && e.code === "validation_error"
        ? NOT_AN_ADDRESS
        : whyNot(e, "We can’t say whether your address arrived. Please try again."));
    } finally {
      going.current = false;
      setBusy(false);
    }
  };

  return (
    // Named otherwise than its title: the Privacy page has a part of that very name, and two landmarks of one name cannot be told apart.
    <section aria-label="Sign up for new findings" className={className}>
      <div className={within}>
        <div className="max-w-[35rem]">
          <h2 className="font-display text-2xl leading-tight tracking-[-0.01em]">New findings by mail</h2>
          {sent ? (
            <p ref={said} role="status" tabIndex={-1} className="mt-2 text-pretty focus:outline-none">{SENT}</p>
          ) : (
            <>
              <p className="mt-1.5 text-pretty text-fg-muted">When I publish a finding, I mail it to you. A few a month at most.</p>
              <form onSubmit={submit} className="mt-4 flex flex-wrap items-end gap-3">
                <Field label="Your email address" htmlFor={`${id}-email`} wrongAs={badAddress && `${id}-error`} className="min-w-0 flex-1 basis-60">
                  <Input id={`${id}-email`} type="email" name="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </Field>
                {/* As high as the field beside it. */}
                <Button type="submit" variant="secondary" loading={busy} className="min-h-[2.875rem] max-sm:w-full">Send me new findings</Button>
              </form>
              {error && <div className="mt-3"><FormError id={`${id}-error`}>{error}</FormError></div>}
              <p className="mt-3 text-pretty text-sm text-fg-muted">
                For people of {NEWSLETTER_FROM_AGE} and over. Nothing is sent until you press the button in the first mail. Every mail has a link to stop them.{" "}
                <Link href="/privacy#mail" className="link relative before:absolute before:-inset-x-2 before:-inset-y-2.5">Privacy</Link>
              </p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
