"use client";

import * as React from "react";
import Link from "next/link";
import { Part } from "@/components/about/AboutPage";
import { REPO } from "@/components/layout/SiteFooter";
import { PageHeader } from "@/components/ui/Page";
import type { ServerAsBuilt } from "@/lib/serverAsBuilt";
import { useHasPipelines } from "@/lib/serverSays";
import { COMPLAINT_ACKNOWLEDGED_WITHIN, COMPLAINT_DECIDED_WITHIN, FROM_AGE, MAKER, PARENT_AGREES_BELOW, RUN_BY_MAKER, TERMS_OF_USE } from "@/lib/site";
import { SUPPORT, waysToGive } from "@/lib/support";

/** Change it whenever what the page says changes: whoever goes on using the site after that day agrees to the new terms. */
const LAST_UPDATED = "27 December 2026";

/**
 * What a person may do here, and what one person who runs a site can promise. Every sentence is true of what the code does, also
 * on a copy that someone else runs: so "I" is whoever runs it, and only of the public site does the page say who that is. What
 * is kept, and where it goes, is for the Privacy page to say. No limit is given as a number, since each is a setting.
 *
 * What is about pipelines is said only where the server has them (RAG_PIPELINES__ENABLED), as on the Privacy page: as the build
 * knows it, and then as the server itself says, which is why this is code for the browser. The part on the law is there only
 * once `law` is set (NEXT_PUBLIC_TERMS_LAW): which it is, whoever runs the site has to decide. That accounts and answers are
 * offered only in some countries is said only once `roomsByCountry` is "true" (NEXT_PUBLIC_ROOMS_BY_COUNTRY): the server's check.
 *
 * What may not be done here is as wide as any one country asks, so that one list serves everywhere. It takes in every kind that
 * India's rules for a site that keeps what people add name (rule 3(1)(b) of its intermediary rules), and what they want a user
 * told may follow from breaking them.
 */
