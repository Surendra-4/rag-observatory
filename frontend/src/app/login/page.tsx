import { Suspense } from "react";
import { AuthShell } from "@/components/auth/AuthShell";
import { AuthCard } from "@/components/auth/AuthCard";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/login", title: "Sign in" });

export default function LoginPage() {
  return (
    <AuthShell>
      <Suspense>
        <AuthCard mode="login" />
      </Suspense>
    </AuthShell>
  );
}
