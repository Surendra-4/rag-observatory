"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { UploadsDock } from "@/components/ingest/UploadsDock";
import { AdminNotice } from "@/components/layout/AdminNotice";
import { Header } from "@/components/layout/Header";
import { ADMIN_PAGE, fillsWindow, type PageKind } from "@/components/layout/rooms";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { StillOpen } from "@/components/layout/StillOpen";
import { UsageNotice } from "@/components/layout/UsageNotice";
import { useCountedPages } from "@/components/layout/useCountedPages";
import { useFocusOnNewPage } from "@/components/layout/useFocusOnNewPage";
import { useLandOnPart } from "@/components/layout/useLandOnPart";
import { usePlaceLinks } from "@/components/layout/usePlaceLinks";
import { useKindOf } from "@/components/layout/useRooms";
import { VisitorHeader, type Reader } from "@/components/layout/VisitorHeader";
import { WRAP } from "@/components/layout/wrap";
import { Note } from "@/components/ui/Note";
import { Waiting } from "@/components/ui/Section";
import { AskProvider } from "@/lib/ask/AskContext";
import { ToastProvider } from "@/components/ui/Toast";
import { useAuth } from "@/lib/auth/AuthContext";
import { signedInHereBefore } from "@/lib/auth/beenHere";
import { useTheme } from "@/lib/hooks/useTheme";
import { LibraryFollowsUploads, UploadsProvider } from "@/lib/uploads/UploadsContext";
import { cn } from "@/lib/utils/cn";

/**
 * The frame of every page: the same header over all of them, and under it what the page needs around it. The home page, the
 * sheets to sign in on and what there is to read are open to everyone, and so is an address where there is no page. The rooms
 * and what is someone's own need an account.
 *
 * It stays in place from one page to the next, and with it an answer being written, what is typed in the header's question and
 * the files on their way. The page in it stays too when somebody signs in on it: made anew, the page that Google and GitHub lead
 * back to would find its answer used.
 */
export function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { status, ready, user, noAnswer, accountDeleted } = useAuth();
  const kind = useKindOf(pathname);
  useTheme(); // keeps every page in step with the device when set to "system"
  usePlaceLinks(pathname);
  useLandOnPart(pathname);
  useFocusOnNewPage(pathname);
  useCountedPages(pathname, ready && status !== "loading");

  const nobody = ready && status === "anonymous";
  React.useEffect(() => {
    if (!nobody || kind !== "account") return;
    // Back to the very same address afterwards: a tab, a mode or a word to scroll to is part of where they were going.
    const wanted = pathname + window.location.search + window.location.hash;
    // The home page says that the account is gone; a sign-in form would be no use to someone without one. Nor is it to
    // someone who has never signed in here: they are led to make an account, which says why this page needs one.
    router.replace(accountDeleted ? "/" : `${signedInHereBefore() ? "/login" : "/signup"}?next=${encodeURIComponent(wanted)}`);
  }, [nobody, kind, pathname, router, accountDeleted]);

  const account = ready && status === "authenticated" && user ? user.id : null;
  const reader: Reader = nobody ? "nobody" : ready ? "someone" : "unknown";
  // The server is asked again by itself, so there is nothing to press.
  const why = !account && !nobody && noAnswer && <Note tone="warning" title="Your account did not open yet" className="mt-6">{noAnswer.message} This page keeps trying by itself.</Note>;
  const foot = () => {
    if (kind === "home" || kind === "sign-in") return null;
    if (account) return <UploadsDock />;
    // A page to read is served with its foot, as crawlers run no scripts and look there for what else there is: a browser that
    // holds a sign-in does not show it (`data-signed-in`, set in app/layout.tsx before the first paint).
    return kind === "reading" && (nobody || !ready) && <div className={nobody ? undefined : "[[data-signed-in]_&]:hidden"}><SiteFooter /></div>;
  };
  return (
    <UploadsProvider account={account}>
      <ToastProvider>
        <AskProvider>
          <LibraryFollowsUploads />
          <Frame kind={kind} top={account ? <Header /> : <VisitorHeader reader={reader} />} foot={foot()}>
            {/* Not on the admin's page: there a member is shown what an address without a page shows, and nothing over it. */}
            {account && pathname !== ADMIN_PAGE.href && (
              <>
                {(kind === "account" || kind === "home") && <UsageNotice key={account} user={user!} inRoom={kind === "account"} />}
                {kind === "account" && <AdminNotice user={user!} />}
              </>
            )}
            {kind === "reading" && why}
            {account || kind !== "account" ? children : <div className="mx-auto w-full max-w-xl px-4 py-16"><Waiting label="Opening your account" />{why}</div>}
          </Frame>
        </AskProvider>
      </ToastProvider>
      <StillOpen />
    </UploadsProvider>
  );
}

function Frame({ kind, top, foot, children }: { kind: PageKind; top: React.ReactNode; foot: React.ReactNode; children: React.ReactNode }) {
  const fills = fillsWindow(usePathname());
  return (
    // At least a screen tall, so what is at its foot sits at the bottom of the window. A page that fills the window is
    // exactly as tall, less the line that a preview build has at the bottom of it.
    <div className={cn("flex flex-col", fills ? "h-[calc(100dvh-var(--preview-line,0px))]" : "min-h-dvh")}>
      <a href="#main" className="sr-only z-50 rounded bg-ink font-semibold text-ink-fg focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:px-5 focus:py-3">Skip to the page</a>
      {top}
      {/* The home page goes from edge to edge, and has a foot of its own for everyone. A sheet to sign in on stands in the middle of
          what the header leaves. Focus lands on the page when what held it goes away, as the last batch in the uploads dock does. */}
      {kind === "home" ? children : (
        <main id="main" tabIndex={-1} className={cn("flex-1 focus:outline-none", fills ? "relative flex min-h-0 flex-col overflow-y-auto" : kind === "sign-in" ? "flex flex-col" : cn(WRAP, "pb-24"))}>{children}</main>
      )}
      {foot}
    </div>
  );
}
