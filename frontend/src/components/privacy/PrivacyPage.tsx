"use client";

import * as React from "react";
import Link from "next/link";
import { Contents } from "@/components/learn/Contents";
import { REPO } from "@/components/layout/SiteFooter";
import { SECTION } from "@/components/learn/SectionTitle";
import { PageHeader } from "@/components/ui/Page";
import type { ServerAsBuilt } from "@/lib/serverAsBuilt";
import { useHasPipelines } from "@/lib/serverSays";
import { SUPPORT, waysToGive } from "@/lib/support";
import { countedWith } from "@/lib/usageWords";
import { cn } from "@/lib/utils/cn";
import { SignInStatus } from "./SignInStatus";
import { UsageStatus } from "./UsageStatus";

/** Change it whenever what the page says changes. */
const LAST_UPDATED = "27 December 2026";

/** The parts of the page, in order. */
const PARTS = [
  { id: "account", title: "Your account" },
  { id: "files", title: "Your files" },
  { id: "indexes", title: "Your indexes" },
  { id: "questions", title: "Your questions" },
  { id: "conversations", title: "Your conversations" },
  { id: "pipelines", title: "Your pipelines and test questions" },
  { id: "usage", title: "Counting how you use the site" },
  { id: "log", title: "The server’s log" },
  { id: "limits", title: "Limits" },
  { id: "browser", title: "In your browser" },
  { id: "services", title: "Other services" },
  { id: "yourself", title: "What you can do yourself" },
  { id: "deleting", title: "If you delete your account" },
  { id: "open-servers", title: "Servers without sign-in" },
  { id: "contact", title: "Contact" },
] as const;

/**
 * What the app keeps about people, where, and who can see it. Every sentence
 * says what the code does, on the hosted site and on a copy someone runs
 * themselves, so a change to what is stored, logged, sent or kept in the
 * browser has to change this page too. No provider is named in the code: whoever
 * runs the site chooses them. The operator's address is never in the code either:
 * `contact` comes from NEXT_PUBLIC_CONTACT_EMAIL, and without it the page says that
 * none was given.
 *
 * What is about pipelines, test questions and measurements is said only where the server has them (RAG_PIPELINES__ENABLED):
 * as the build knows it, and then as the server itself says. Most of it is in a part of its own; the other parts have the few
 * words that make them true there. Where there are none the page that is sent has not a word of it. That, and that the server's
 * own answer counts, is why this is code for the browser: a page made on the server alone would carry along what it leaves out.
 *
 * What no code can know of the site's mail, whoever runs it may set (see
 * app/privacy/page.tsx). Each is a name or a length of time that a sentence here is
 * made of, so the sentences stay here; what is not set is not said.
 */
