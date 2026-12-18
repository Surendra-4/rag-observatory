"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { ADMIN_PATHS, Header } from "@/components/layout/Header";
import { Waiting } from "@/components/ui/Section";
import { AskProvider } from "@/lib/ask/AskContext";
import { ToastProvider } from "@/components/ui/Toast";
import { useAuth } from "@/lib/auth/AuthContext";
import { useTheme } from "@/lib/hooks/useTheme";

const PUBLIC_PATHS = ["/", "/login", "/signup", "/reset"];

/** Public pages render as they are. The rest need an account. */
export function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { status, ready, user } = useAuth();
  const isPublic = PUBLIC_PATHS.includes(pathname) || pathname.startsWith("/auth/");
  useTheme(); // keeps every page in step with the device when set to "system"

  React.useEffect(() => {
    if (ready && status === "anonymous" && !isPublic) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [ready, status, isPublic, pathname, router]);

  if (isPublic) return <>{children}</>;
  if (!ready || status !== "authenticated") {
    return <div className="mx-auto max-w-xl p-10"><Waiting label="Opening your account" /></div>;
  }
  return (
    <ToastProvider>
    <AskProvider>
      <Header />
      <main className="mx-auto w-full max-w-[90rem] px-4 pb-24 sm:px-8">
        {ADMIN_PATHS.includes(pathname) && !user?.is_admin ? (
          <div className="py-16">
            <h1 className="text-3xl font-extrabold tracking-[-0.02em]">This page is for the admin</h1>
            <p className="mt-2 text-lg text-fg-muted">Only the admin account can open it.</p>
          </div>
        ) : (
          children
        )}
      </main>
    </AskProvider>
    </ToastProvider>
  );
}
