"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { UploadsDock } from "@/components/ingest/UploadsDock";
import { Header } from "@/components/layout/Header";
import { fillsWindow } from "@/components/layout/rooms";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { StillOpen } from "@/components/layout/StillOpen";
import { UsageNotice } from "@/components/layout/UsageNotice";
import { useCountedPages } from "@/components/layout/useCountedPages";
import { usePlaceLinks } from "@/components/layout/usePlaceLinks";
import { useKindOf } from "@/components/layout/useRooms";
import { VisitorHeader } from "@/components/layout/VisitorHeader";
import { WRAP } from "@/components/layout/wrap";
import { Note } from "@/components/ui/Note";
import { Waiting } from "@/components/ui/Section";
import { AskProvider } from "@/lib/ask/AskContext";
import { ToastProvider } from "@/components/ui/Toast";
import { useAuth } from "@/lib/auth/AuthContext";
import { useTheme } from "@/lib/hooks/useTheme";
import { LibraryFollowsUploads, UploadsProvider } from "@/lib/uploads/UploadsContext";
import { cn } from "@/lib/utils/cn";

/**
 * Public pages render as they are. Pages to read are open to everyone too: a
 * signed-in person has them in the same frame as the rooms, and a visitor under
 * a header with the way in, and so is an address where there is no page. The
 * rooms and what is someone's own need an account. Every page shares the
 * signed-in person's queue of files being added, so going to the home page and
 * back does not stop it.
 */
export function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { status, ready, user, noAnswer, accountDeleted } = useAuth();
  const kind = useKindOf(pathname);
  useTheme(); // keeps every page in step with the device when set to "system"
  usePlaceLinks(pathname);
  useCountedPages(pathname, ready && status !== "loading");

  React.useEffect(() => {
    if (!ready || status !== "anonymous" || kind !== "account") return;
    // Back to the very same address afterwards: a tab, a mode or a word to scroll to is part of where they were going.
    const wanted = pathname + window.location.search + window.location.hash;
    // The home page says that the account is gone; a sign-in form would be no use to someone without one.
    router.replace(accountDeleted ? "/" : `/login?next=${encodeURIComponent(wanted)}`);
  }, [ready, status, kind, pathname, router, accountDeleted]);

  const account = ready && status === "authenticated" && user ? user.id : null;
  const page = () => {
    if (kind === "public") return children;
    if (account) return <SignedIn notice={kind === "account" && <UsageNotice key={account} user={user!} />}>{children}</SignedIn>;
    const known = ready && status === "anonymous";
    // The server is asked again by itself, so there is nothing to press.
    const why = !known && noAnswer && <Note tone="warning" title="Your account did not open yet" className="mt-6">{noAnswer.message} This page keeps trying by itself.</Note>;
    if (kind === "reading") return <Visitor known={known} foot={known || !ready}>{why}{children}</Visitor>;
    // The rooms are the same for everyone, so they are there already, and nothing jumps once the account is open.
    return <Visitor known={false}><div className="mx-auto w-full max-w-xl px-4 py-16"><Waiting label="Opening your account" />{why}</div></Visitor>;
  };
  return <UploadsProvider account={account}>{page()}<StillOpen /></UploadsProvider>;
}

/** Stays in place from one room to the next, and with it an answer being written and what is typed in the search bar. */
function SignedIn({ notice, children }: { notice: React.ReactNode; children: React.ReactNode }) {
  return (
    <ToastProvider>
    <AskProvider>
      <LibraryFollowsUploads />
      <Frame top={<Header />} foot={<UploadsDock />}>{notice}{children}</Frame>
    </AskProvider>
    </ToastProvider>
  );
}

/**
 * Until it is `known` that nobody is signed in, the page is there to read with nothing around it that could be wrong for a
 * member. A page to read is served with its `foot` all the same, as crawlers run no scripts and look there for what else there
 * is: a browser that holds a sign-in does not show it (`data-signed-in`, set in app/layout.tsx before the first paint).
 */
function Visitor({ known, foot = known, children }: { known: boolean; foot?: boolean; children: React.ReactNode }) {
  return <Frame top={<VisitorHeader known={known} />} foot={foot && <div className={known ? undefined : "[[data-signed-in]_&]:hidden"}><SiteFooter /></div>}>{children}</Frame>;
}

function Frame({ top, foot, children }: { top: React.ReactNode; foot: React.ReactNode; children: React.ReactNode }) {
  const fills = fillsWindow(usePathname());
  return (
    // At least a screen tall, so what is at its foot sits at the bottom of the window. A page that fills the window is
    // exactly as tall, less the line that a preview build has at the bottom of it.
    <div className={cn("flex flex-col", fills ? "h-[calc(100dvh-var(--preview-line,0px))]" : "min-h-dvh")}>
      <a href="#main" className="sr-only z-50 rounded bg-ink font-semibold text-ink-fg focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:px-5 focus:py-3">Skip to the page</a>
      {top}
      {/* Focus lands here when what held it goes away, as the last batch in the uploads dock does. */}
      <main id="main" tabIndex={-1} className={cn("flex-1 focus:outline-none", fills ? "flex min-h-0 flex-col overflow-y-auto" : cn(WRAP, "pb-24"))}>{children}</main>
      {foot}
    </div>
  );
}
