"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { UploadsDock } from "@/components/ingest/UploadsDock";
import { ADMIN_PATHS, Header } from "@/components/layout/Header";
import { Waiting } from "@/components/ui/Section";
import { AskProvider } from "@/lib/ask/AskContext";
import { ToastProvider } from "@/components/ui/Toast";
import { useAuth } from "@/lib/auth/AuthContext";
import { useTheme } from "@/lib/hooks/useTheme";
import { LibraryFollowsUploads, UploadsProvider } from "@/lib/uploads/UploadsContext";

const PUBLIC_PATHS = ["/", "/login", "/signup", "/reset", "/privacy"];

/**
 * Public pages render as they are. The rest need an account. Every page, public
 * ones included, shares the signed-in person's queue of files being added, so
 * going to the home page and back does not stop it.
 */
export function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { status, ready, user, accountDeleted } = useAuth();
  const isPublic = PUBLIC_PATHS.includes(pathname) || pathname.startsWith("/auth/");
  useTheme(); // keeps every page in step with the device when set to "system"

  React.useEffect(() => {
    if (!ready || status !== "anonymous" || isPublic) return;
    // The home page says that the account is gone; a sign-in form would be no use to someone without one.
    router.replace(accountDeleted ? "/" : `/login?next=${encodeURIComponent(pathname)}`);
  }, [ready, status, isPublic, pathname, router, accountDeleted]);

  const account = ready && status === "authenticated" && user ? user.id : null;
  return <UploadsProvider account={account}>{isPublic ? children : account ? <SignedIn>{children}</SignedIn> : <Opening />}</UploadsProvider>;
}

function Opening() {
  return <div className="mx-auto max-w-xl p-10"><Waiting label="Opening your account" /></div>;
}

function SignedIn({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user } = useAuth();
  return (
    <ToastProvider>
    <AskProvider>
      <LibraryFollowsUploads />
      {/* At least a screen tall, so the uploads dock at its foot sits at the bottom of the window. */}
      <div className="flex min-h-dvh flex-col">
        <Header />
        {/* Focus lands here when what held it goes away, as the last batch in the uploads dock does. */}
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[90rem] flex-1 px-4 pb-24 focus:outline-none sm:px-8">
          {ADMIN_PATHS.includes(pathname) && !user?.is_admin ? (
            <div className="py-16">
              <h1 className="text-3xl font-extrabold tracking-[-0.02em]">This page is for the admin</h1>
              <p className="mt-2 text-lg text-fg-muted">Only the admin account can open it.</p>
            </div>
          ) : (
            children
          )}
        </main>
        <UploadsDock />
      </div>
    </AskProvider>
    </ToastProvider>
  );
}
