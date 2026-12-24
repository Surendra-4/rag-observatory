import * as React from "react";
import Link from "next/link";
import { Logo } from "@/components/brand/Logo";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { PageHeader } from "@/components/ui/Page";
import { SignInStatus } from "./SignInStatus";

/** Change it whenever what the page says changes. */
export const LAST_UPDATED = "23 December 2026";

/**
 * What the app keeps about people, where, and who can see it. Every sentence
 * says what the code does, on the hosted site and on a copy someone runs
 * themselves, so a change to what is stored, logged, sent or kept in the
 * browser has to change this page too. No provider is named: whoever runs the
 * site chooses them. The operator's address is never in the code: `contact`
 * comes from NEXT_PUBLIC_CONTACT_EMAIL, and without it the page says to ask
 * whoever runs the site.
 */
export function PrivacyPage({ contact }: { contact?: string | null }) {
  const email = contact?.trim() || null;
  const mail = email && <a href={`mailto:${email}`} className="link">{email}</a>;

  return (
    <>
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-[90rem] items-center px-4 py-4 sm:px-8">
          <Link href="/" aria-label="The RAG Observatory home" className="rounded-xl"><Logo /></Link>
        </div>
      </header>

      <main className="mx-auto max-w-[48rem] px-4 pb-20 text-[1.0625rem] leading-relaxed sm:px-8">
        <PageHeader
          title="Privacy"
          description={<>What this site keeps about you, where it keeps it, and who can see it.<span className="mt-1 block text-base">Last updated {LAST_UPDATED}.</span></>}
        />

        <p>
          The RAG Observatory is open source, and anyone can run a copy of it. This page says what its code does.
          “Whoever runs this site” means the people who set up this copy: they control its server and database, and choose the services it uses.
          “The admin” is the account they named to manage the site in the app, or else the first account created.
        </p>

        <Part id="account" title="Your account">
          <li>When you sign up with an email address, the server stores the address, your name and a bcrypt hash of your password. It never stores the password itself. If you leave the name empty, the part of your address before the @ is used.</li>
          <li>If the site has a mail server, it first emails a code to that address, and makes the account when you type the code. Until then the server keeps what you typed, with your password and the code only as hashes. A sign-up that is never finished is deleted once it is an hour old, the next time anyone signs up or the server starts.</li>
          <li>It also stores when the account was made and last changed, the last of Google or GitHub you signed in with (if any), and whether your address has been confirmed.</li>
          <li>When you sign in with Google, the site asks Google for your email address and basic profile (name and picture). With GitHub, it asks to read your profile and your email addresses. Either way it keeps one verified email address, your name (on GitHub, your username if you have not given a name) and the web address of your picture. It uses the access Google or GitHub gives it once, to read these, and does not keep it.</li>
          <li>For your Dashboard, the server counts your searches, your questions and the files and passages you add, and notes when you were last active.</li>
          <li>If you ask for a new password, the server stores a hash of a one-time link and, if it has a mail server, emails you the link. The link stops working after an hour, unless whoever runs the site set another time.</li>
          <li>Signing in gives your browser a token. It stops working after a week (unless whoever runs the site set another time), when you sign out, or when your password changes. When you sign out, the server stores a hash of the token so that it cannot be used again. Once the token would have expired anyway, that record is deleted the next time anyone signs out. “Sign out everywhere” stores the time you pressed it, and tokens from before then stop working.</li>
          <li>In the app, no one else can see your account details, the admin included. Whoever runs the server can read them in its database.</li>
        </Part>

        <Part id="files" title="Your files">
          <li>When you add a file (or paste text), the server reads the text out of it and splits it into passages. It keeps each passage, a list of numbers made from it for searching by meaning, the file’s name, the page or sheet it came from, which account added it, and when.</li>
          <li>The file itself is not kept: it is deleted once its text has been read. A large file is sent in parts, which wait in the database, with the file’s name, until the last one arrives, and are then deleted. Parts of a file that was never finished are deleted once they are an hour old, the next time anyone sends a large file. If the server stops while it is reading a file, the file can be left in its temporary folder.</li>
          <li>Passages are kept in the server’s database or on its disk, depending on how the site is set up.</li>
          <li>Files you add are private: only you can search them or see them in the app, and not even the admin can.</li>
          <li>The admin can instead add a file for everyone with an account to search. Each file says which kind it is, under “Who can search it”.</li>
          <li>The admin can delete every file on the server at once, yours included.</li>
          <li>Whoever runs the server and its database can read everything stored there, your files included.</li>
          <li>Whoever runs the site can choose to encrypt the passages in its database. That keeps a copy of the database, such as a backup, from being read. It does not hide them from whoever runs the site, who holds the key.</li>
          <li>Deleting a file removes its passages from the server’s library. What answers say of it stays in your conversations until you delete those. It also does not reach copies kept elsewhere: passages your browser keeps with a conversation, the server’s cache if it has one (until its entries expire), or backups made by whoever runs the site or its database host.</li>
        </Part>

        <Part id="questions" title="Your questions">
          <li>To answer a question, the server first searches your files and the shared ones for passages that match. This search runs on the server itself.</li>
          <li>It then sends your question and those passages to the chat model that whoever runs this site has chosen. That may be a company’s service or a model on their own machine. A follow-up also sends up to four earlier questions and answers from the same conversation.</li>
          <li>Your name and email address are not sent with them. If the chat model is a company’s service, what it keeps is up to that company.</li>
          <li>“Passages only” shows passages without an answer, and sends nothing to the chat model, unless rewording of searches has been turned on in the server’s settings. Then your search words are sent too.</li>
          <li>Each running server keeps the last 100 searches made on it in memory: the words searched for and how the search ran, without the answer or the passages. They are gone when it restarts.</li>
          <li>The admin’s dashboard shows those searches: the admin’s own in full, and everyone else’s only as counts and timings, without the words or whose they were.</li>
          <li>Whoever runs the site can turn on a cache that keeps recent search results and reworded searches for a while (an hour to a day by default), kept apart for each account.</li>
        </Part>

        <Part id="conversations" title="Your conversations">
          <li>The server saves your conversations with your account, so that they are there on every device you sign in to. An answer is saved once it is finished.</li>
          <li>It keeps your questions, the answers (or what went wrong), what a follow-up was reworded to for the search, the name of the file if you asked about one only, and when you last asked. Of the passages behind the last answer it keeps which ones they were and how they were found, not their words.</li>
          <li>It keeps your 30 most recent conversations, and of a very long one the latest part. Older ones are deleted.</li>
          <li>In the app, no one else can see them, the admin included.</li>
          <li>Whoever runs the server can read them in its database. If the server has a secret key, as a hosted one must, they are encrypted there. That keeps a copy of the database, such as a backup, from being read. It does not hide them from whoever runs the site, who holds the key.</li>
          <li>When you delete a conversation, the server deletes what was said in it. It keeps only its reference number and when you deleted it, so that another of your devices does not bring it back.</li>
          <li>Deleting does not reach backups made by whoever runs the site or its database host.</li>
        </Part>

        <Part id="log" title="The server’s log">
          <li>The server logs each request: what it was for (such as /api/v1/ask), the result, how long it took and a reference number, but not what it carried.</li>
          <li>It also logs your email address when an account is made, when a password-reset email is sent, when a reset is completed, and when you clear your activity counts. When it emails a sign-up code, it logs that without the address.</li>
          <li>When an account is deleted, it logs the account’s reference number and how many passages went with it, not whose account it was.</li>
          <li>It is written not to log questions, answers, passages or file names. The exception is an unexpected error: that is logged in full, and can quote what the request carried.</li>
          <li>The software that serves the site, and the company that hosts it, can keep logs of their own, with your network address. How long logs are kept is up to whoever runs the site and its host.</li>
        </Part>

        <Part id="limits" title="Limits">
          <li>To stop abuse, the server can limit how often people sign in, sign up, ask for a new password, change a password, try to delete an account, ask questions, search, add files and save conversations. It counts per network address, per email address typed, or per account. It also counts the sign-up codes the whole site sends in a day.</li>
          <li>Each count is stored under a keyed hash of who it is for, never the address itself, and is deleted after its time window ends.</li>
        </Part>

        <Part id="browser" title="In your browser" intro="The app keeps these in your browser:" list={false}>
          <dl className="mt-4 divide-y divide-border border-y border-border">
            <Kept what="Your sign-in token" name="vfr_access_token">So that you stay signed in. Removed when you sign out, or when the server stops accepting it.</Kept>
            <Kept what="Your conversations" name="vf_conversations_…">
              A copy of the conversations saved with your account, with the passages shown, so that they open at once, and which ones you deleted, so that another tab does not bring them back. A question that has no answer yet is kept here only.
              Removed when you sign out or delete your account, or when your sign-in is ended on purpose from elsewhere (“Sign out everywhere”, a changed password). A sign-in that simply runs out leaves them for next time.
            </Kept>
            <Kept what="Answers being written" name="vf_writing_…">Which answers a tab is still writing, so that other tabs wait for them. Removed with your conversations.</Kept>
            <Kept what="The open conversation" name="vf_open_conversation_…">Which conversation this tab has open, so that a reload brings it back. Kept for this tab only, and gone when you close it.</Kept>
            <Kept what="A question from the home page" name="vf_pending_question">A question you typed before you had an account, kept for this tab only until you are signed in.</Kept>
            <Kept what="A sign-up waiting for its code" name="vf_waiting_signup">The email address you signed up with and a random reference, so that a reload does not lose your place. Kept for this tab only, until you type the code, go back, or an hour has passed. Never your password.</Kept>
            <Kept what="Your theme" name="vfr_theme">Light, dark, or match your device.</Kept>
            <Kept what="Uploads already shown" name="vfr_uploads_seen:…">Which uploads that finished in the background you have already been told about, so that they are not shown twice. It holds only reference numbers (none on a server that adds files while you wait), and stays after you sign out, until you delete your account in this browser.</Kept>
            <Kept what="Another server’s address" name="vfr_api_base_url">Only if the admin points this browser at a different server, under Settings.</Kept>
            <Kept what="One cookie" name="vfr_oauth_state">Only while you sign in with Google or GitHub: a random value that checks the sign-in came back to the browser that started it. It lasts 10 minutes at most, and is deleted when you come back.</Kept>
          </dl>
          <p className="mt-4">The app sets no other cookies. It has no analytics, advertising or tracking code. The only thing it loads from another site is your profile picture from Google or GitHub, if your account has one.</p>
        </Part>

        <Part id="services" title="Other services" intro="Whoever runs this site chooses the services it uses. Some may be run by other companies, under their own terms.">
          <li>Hosting, and anything the site is reached through, carries every request.</li>
          <li>The database holds the accounts, your conversations and, on some setups, the passages of your files.</li>
          <li>The chat model receives your questions and the passages they are answered from, as above.</li>
          <li>A cache server, if one is set up, holds recent search results and reworded searches.</li>
          <li>A mail server, if one is set up, receives your email address, with the code when you sign up and with the link when you ask for a new password.</li>
          <li>Google or GitHub, if you sign in with one of them, learns that you signed in to this site.</li>
        </Part>

        <Part id="yourself" title="What you can do yourself">
          <li>Delete a file: open it on the Files page and choose “Delete this file”.</li>
          <li>Delete a conversation, or all of them, on every device: under “Your conversations” on the Ask page.</li>
          <li>Clear your activity counts: “Clear my activity” on the Dashboard.</li>
          <li>Change your password, if your account has one: on the Account page. Every other device is signed out.</li>
          <li>Sign out on every device: “Sign out everywhere” on the Account page.</li>
          <li>Delete your account: “Delete my account” on the Account page.</li>
        </Part>

        <Part id="deleting" title="If you delete your account">
          <li>You are asked for your password first, or for your email address if you only sign in with Google or GitHub. It can’t be undone.</li>
          <li>The server deletes your account, your conversations, your private files, any file still on its way in, your activity counts and the records of your sign-ins. It also drops your recent searches and what it had cached for you.</li>
          <li>Files shared with everyone stay. If you sign up again with the same address, you start with nothing.</li>
          <li>It does not reach the server’s log, or backups made by whoever runs the site or its database host. If the site runs on several servers at once, the others keep your recent searches and cached results in memory until newer ones replace them, they expire, or that server stops. A cache that can’t be reached at that moment keeps its entries until they expire. No one can read any of this in the app.</li>
          <li>This browser forgets its copy of your conversations at once. Another browser where you are still signed in forgets its own the next time you open the site in it. One where your sign-in has run out keeps it until you clear this site’s data there.</li>
          <li>Google or GitHub goes on listing this site among the apps you have approved, until you remove it there.</li>
          <li>Where people sign in, the admin’s account can’t be deleted in the app, because someone else would become the admin.</li>
        </Part>

        <Part id="open-servers" title="Servers without sign-in" list={false}>
          <p className="mt-3">
            A copy of the RAG Observatory can be run without requiring sign-in, which is meant for one person on their own computer.
            There, everyone who can reach the server is the admin: they can read the words of every search, change its settings and delete every file.
            The limits above are off unless whoever runs it turns them on.
          </p>
          <SignInStatus />
        </Part>

        <Part id="contact" title="Contact" list={false}>
          <p className="mt-3">Questions about this page: {mail ? <>write to {mail}.</> : "ask whoever runs this site."}</p>
        </Part>
      </main>

      <SiteFooter />
    </>
  );
}

/** One part of the page: a heading, a sentence if it needs one, then short points (or, with `list={false}`, anything). */
function Part({ id, title, intro, list = true, children }: {
  id: string; title: string; intro?: string; list?: boolean; children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="mt-10 border-t border-border pt-8">
      <h2 id={id} className="text-[1.375rem] font-extrabold tracking-[-0.02em]">{title}</h2>
      {intro && <p className="mt-3">{intro}</p>}
      {list ? <ul className="mt-3 list-disc space-y-2.5 pl-5 marker:text-fg-muted">{children}</ul> : children}
    </section>
  );
}

/** One thing kept in the browser: what it is, the name it is kept under, and why. */
function Kept({ what, name, children }: { what: string; name: string; children: React.ReactNode }) {
  return (
    <div className="py-3.5">
      <dt className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-bold">{what}</span>
        <code className="break-all font-mono text-sm text-fg-muted">{name}</code>
      </dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}
