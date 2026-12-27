import { Suspense } from "react";
import { AuthShell } from "@/components/auth/AuthShell";
import { ResetCard } from "@/components/auth/ResetCard";
import { SheetOpening } from "@/components/auth/SheetOpening";
import { SHEETS } from "@/components/auth/sheets";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/reset", title: "Reset password" });

export default function ResetPage() {
  return (
    <AuthShell>
      {/* Most come here for a link. Whoever has one finds the other form in its place. */}
      <Suspense fallback={<SheetOpening {...SHEETS.reset} fields={1} />}>
        <ResetCard />
      </Suspense>
    </AuthShell>
  );
}
