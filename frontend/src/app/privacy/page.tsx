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
 * and so are the companies that carry its mail and those behind the site, with how long
 * they keep what they have, and whether accounts and answers are offered only in some
 * countries; no company or country is ever written into the code.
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
        runFrom={process.env.NEXT_PUBLIC_RUN_FROM}
        hostingService={process.env.NEXT_PUBLIC_HOSTING_SERVICE}
        databaseService={process.env.NEXT_PUBLIC_DATABASE_SERVICE}
        chatService={process.env.NEXT_PUBLIC_CHAT_SERVICE}
        dataKeptIn={process.env.NEXT_PUBLIC_DATA_KEPT_IN}
        hostKeepsLogsFor={process.env.NEXT_PUBLIC_HOSTING_SERVICE_KEEPS_LOGS_FOR}
        backupsKeptFor={process.env.NEXT_PUBLIC_BACKUPS_KEPT_FOR}
        chatKeepsFor={process.env.NEXT_PUBLIC_CHAT_SERVICE_KEEPS_FOR}
        roomsByCountry={process.env.NEXT_PUBLIC_ROOMS_BY_COUNTRY}
      />
      <JsonLd graph={privacyGraph(metadata)} />
    </>
  );
}
