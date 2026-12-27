import { Suspense } from "react";
import { AuthShell } from "@/components/auth/AuthShell";
import { AuthCard } from "@/components/auth/AuthCard";
import { SheetOpening } from "@/components/auth/SheetOpening";
import { SHEETS } from "@/components/auth/sheets";
import { pageMeta } from "@/lib/seo/meta";
import { signInAsBuilt } from "@/lib/serverAsBuilt";

export const metadata = pageMeta({ kind: "room", path: "/signup", title: "Create account" });

export default function SignupPage() {
  const asBuilt = signInAsBuilt();
  return (
    <AuthShell>
      <Suspense fallback={<SheetOpening {...SHEETS.signup} fields={3} asBuilt={asBuilt} />}>
        <AuthCard mode="signup" asBuilt={asBuilt} />
      </Suspense>
    </AuthShell>
  );
}
