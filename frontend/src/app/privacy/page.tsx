import { PrivacyPage } from "@/components/privacy/PrivacyPage";
import { JsonLd } from "@/components/seo/JsonLd";
import { pageMeta } from "@/lib/seo/meta";
import { privacyGraph } from "@/lib/seo/schema";
import { serverAsBuilt } from "@/lib/serverAsBuilt";

export const metadata = pageMeta({
  kind: "page",
  path: "/privacy",
  title: "Privacy",
  description: "What the RAG Observatory keeps about you, where it keeps it and who can see it. No advertising or tracking code, and no analytics code of another company.",
});

/**
 * Public: AppFrame lets signed-out visitors read it. The contact address is
 * whoever runs this copy's, set when the site is built (NEXT_PUBLIC_CONTACT_EMAIL),
 * and so are the companies that carry its mail; none of them is ever written into the code.
 */
export default function Privacy() {
  return (
    <>
      <PrivacyPage
        contact={process.env.NEXT_PUBLIC_CONTACT_EMAIL}
        server={serverAsBuilt()}
        mailService={process.env.NEXT_PUBLIC_MAIL_SERVICE}
        mailKeptFor={process.env.NEXT_PUBLIC_MAIL_SERVICE_KEEPS_FOR}
        contactPassedOnBy={process.env.NEXT_PUBLIC_CONTACT_PASSED_ON_BY}
        contactKeptAt={process.env.NEXT_PUBLIC_CONTACT_KEPT_AT}
        contactAnsweredThrough={process.env.NEXT_PUBLIC_CONTACT_ANSWERED_THROUGH}
      />
      <JsonLd graph={privacyGraph(metadata)} />
    </>
  );
}
