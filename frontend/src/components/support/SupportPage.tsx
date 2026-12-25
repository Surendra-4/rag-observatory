import Link from "next/link";
import { Part } from "@/components/about/AboutPage";
import { CopyButton } from "@/components/ui/CodeBlock";
import { buttonClass } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/Page";
import { MAKER, SITE_NAME } from "@/lib/site";
import type { WaysToGive } from "@/lib/support";
import { UpiCode } from "./UpiCode";

/** What the money is for, as far as the owner has said it. Also what a search result and a shared link say of the page. */
export const WHY = `${SITE_NAME} is free to use, and running it costs money. If you want to give something, this page says how.`;

/**
 * How to give something to the site, by the ways that are set (`lib/support.ts`) and no other. The page only leads there: it has
 * no form, loads nothing from another site and keeps nothing. It makes no promise of what a gift does, and says nothing of tax.
 */
export function SupportPage({ ways: { github, upi } }: { ways: WaysToGive }) {
  return (
    <>
      <PageHeader title="Support" description={WHY} />
      <Part id="whose" title="Where it goes">
        <p>What you give goes to me, {MAKER.name}. I make the site, and <Link href={MAKER.page} className="link">About</Link> says how to reach me.</p>
        <p>Giving changes nothing about what you can do on the site.</p>
      </Part>
      {github && (
        <Part id="github" title="With GitHub Sponsors">
          <p>You choose how much on my page there. You need a GitHub account for it.</p>
          <p><a href={github} rel="noopener noreferrer" className={buttonClass()}>Open GitHub Sponsors</a></p>
        </Part>
      )}
      {upi && (
        <Part id="upi" title="With UPI">
          <p>Scan this code with your UPI app, or pay to the UPI ID below it. You need an account with a bank in India for it.</p>
          <UpiCode upi={upi} />
          <p className="flex flex-wrap items-center gap-x-4 gap-y-2"><code className="min-w-0 font-mono text-base [overflow-wrap:anywhere]">{upi.id}</code><CopyButton text={upi.id} /></p>
          <p>Your app shows the name <b className="font-semibold">{upi.name}</b> before you pay. If it shows another one, do not pay.</p>
        </Part>
      )}
      <Part id="learns" title="What the site learns of it">
        <p>Nothing. The site takes no payment itself, and is not told of a gift.</p>
        <p>The service that you pay with has its own rules. By those it may tell me who gave and how much.</p>
      </Part>
    </>
  );
}
