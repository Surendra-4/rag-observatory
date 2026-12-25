import { Suspense } from "react";
import { AuthShell } from "@/components/auth/AuthShell";
import { ResetCard } from "@/components/auth/ResetCard";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/reset", title: "Reset password" });

export default function ResetPage() {
  return (
    <AuthShell>
      <Suspense>
        <ResetCard />
      </Suspense>
    </AuthShell>
  );
}