export function PrivacyPage({ contact, server = null, mailService, mailKeptFor, contactPassedOnBy, contactKeptAt, contactAnsweredThrough }: {
  contact?: string | null;
  /** What its server is set to, where the build knows it. */
  server?: ServerAsBuilt | null;
  /** The company whose mail server sends the account mail, with its country: "Example Mail, a company in Norway". */
  mailService?: string;
  /** How long it keeps a copy of each mail: "30 days". Said only of a company that is named. */
  mailKeptFor?: string;
  /** Of mail to `contact`: who passes it on, at whose mailbox it ends, and through whom the answers go. */
  contactPassedOnBy?: string;
  contactKeptAt?: string;
  contactAnsweredThrough?: string;
}) {
  const email = contact?.trim() || null;
  const mail = email && <a href={`mailto:${email}`} className="link">{email}</a>;
  const [service, keptFor, passedOnBy, keptAt, answeredThrough] =
    [mailService, mailKeptFor, contactPassedOnBy, contactKeptAt, contactAnsweredThrough].map((set) => set?.trim());
  const pipelines = useHasPipelines() ?? server?.hasPipelines ?? false;
  const parts = PARTS.filter(({ id }) => pipelines || id !== "pipelines");
  const way = [passedOnBy && `passed on by ${passedOnBy}`, keptAt && `kept in a mailbox at ${keptAt}`].filter(Boolean).join(" and ");

  return (
    <>
      <PageHeader
        title="Privacy"
        description={<>What this site keeps about you, where it keeps it, and who can see it.<span className="mt-2 block text-base">Last updated {LAST_UPDATED}.</span></>}
      />
      <div className="xl:grid xl:grid-cols-[15rem_minmax(0,1fr)] xl:gap-x-14"><Contents parts={parts} />
      {/* Text has the measure of every page to read. The two tables may be wider: their second column is what is read. */}
      <div className="max-w-[48rem] text-pretty text-[1.0625rem] leading-[1.7] [&_:is(p,ul)]:max-w-[var(--measure)]">
        <p className="text-[1.1875rem] leading-[1.6]">
          The code of the RAG Observatory is public, and you can run a copy of it. This page says what its code does.
          “Whoever runs this site” means the people who set up this copy: they control its server and database, and choose the services it uses.
          “The admin” is the account they named to manage the site in the app, or else the first account created.
          What you may do here, and what the site does not promise, is on the <Link href="/terms" className="link">Terms page</Link>.
        </p>

        <Part id="account">
          <li>When you sign up with an email address, the server stores the address, your name and a bcrypt hash of your password. It never stores the password itself. If you leave the name empty, the part of your address before the @ is used.</li>
          <li>If the site has a mail server, it first emails a code to that address, and makes the account when you type the code. Until then the server keeps what you typed, with your password and the code only as hashes. If the address has an account already, it emails that instead. A sign-up that is never finished is deleted once it is an hour old, the next time anyone signs up or the server starts.</li>
          <li>It also stores when the account was made and last changed, the last of Google or GitHub you signed in with (if any), whether your address has been confirmed, and whether you have turned off <a href="#usage" className="link">counting how you use the site</a>.</li>
          <li>When you sign in with Google, the site asks Google for your email address and basic profile (name and picture). With GitHub, it asks to read your profile and your email addresses. Either way it keeps one verified email address, your name (on GitHub, your username if you have not given a name) and the web address of your picture. It uses the access Google or GitHub gives it once, to read these, and does not keep it.</li>
          <li>For your Dashboard, the server counts your searches, your questions and the files and passages you add, and notes when you were last active and when you last cleared the counts.</li>
          <li>If you ask for a new password, the server stores a hash of a one-time link and, if it has a mail server, emails you the link. The link stops working after an hour, unless whoever runs the site set another time.</li>
          <li>Signing in gives your browser a token. It stops working after a week (unless whoever runs the site set another time), when you sign out, or when your password changes. When you sign out, the server stores a hash of the token so that it cannot be used again. Once the token would have expired anyway, that record is deleted the next time anyone signs out. “Sign out everywhere” stores the time you pressed it, and tokens from before then stop working.</li>
          <li>In the app, no one else can see your account details, the admin included. Whoever runs the server can read them in its database.</li>
        </Part>

        <Part id="files">
          <li>When you add a file (or paste text), the server reads the text out of it and splits it into passages. It keeps each passage, a list of numbers made from it for searching by meaning, the file’s name, the page or sheet it came from, which account added it, and when.{pipelines && <> It also keeps the text it read, for <a href="#pipelines" className="link">your pipelines</a>.</>}</li>
          <li>The file itself is not kept: it is deleted once its text has been read. A large file is sent in parts, which wait in the database, with the file’s name, until the last one arrives, and are then deleted. Parts of a file that was never finished are deleted once nothing more of it has come for an hour, the next time anyone sends a large file, or after two minutes if somebody needs the room. If the server stops while it is reading a file, the file can be left in its temporary folder.</li>
          <li>A server that adds files in the background remembers the latest of these jobs in memory, with the names of the files and how it went, so that the app can tell you. Only you are shown them, and they are gone when the server restarts or you delete your account.</li>
          <li>Passages are kept in the server’s database or on its disk, depending on how the site is set up.</li>
          <li>Files you add are private: only you can search them or see them in the app, and not even the admin can.</li>
          <li>The admin can instead add a file for everyone with an account to search. The page of a file says which kind it is: “Only you can search it” or “Everyone on this server can search it”.</li>
          <li>The admin can delete every file on the server at once, yours included.</li>
          <li>Whoever runs the server and its database can read everything stored there, your files included.</li>
          <li>Whoever runs the site can choose to encrypt the passages in its database. That keeps a copy of the database, such as a backup, from being read. It does not hide them from whoever runs the site, who holds the key.</li>
          <li>Deleting a file removes its passages from the server’s library{pipelines && ", the text kept from it and the passages made of it for pipelines"}. What answers say of it stays in your conversations {pipelines && "and measurements, and words you marked in it stay in your test questions and in what was measured with them, "}until you delete those. It also does not reach copies kept elsewhere: passages your browser keeps with a conversation, the server’s cache if it has one (until its entries expire), or backups made by whoever runs the site or its database host.</li>
          <li>When you try another way to cut a text, the server cuts it and sends you the passages. It does not store the text or the passages, and is written not to log them.</li>
          <li>The home page, which anyone can open, shows an example made for it. Nothing there comes from what people add.</li>
        </Part>

        <Part id="indexes">
          <li>To build an index, or to draw your passages on a map, your browser needs the passages themselves: yours and the shared ones. The server sends it the numbers made from each passage, the name of its file, its page and place in the file, how long it is, and up to 160 characters of its start.</li>
          <li>Your browser builds, searches and measures the indexes itself, in the open tab. They are not sent to the server or stored on it. That you built, measured or tried one is <a href="#usage" className="link">counted</a>.</li>
          <li>A question you try on an index goes to the server, which sends it back as numbers. So do your past questions when you benchmark with them. Passages used as questions do not: their numbers are in your browser already.</li>
          <li>The server does not store those questions, send them to the chat model, keep them with the recent searches or count them on your Dashboard. If it has a cache, their numbers stay in it for a while.</li>
          <li>The admin of a server with its own disk can also make indexes that are kept there, from every file on it, yours included. Deleting a file deletes the indexes it is in.</li>
        </Part>

        <Part id="questions">
          <li>To answer a question, the server first searches your files and the shared ones for passages that match. This search runs on the server itself{pipelines && ", unless a pipeline of yours has the chat model help with it"}.</li>
          <li>It then sends your question and those passages to the chat model that whoever runs this site has chosen. That may be a company’s service or a model on their own machine: once you are signed in, Settings says which. A follow-up also sends up to four earlier questions and answers from the same conversation.{pipelines && <> What a pipeline of yours sends is under <a href="#pipelines" className="link">Your pipelines and test questions</a>.</>}</li>
          <li>Your name and email address are not sent with them. If the chat model is a company’s service, what it keeps is up to that company.</li>
          <li>“Passages only” shows passages without an answer, and sends nothing to the chat model, unless rewording of searches has been turned on in the server’s settings{pipelines && " or you search through a pipeline that has the chat model help"}. Then your search words are sent too{pipelines && ", and by some pipelines also passages that were found"}.</li>
          <li>With each answer and each search, the server sends you the steps it took: what it searched for, your question as numbers, the passages each search found with their scores, and the exact text it sent to the chat model{pipelines && " for the answer"}. Only you get them. The server does not keep them, and they are gone once you ask the next question or reload the page.</li>
          <li>Only the admin is told {pipelines && "exactly "}how long each step took. A search takes a little longer when more is stored, so exact times could hint at how much other people have added. For the same reason, the times of your answers are rounded up to the next 0.05 seconds.</li>
          <li>Each running server keeps the last 100 searches made on it in memory: the words searched for and how the search ran, without the answer or the passages. Where searches are reworded, those words include the other wordings{pipelines ? ", any answer the chat model imagined and what a pipeline searched for next" : " and the start of any answer the chat model imagined"}. They are gone when the server restarts.</li>
          <li>The admin’s dashboard shows those searches: the admin’s own in full, and everyone else’s only as counts and timings, without the words or whose they were.</li>
          <li>Whoever runs the site can turn on a cache that keeps recent search results, reworded searches and the numbers made from passages and questions for a while (an hour to a day by default), kept apart for each account.</li>
        </Part>

        <Part id="conversations">
          <li>The server saves your conversations with your account, so that they are there on every device you sign in to. An answer is saved once it is finished.</li>
          <li>It keeps your questions, the answers (or what went wrong), what a follow-up was reworded to for the search, the name of the file if you asked about one only, and when you last asked. Of the passages behind each answer it keeps which ones they were and how they were found, not their words.{pipelines && " If you asked through a pipeline, it keeps the pipeline’s name and reference number too, also after you delete the pipeline."}</li>
          <li>It keeps your 30 most recent conversations, and of a very long one the latest part. Older ones are deleted.</li>
          <li>In the app, no one else can see them, the admin included.</li>
          <li>Whoever runs the server can read them in its database. If the server has a secret key, as a hosted one must, they are encrypted there. That keeps a copy of the database, such as a backup, from being read. It does not hide them from whoever runs the site, who holds the key.</li>
          <li>When you delete a conversation, the server deletes what was said in it. It keeps only its reference number and when you deleted it, so that another of your devices does not bring it back.</li>
          <li>Deleting does not reach backups made by whoever runs the site or its database host.</li>
        </Part>

        {pipelines && (
          <Part id="pipelines">
            <li>Pipelines you save in Build are kept with your account: their names, every setting, and what you typed into them, such as instructions for an answer, abbreviations or labels. If a pipeline is kept to certain files, it holds their reference numbers. The server also notes which one you use in Ask.</li>
            <li>So that a pipeline can cut a file another way, the server keeps the text it read from each file or pasted text you add, page by page, with its headings, and the title, author and date that a Word file gives itself (of a PDF, the title and author). The file itself is still deleted.</li>
            <li>For a pipeline that cuts files in its own way, the server also keeps the passages made for it, each with its place in the file, its headings and the numbers made from it, and what it knows of the file: its name, title, author, date and kind, when it was added, and labels if it has any. They go when you delete the file, or when no pipeline of yours needs them any more because you deleted it or had it cut another way.</li>
            <li>A hosted server also deletes such passages once nobody has searched them for 30 days, unless whoever runs the site set another time. It looks for them when somebody opens Ask, Build or Evaluate, once an hour at most. They can be made again.</li>
            <li>Passages that a pipeline makes of a file shared with everyone are kept once, for everyone whose pipelines cut it the same way, and go when nobody has such a pipeline any more.</li>
            <li>If a changed file takes the place of an earlier one, the text of the earlier one goes, and so do the passages made of it, but for those whose words are all still in the new one.</li>
            <li>If a pipeline hides personal details, the email addresses, phone numbers and card numbers it recognizes are left out of the passages made for it, and so of those that the chat model gets from it in Ask. It does not recognize all of them. They stay in the text kept from your file, in the file’s name and in the passages that every other search reads.</li>
            <li>Asked through a pipeline, a question goes to the chat model with the passages the pipeline chooses and the instructions you added. If you chose so, each passage comes with the name of its file, its page, its headings and its date.</li>
            <li>A pipeline can have the chat model help with a search as well. It does so with “Passages only” too, and when you try a question in Build. For other words, or to hear whether a search is needed, it sends your question. To have passages sorted, it sends your question and the first 1,000 characters of each of the best ones, at most 20 on a hosted server. To go on searching in several steps, it sends your question and, in some of these ways, up to 6,000 characters of the passages found so far.</li>
            <li>Test questions you save in Evaluate are kept with your account: the names of their sets, the questions, the right answers, and the words you marked in your files. Those words stay in your test questions when you delete the file.</li>
            <li>A measurement keeps the pipeline and the test questions as they were and, for each question, the places in your files where passages were found, the answer, what the chat model said of it, the scores, the time and the tokens. The words of the passages are not in it: they are looked up when you open it. While a question waits for the chat model, what the chat model has said to its search is kept too, until the question is done.</li>
            <li>The server keeps your 30 most recent measurements, unless whoever runs the site set another number. Deleting a set of test questions deletes what was measured with it.</li>
            <li>To measure answers, the server asks the chat model your test questions as if you had asked them through that pipeline. To have an answer judged, it sends the question, the passages, the answer and your right answer. To have test questions suggested, it sends passages chosen at random from the files you can search, or from those you name.</li>
            <li>A link to a pipeline holds its settings in the address itself, behind a #. A browser does not send that part, so the server is not told what is in it and keeps no copy, and a link cannot be taken back. What you typed is in it only if you tick the box for that. It never holds your files, a day or the pipeline’s name.</li>
            <li>To take a pipeline or a measurement elsewhere, the server makes a file of it and keeps no copy. When you open a file with a pipeline in it, or import a table of test questions, the server reads it, adds what is in it to yours, and does not keep the file.</li>
            <li>In the app, no one else can see any of this, the admin included. All of it is in the server’s database, also where the passages of your files are on its disk, and whoever runs the server can read it there. If the server has a secret key, as a hosted one must, it is encrypted, whatever was chosen for the other passages. That does not hide it from whoever runs the site, who holds the key.</li>
            <li>Deleting does not reach backups made by whoever runs the site or its database host.</li>
          </Part>
        )}

        <Part
          id="usage" list={false}
          intro="To see which parts of it people use, and to improve it, the site counts how it is used. This is on from the start for every account. You can turn it off for yours."
        >
          <ul className={cn(LIST, "mt-4")}>
            <li><b>Never counted</b>: anything you type or add. No question, answer, passage, file name, conversation title{pipelines && ", name or setting of a pipeline,"} or search words are part of it, and not your name or email address. Your network address, the browser you use and cookies are not kept with it either.</li>
            <li><b>To turn it off</b>, use “Count how I use the site” on the <Link href="/account#usage" className="link">Account page</Link>. The server then deletes what it had counted for you, and counts nothing more for your account while it is off. This does not reach backups made by whoever runs the site or its database host.</li>
          </ul>
          <p className="mt-4">
            Each time you do one of the things below, the server keeps a line about it in the site’s own database: a random reference of its own, your account, what was done, the day and the hour (not the minute), and the few facts named here.
          </p>
          <dl className={TABLE}>
            {Object.entries(countedWith(pipelines)).map(([name, { what, facts }]) => <Kept key={name} what={what} name={name}>{facts}</Kept>)}
          </dl>
          <ul className={cn(LIST, "mt-6")}>
            <li>The admin sees it on the Dashboard as totals over all accounts but the admin’s own, for days that are over, and never whose they are. Where fewer than 3 accounts are behind a number, the Dashboard says that instead of the number. A day’s totals are worked out once and then stay as they are, also when someone turns counting off or deletes their account: if they fell, they would tell what that person did. The Dashboard also shows how many accounts were made, how many of those have added a file, asked a question or built an index, and how many have turned counting off. An admin who knows what the others behind a small number did can still work out the rest.</li>
            <li>Whoever runs the server can read the lines in its database, with the account each belongs to, as they can everything else there.</li>
            <li>It is not sent to an analytics company or any other, and no other company’s code counts anything on these pages. The database itself may be one that a company runs for this site, as under <a href="#services" className="link">Other services</a>.</li>
            <li>Each line is kept for 12 months. Older ones are deleted once a day, when a server starts or while it runs.</li>
            <li>The counts that your own Dashboard shows you are kept apart from this, whether it is on or off. “Clear my activity” clears those, and not these.</li>
            <li>For someone who is not signed in, the site counts only how often its public pages are opened: home, How it works, Findings, a post{pipelines ? ", this page and the page that opens a link to a pipeline" : " and this page"}. It keeps one number for each page and day, for 12 months too, and nothing that tells one visitor from another. These numbers are rough: they wait in the server’s memory before they are written down, and are lost if it stops without warning.</li>
            <li>That something failed is kept apart from this, without your account, whether counting is on or off: see <a href="#log" className="link">The server’s log</a>.</li>
            <li>Whoever runs a copy of the site can turn all of this off for everyone. Then no page sends anything of it, and nothing is counted. What was counted before stays until it is 12 months old.</li>
          </ul>
          <UsageStatus built={server?.countsUsage} />
        </Part>

        <Part id="log">
          <li>The server logs each request: what it was for (such as /api/v1/ask), the result, how long it took and a reference number, but not what it carried.</li>
          <li>It also logs when an account is made, when a password is reset, and when you clear your activity counts. It logs an account’s reference number, never its email address. When it sends an email, it logs that without the address.</li>
          <li>When a password is changed or an account is deleted, it logs the account’s reference number, not whose it is. With a deleted account it also logs how many passages went with it.</li>
          <li>It is written not to log questions, answers, passages or file names. An unexpected error is logged by its kind and place in the code, without its text.</li>
          <li>When something fails on the server, or the chat model’s provider does not answer, the server also keeps that in the site’s own database, for 30 days. A line there says what kind of error it was and where in the code, how often it happened that day, and when first and last. Of the last time it also has what the request was for (such as /ask), the result, its reference number and which version of the code ran. It has no place for the text of an error, for anything you typed or added, for your account or for your network address.</li>
          <li>If a page of this site stops working in your browser, the page tells the server so once, whether you are signed in or not: which page it was (for a file or a post, not which one), the kind of error, and which version of the site it came from. It does not send the text of the error or your sign-in. The server keeps it in the same way.</li>
          <li>The admin sees these lines on the Dashboard. Whoever runs the site can choose to get an email about the first failure of a kind on a day. It says what the Dashboard says, and nothing else.</li>
          <li>The software that serves the site, and the company that hosts it, can keep logs of their own, with your network address. How long logs are kept is up to whoever runs the site and its host.</li>
        </Part>

        <Part id="limits">
          <li>To stop abuse, the server can limit how often people sign in, sign up, ask for a new password, change a password, try to delete an account, ask questions, search, load passages to read or to build an index from, try other ways to cut a text, add files{pipelines ? ", save conversations, work with pipelines and test questions, make passages for a pipeline, measure, and ask the chat model" : " and save conversations"}, how often pages send what they count, and how often they say that they stopped working. Questions tried on an index count as searches. It counts per network address, per email address typed, or per account. For the whole site at once, it also counts the sign-up codes and the links for a new password sent in a day, the pages opened by people who are not signed in, the pages that stopped working{pipelines ? ", the emails about failures and, for each day, how often the chat model was asked, how much it read and wrote, and how many passages were made for pipelines" : " and the emails about failures"}.</li>
          <li>Each count is stored under a keyed hash of who it is for, never the address itself, and is deleted after its time window ends. For pages opened by people who are not signed in, and for pages that stopped working, that is in the server’s memory only: whom it counted is never written down.{pipelines && " The numbers for each day about the chat model and the passages stay: each is one number for everyone together and names nobody. Everyone with an account can see how much is left for today."}</li>
        </Part>

        <Part id="browser" intro="The app keeps these in your browser:" list={false}>
          <dl className={TABLE}>
            <Kept what="Your sign-in token" name="rag_access_token">So that you stay signed in. Removed when you sign out, or when the server stops accepting it.</Kept>
            <Kept what="Your conversations" name="rag_conversations_…">
              A copy of the conversations saved with your account, with the passages shown, so that they open at once, and which ones you deleted, so that another tab does not bring them back. A question that has no answer yet is kept here only.
              Removed when you sign out or delete your account, or when your sign-in is ended on purpose from elsewhere (“Sign out everywhere”, a changed password). A sign-in that simply runs out leaves them for next time.
            </Kept>
            <Kept what="Answers being written" name="rag_writing_…">Which answers a tab is still writing, so that other tabs wait for them. Removed with your conversations.</Kept>
            <Kept what="The open conversation" name="rag_open_conversation_…">Which conversation this tab has open, so that a reload brings it back. Kept for this tab only, and gone when you close it.</Kept>
            <Kept what="Where you look" name="rag_look_in_…">The file you chose under “Look in” in Ask, by its name and a reference number, so that a reload keeps the choice. Kept for this tab only, until you choose all files, sign out or close the tab, or the file is deleted.</Kept>
            <Kept what="A question from the home page" name="rag_pending_question">A question you typed before you had an account, as you last left it, with your account’s reference number once you are signed in. Kept for this tab only, until you ask it, empty the box, sign out or close the tab.</Kept>
            <Kept what="A sign-up waiting for its code" name="rag_waiting_signup">The email address you signed up with and a random reference, so that a reload does not lose your place. Kept for this tab only, until you type the code, go back, or an hour has passed. Never your password.</Kept>
            <Kept what="Your theme" name="rag_theme">Light, dark, or match your device.</Kept>
            <Kept what="Steps you opened or closed" name="rag_steps_…">Which steps you opened or closed on a page, so that they are the same next time. It holds only the names of the steps, and stays after you sign out, until you clear this site’s data.</Kept>
            <Kept what="The steps under your answers" name="rag_answer_steps">Whether they are open or closed. Stays after you sign out, until you clear this site’s data.</Kept>
            <Kept what="Your experiments" name="rag_lab_guide_…">Which experiments in How it works you ticked as done, and whether the next one is shown in Ask and Indexes, apart for each account. Stays after you sign out, until you delete your account in this browser.</Kept>
            <Kept what="Uploads already shown" name="rag_uploads_seen:…">Which uploads that finished in the background you have already been told about, so that they are not shown twice. It holds only reference numbers (none on a server that adds files while you wait), and stays after you sign out, until you delete your account in this browser.</Kept>
            <Kept what="The note about counting" name="rag_usage_told_…">That you were told that the site counts how it is used, so that the note does not come back, apart for each account. Stays after you sign out, until you delete your account in this browser.</Kept>
            <Kept what="Another server’s address" name="rag_api_base_url">Only if the admin points this browser at a different server, under Settings.</Kept>
            <Kept what="A sign-in with Google or GitHub" name="rag_oauth_tab">A random value that shows that the answer came back to the tab that asked for it. Kept for this tab only: deleted when you come back signed in, and gone when you close it.</Kept>
            <Kept what="Where that sign-in leads" name="rag_oauth_next">The page of this site you were on your way to when you left for Google or GitHub, so that you land there. Kept for this tab only: deleted when you come back signed in, and gone when you close it.</Kept>
            <Kept what="The change of names" name="rag_carried_over">In December 2026 everything in this list got a new name. This is when your browser’s copies were carried over. What it kept under the old names stays for eight days, for tabs that were open before, or until you sign out.</Kept>
            <Kept what="One cookie" name="rag_oauth_state">Only while you sign in with Google or GitHub: random values that check that the sign-in came back to the browser and the tab that started it. It lasts 10 minutes at most, and is deleted when you come back.</Kept>
          </dl>
          <p className="mt-6">The app sets no other cookies. It has no advertising or tracking code, and no analytics code of another company. It does <a href="#usage" className="link">count how it is used</a>, and keeps none of the counts in your browser. The only thing it loads from another site is your profile picture from Google or GitHub, if your account has one.</p>
          <p className="mt-4">Nothing in this list is there to follow you, so the site does not ask you to agree to cookies. Reading alone leaves nothing there: each of these comes from something you did on the site, such as choosing a theme, opening a step or signing in. To be rid of all of them, clear this site’s data in your browser. That also signs you out there.</p>
        </Part>

        <Part id="services" intro="Whoever runs this site chooses the services it uses. Some may be run by other companies, under their own terms.">
          <li>Hosting, and anything the site is reached through, carries every request.</li>
          <li>The database holds the accounts, your conversations, {pipelines && "your pipelines with the passages made for them, the text kept from your files, your test questions and measurements, "}what is counted of how you use the site and, on some setups, the passages of your files.</li>
          <li>The chat model receives your questions and the passages they are answered from, {pipelines && "and what your pipelines and measurements send it, "}as above.</li>
          <li>A cache server, if one is set up, holds recent search results, reworded searches and the numbers made from passages and questions.</li>
          <li>
            A mail server, if one is set up, receives your email address{service && " and the mail itself"}, with the code when you sign up and with the link when you ask for a new password.
            {service && ` On this site that is ${service}.`}
            {service && keptFor && ` It keeps a copy of each mail for ${keptFor}. The code in it works for an hour at most, and so does the link, unless whoever runs the site set another time for the link.`}
          </li>
          <li>Google or GitHub, if you sign in with one of them, learns that you signed in to this site.</li>
          {waysToGive() && <li>The <Link href={SUPPORT} className="link">Support page</Link> says how to give something to the site. The site itself takes no payment, and learns nothing of a gift. The service you pay with has its own rules, and by those it may tell whoever gets the money who gave and how much.</li>}
        </Part>

        <Part id="yourself">
          <li>Delete a file: open it on the Files page and press “Delete”, then “Delete file”.</li>
          <li>Delete a conversation, or all of them, on every device: under “Your conversations” on the Ask page.</li>
          {pipelines && <li>Delete a pipeline: under “Your pipelines” in Build, press “Delete”, then “Delete pipeline”.</li>}
          {pipelines && <li>Delete a set of test questions, or a measurement: in Evaluate, press “Delete”, then “Delete set” or “Delete run”.</li>}
          <li>Turn off counting how you use the site, and have what was counted deleted: “Count how I use the site” on the <Link href="/account#usage" className="link">Account page</Link>.</li>
          <li>Clear your activity counts: “Clear my activity” on the <Link href="/dashboard" className="link">Dashboard</Link>.</li>
          <li>Change your password, if your account has one: on the <Link href="/account" className="link">Account page</Link>. Every other device is signed out.</li>
          <li>Sign out on every device: “Sign out everywhere” on the <Link href="/account" className="link">Account page</Link>.</li>
          <li>Delete your account: “Delete my account” on the <Link href="/account" className="link">Account page</Link>.</li>
        </Part>

        <Part id="deleting">
          <li>You are asked for your password first, or for your email address if you only sign in with Google or GitHub. It can’t be undone.</li>
          <li>The server deletes your account, your conversations, your private files, {pipelines && "the text kept from them, your pipelines with the passages made for them, your test questions and measurements, "}any file still on its way in, your activity counts, what was counted of how you use the site, and the records of your sign-ins. It also drops your recent searches and what it had cached for you.</li>
          <li>Files shared with everyone stay. If you sign up again with the same address, you start with nothing.</li>
          <li>It does not reach the server’s log, or backups made by whoever runs the site or its database host. If the site runs on several servers at once, the others keep your recent searches and cached results in memory until newer ones replace them, they expire, or that server stops. A cache that can’t be reached at that moment keeps its entries until they expire. No one can read any of this in the app.</li>
          <li>This browser forgets its copy of your conversations at once. Another browser where you are still signed in forgets its own the next time you open the site in it. One where your sign-in has run out keeps it until you clear this site’s data there.</li>
          <li>Google or GitHub goes on listing this site among the apps you have approved, until you remove it there.</li>
          <li>Where people sign in, the admin’s account can’t be deleted in the app, because someone else would become the admin.</li>
        </Part>

        <Part id="open-servers" list={false}>
          <p className="mt-4">
            A copy of the RAG Observatory can be run without requiring sign-in, which is meant for one person on their own computer.
            There, everyone who can reach the server is the admin: they can read the words of every search, change its settings and delete every file.
            The limits above are off unless whoever runs it turns them on.
            If it has no mail server, a link for a new password is written to its log, without the email address it is for.
          </p>
          <SignInStatus built={server?.requiresSignIn} />
        </Part>

        <Part id="contact" list={false}>
          <p className="mt-4">
            {mail ? <>If you have a question about this page, write to {mail}.{way && ` Mail to this address is ${way}.`}{answeredThrough && ` Answers go out through ${answeredThrough}.`}</>
              : <>Whoever runs this copy of the site has not given an address for questions. Its code is <a href={REPO} className="link">public</a>, so what this page says can be checked there.</>}
          </p>
        </Part>
      </div></div>
    </>
  );
}

