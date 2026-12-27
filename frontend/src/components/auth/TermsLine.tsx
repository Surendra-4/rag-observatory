import Link from "next/link";
import { FROM_AGE, PARENT_AGREES_BELOW, TERMS_OF_USE } from "@/lib/site";

/**
 * Said wherever an account can be made: what they agree to, what making it confirms about their age, that an AI writes the
 * answers, and that questions go to it. The Privacy page has the rest, and names the company. It stays this short because it
 * stands in a form, between the ways to sign in: on a phone a longer one pushed the form off the screen. There is nothing to
 * tick: the account is what they press for.
 */
export function TermsLine() {
  return (
    <p className="text-sm text-fg-muted">
      <span>By making an account you agree to the <Link href={TERMS_OF_USE.page} className="link">{TERMS_OF_USE.title}</Link>.</span>{" "}
      You also confirm that you are {FROM_AGE} or over and, if under {PARENT_AGREES_BELOW}, that a parent or guardian agrees for you.
      AI, not a person, writes the answers. It can be wrong: check them. Your questions, with passages from your files, go to it: the <Link href="/privacy" className="link">Privacy page</Link> says the rest.
    </p>
  );
}
