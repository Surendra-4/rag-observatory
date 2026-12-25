import { Suspense } from "react";
import { AuthShell } from "@/components/auth/AuthShell";
import { AuthCard } from "@/components/auth/AuthCard";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/signup", title: "Create account" });

export default function SignupPage() {
  return (
    <AuthShell>
      <Suspense>
        <AuthCard mode="signup" />
      </Suspense>
    </AuthShell>
  );
}