export function TermsPage({ contact, server = null, law, roomsByCountry }: {
  contact?: string | null;
  /** What its server is set to, where the build knows it. */
  server?: ServerAsBuilt | null;
  /** The country whose law applies, as it stands behind "The law of": "Norway". */
  law?: string;
  /** "true" where the server offers accounts and answers only where the chat model's company offers its service. */
  roomsByCountry?: string;
}) {
  const email = contact?.trim() || null;
  const country = law?.trim() || null;
  const byCountry = roomsByCountry?.trim() === "true";
  const pipelines = useHasPipelines() ?? server?.hasPipelines ?? false;
  return (
    <>
      <PageHeader title={TERMS_OF_USE.title} description={<>{TERMS_OF_USE.sentence}<span className="mt-2 block text-base">Last updated {LAST_UPDATED}.</span></>} />
      <Part id="who" title="Who runs the site">
        <p>
          “I” on this page is whoever runs the site you are on. At {RUN_BY_MAKER} that is one person, {MAKER.name}, who also makes it.
          A copy at another address is run by whoever set it up.
        </p>
        <p>
          {email
            ? <>To reach me, write to <a href={`mailto:${email}`} className="link [overflow-wrap:anywhere]">{email}</a>.</>
            : <>No address to write to is given here. <Link href={MAKER.page} className="link">About</Link> says how to reach the person who makes the site.</>}
        </p>
        <p>By using the site you agree to these terms. If you do not agree, please do not use it.</p>
      </Part>
      {email && (
        <Part id="complaints" title="Complaints">
          <p>
            If something is wrong with the site, or with something on it, write to <a href={`mailto:${email}`} className="link [overflow-wrap:anywhere]">{email}</a>.
            Whoever runs the site takes complaints: at {RUN_BY_MAKER} that is {MAKER.name}.
          </p>
          <p>
            I tell you within {COMPLAINT_ACKNOWLEDGED_WITHIN} that I have your complaint, and I decide it within {COMPLAINT_DECIDED_WITHIN}. It costs you nothing.
            Say what is wrong and where, so that I can find it. If I will not do what you ask, I say why.
          </p>
        </Part>
      )}
      <Part id="age" title="Who it is for">
        <p>The site is for people of {FROM_AGE} and over. If you are younger, please do not make an account. When I learn of an account of someone under {FROM_AGE}, I delete it.</p>
        <p>If you are under {PARENT_AGREES_BELOW}, ask a parent or guardian first. You may use the site only if they have agreed to these terms for you.</p>
      </Part>
      <Part id="what" title="What you get">
        <p>The site is free to use. I do not promise that it always will be.</p>
        {byCountry && <p>New accounts, and answers, are offered only in the countries where the chat model’s company offers its service. The pages to read are open everywhere.</p>}
        <p>
          It comes as it is. It can change, be slow, have mistakes in it, or be gone, for an hour or for good, and I may not say so beforehand.
          As far as the law allows, I am not liable for what you lose by that.
        </p>
        <p>Nothing on this page takes away a right that the law gives you and that terms cannot take away.</p>
        {waysToGive() && <p>If you give something to the site (<Link href={SUPPORT} className="link">Support</Link> says how), it is a gift. It buys nothing, and changes nothing about what you can do here.</p>}
      </Part>
      <Part id="use" title="What you may do here">
        <p>Use the site to learn with files of your own: add them, ask them questions, and look into every step. But please keep to this:</p>
        <ul className="list-disc space-y-3 ps-5 marker:text-border-strong">
          <li>Do nothing here that breaks a law.</li>
          <li>Add only what you have the right to add. What other people wrote or made stays theirs, and so do their copyright, patents and trade marks.</li>
          <li>Leave out other people’s personal details, unless you have the right to use them here. Never add their health details or identity numbers, or anything private about a child.</li>
          <li>
            Do not add or ask for anything that:
            <ul className="mt-3 list-[circle] space-y-2 ps-5 marker:text-border-strong">
              <li>is obscene or pornographic, sexual about a child or harmful to one, or intrudes on someone’s privacy, their body included;</li>
              <li>insults or harasses people for their gender, race or origin, or stirs up violence between religions, castes or other groups;</li>
              <li>passes you off as someone else, lies about who it is from, or is false or misleading and you know it;</li>
              <li>threatens a country’s unity, independence, defence, safety, public order or ties with other countries, or insults a nation;</li>
              <li>calls for a crime, or gets in the way of looking into one;</li>
              <li>promotes gambling, money laundering, or an online game that is not allowed or that harms its players;</li>
              <li>is a virus, or other code made to break or slow a computer.</li>
            </ul>
          </li>
          <li>Do not try to break the site, to get round its limits, or to get at the files, conversations or accounts of others. If you find a way to, tell me, and do not use it.</li>
          <li>The chat model is there for questions about the files you can search here. Do not use it for other things.</li>
        </ul>
        <p>If you break these rules, I may at once remove what breaks them, close your account, or both. I report to the authorities what the law makes me report. If what you do here breaks a law, you can be punished under it.</p>
      </Part>
      <Part id="files" title="Your files">
        <p>What you add stays yours. By adding it you let the site keep what it needs of it, and use that to do what you ask, such as finding passages and answering a question. The site uses it for nothing else.</p>
        <p>To answer a question, the site sends it to the chat model, with the passages it found. That model may be the service of another company, in another country.</p>
        <p>The file itself is not kept, only what was read from it. That can be lost too, and so can an account. Always keep a copy of your own.</p>
        <p>The <Link href="/privacy" className="link">Privacy page</Link> says what is kept, where it goes, who can read it, and what deleting does not undo.</p>
      </Part>
      <Part id="answers" title="The answers">
        <p>An AI model, the chat model, writes the answers. It is not a person. It can be wrong, also when it sounds sure. The passages that it was given come with each answer: check what it says against them before you rely on it.</p>
        <p>No answer is advice of any kind. Do not rely on one where your health, your money or your rights are at stake.</p>
      </Part>
      {pipelines && (
        <Part id="pipelines" title="Pipelines you pass on">
          <p>A pipeline that you put together in Build is yours, and you may pass it on, as a link or as a file. A link cannot be taken back.</p>
          <p>
            Build can also write a pipeline as code. Such a file begins with two lines about its licence: parts of it are from the RAG Observatory, and stay under the licence of the site’s code.
            Whoever passes the file on has to leave those lines in it, and send the text of the licence along.
          </p>
        </Part>
      )}
      <Part id="limits" title="Limits">
        <p>
          Everyone who uses the site shares it. So the server can limit how often you ask, search and add files, and how much it keeps for you.
          {pipelines && " The chat model, too, may answer only so many questions a day, for one account and for everyone together."}
        </p>
        <p>You can reach a limit. The site then says so, and what helps, such as waiting or deleting a file.</p>
      </Part>
      <Part id="account" title="Closing an account">
        <p>You can close your account at any time, with “Delete my account” on the <Link href="/account" className="link">Account page</Link>.</p>
        <p>I can close an account that breaks these terms, and delete what is in it.</p>
      </Part>
      <Part id="code" title="The code">
        <p>The code of the site is public, under the <a href={`${REPO}/blob/main/LICENSE`} className="link">MITNC-1.1 licence</a>.</p>
      </Part>
      <Part id="changes" title="When these terms change">
        <p>
          These terms can change. The date at the top is the day of the last change. If you go on using the site after that day, you agree to them as they are now.
          If you do not agree, stop using it, and delete your account if you have one.
        </p>
      </Part>
      {country && (
        <Part id="law" title="Which law applies">
          <p>The law of {country} applies to these terms, and a dispute about them goes to the courts there.</p>
        </Part>
      )}
    </>
  );
}
