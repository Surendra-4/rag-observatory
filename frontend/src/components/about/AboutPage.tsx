import * as React from "react";
import Link from "next/link";
import { REPO } from "@/components/layout/SiteFooter";
import { PageHeader } from "@/components/ui/Page";
import { MAKER, SITE_NAME_IN_A_SENTENCE, handleOf } from "@/lib/site";
import { SUPPORT, waysToGive } from "@/lib/support";

/** The first sentence of the page, and of what a search result says of it. */
export const WHO = `I am ${MAKER.name}, and I make ${SITE_NAME_IN_A_SENTENCE}, a study platform for retrieval-augmented generation (RAG).`;

/**
 * Who makes the site, in their own words, and what it is. What it says of the site is what the README and the code say; of
 * the person it says no more than `MAKER` holds, and anything else is theirs to add. `contact` is the address that the
 * Privacy page gives (NEXT_PUBLIC_CONTACT_EMAIL): of whoever runs this copy, so it is not called the maker's.
 */
export function AboutPage({ contact }: { contact?: string | null }) {
  const email = contact?.trim() || null;
  return (
    <>
      <PageHeader title="About" description={WHO} />
      <Part id="what" title="What it is, and for whom">
        <p>
          In RAG, a program finds the passages that fit a question, and a language model answers from them.
          Here you add your own files, ask them questions, and can open every step between a question and its answer.
          You can also build your own indexes and measure them.
        </p>
        <p>
          It is for people who want to understand RAG by using it: students, developers, anyone curious.
          You do not need to know the vocabulary to start. <Link href="/learn" className="link">How it works</Link> and <Link href="/findings" className="link">Findings</Link> are open to everyone.
          For files of your own you make an account.
        </p>
        {waysToGive() && <p>The site is free to use, and if you want to give something, <Link href={SUPPORT} className="link">Support</Link> says how.</p>}
      </Part>
      <Part id="findings" title="How the findings are made">
        <p>
          Each finding answers one question about retrieval with an experiment on this site’s own pipeline.
          A script runs the experiment and writes what it measured to a results file, and every number in the post comes from that file.
          Each post says how it was measured and where it could be wrong.
        </p>
        <p>The <a href={`${REPO}/tree/main/scripts/findings`} className="link">scripts</a> and the results files are public, so you can run an experiment again and compare.</p>
      </Part>
      <Part id="code" title="The code is public">
        <p>
          The code of the site and its server is at <a href={REPO} className="link inline-block max-w-full [overflow-wrap:anywhere]">{REPO.replace("https://", "")}</a>, under the <a href={`${REPO}/blob/main/LICENSE`} className="link">MITNC-1.1 license</a>.
          You can read it, change it, and run all of it on your own computer.
        </p>
      </Part>
      <Part id="reach" title="How to reach me">
        <p>I am <a href={MAKER.github} rel="me" className="link">{handleOf(MAKER.github)}</a> on GitHub and <a href={MAKER.x} rel="me" className="link">@{handleOf(MAKER.x)}</a> on X.</p>
        <p>
          If you find a mistake in a post or on the site, please <a href={`${REPO}/issues`} className="link">open an issue</a> in the repository. You need a GitHub account for that.
          {email && <> The contact address of this site is <a href={`mailto:${email}`} className="link [overflow-wrap:anywhere]">{email}</a>.</>}
        </p>
      </Part>
    </>
  );
}

/** One part, set as on the home page: its title at the left, and the text beside it. */
export function Part({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="grid gap-x-14 gap-y-4 border-t border-border pb-12 pt-8 min-[56.3125rem]:grid-cols-[20.625rem_minmax(0,1fr)] xl:gap-x-20">
      <h2 id={id} className="text-balance font-display text-[1.75rem] leading-tight tracking-[-0.012em] sm:text-[2rem]">{title}</h2>
      <div className="reading space-y-4 text-pretty min-[56.3125rem]:pt-1.5">{children}</div>
    </section>
  );
}
