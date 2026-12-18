"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Logo } from "@/components/brand/Logo";
import { useAuth } from "@/lib/auth/AuthContext";
import { APP_HOME } from "@/lib/utils/paths";

/**
 * Where Google and GitHub sign-in ends. The token arrives in the URL fragment,
 * which never reaches a server, and is dropped from history straight away.
 */
export default function AuthCallbackPage() {
  const router = useRouter();
  const { adoptToken } = useAuth();
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    const token = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("access_token");
    if (!token) {
      setFailed(true);
      const t = setTimeout(() => router.replace("/login?error=oauth_error"), 1200);
      return () => clearTimeout(t);
    }
    void adoptToken(token).then(() => router.replace(APP_HOME));
  }, [adoptToken, router]);

  return (
    <main className="grid min-h-dvh place-items-center p-6 text-center">
      <div>
        <Logo className="text-2xl" />
        <p role="status" className="mt-4 text-lg text-fg-muted">{failed ? "That didn’t work. Taking you back to sign in." : "Signing you in"}</p>
      </div>
    </main>
  );
}
