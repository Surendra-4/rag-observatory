import { Suspense } from "react";
import { AuthShell, SheetTitle } from "@/components/auth/AuthShell";
import { StopMails } from "@/components/newsletter/FromMail";
import { STOP_TITLE } from "@/components/newsletter/words";
import { pageMeta } from "@/lib/seo/meta";

// A link in a mail leads here. No search engine lists it, the sitemap leaves it out, and it is not counted.
export const metadata = pageMeta({ kind: "room", path: "/newsletter/stop", title: "Stop the mails about new findings" });

export default function StopPage() {
  return (
    <AuthShell>
      {/* The token is in the address, which only the browser has: until then the title stands alone. */}
      <Suspense fallback={<SheetTitle>{STOP_TITLE}</SheetTitle>}>
        <StopMails />
      </Suspense>
    </AuthShell>
  );
}