const LIST = "list-disc space-y-3 ps-5 marker:text-border-strong";
/** What is kept, set as the kit sets a table: a coral rule above it, and hairlines. */
const TABLE = "mt-6 divide-y divide-border border-b border-t border-border border-t-accent";

/** One part of the page: its heading, a sentence if it needs one, then short points (or, with `list={false}`, anything). */
function Part({ id, intro, list = true, children }: {
  id: (typeof PARTS)[number]["id"]; intro?: string; list?: boolean; children: React.ReactNode;
}) {
  return (
    <section id={id} tabIndex={-1} aria-labelledby={`${id}-title`} className={cn(SECTION, "mt-14 border-t border-border pt-8")}>
      <h2 id={`${id}-title`} className="font-display text-[1.75rem] leading-tight tracking-[-0.012em] sm:text-[2rem]">{PARTS.find((part) => part.id === id)?.title}</h2>
      {intro && <p className="mt-4">{intro}</p>}
      {list ? <ul className={cn(LIST, "mt-4")}>{children}</ul> : children}
    </section>
  );
}

/** A line of a table: one thing that is kept, in the browser or as a count, by what it is and the name it is kept under, and beside it why or what with. */
function Kept({ what, name, children }: { what: string; name: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-8 gap-y-1 py-3.5 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
      <dt>
        <span className="block font-display text-[1.125rem] italic leading-6">{what}</span>
        <code className="break-all font-mono text-[0.8125rem] text-fg-muted">{name}</code>
      </dt>
      <dd className="text-base leading-6">{children}</dd>
    </div>
  );
}
