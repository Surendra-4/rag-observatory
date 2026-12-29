import { Suspense } from "react";
import { AuthShell, SheetTitle } from "@/components/auth/AuthShell";
import { ConfirmSignup } from "@/components/newsletter/FromMail";
import { CONFIRM_TITLE } from "@/components/newsletter/words";
import { pageMeta } from "@/lib/seo/meta";

// A link in a mail leads here. No search engine lists it, the sitemap leaves it out, and it is not counted.
export const metadata = pageMeta({ kind: "room", path: "/newsletter/confirm", title: "Confirm your sign-up" });

export default function ConfirmPage() {
  return (
    <AuthShell>
      {/* The token is in the address, which only the browser has: until then the title stands alone. */}
      <Suspense fallback={<SheetTitle>{CONFIRM_TITLE}</SheetTitle>}>
        <ConfirmSignup />
      </Suspense>
    </AuthShell>
  );
}
