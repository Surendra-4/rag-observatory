import { JsonLd } from "@/components/seo/JsonLd";
import { TermsPage } from "@/components/terms/TermsPage";
import { pageMeta } from "@/lib/seo/meta";
import { termsGraph } from "@/lib/seo/schema";
import { serverAsBuilt } from "@/lib/serverAsBuilt";
import { TERMS_OF_USE } from "@/lib/site";

export const metadata = pageMeta({
  kind: "page",
  path: TERMS_OF_USE.page,
  title: TERMS_OF_USE.title,
  description: `${TERMS_OF_USE.sentence} It is free and comes as it is, and what you add stays yours.`,
});

/** Public: AppFrame lets signed-out visitors read it. The contact address, the law and where the rooms are offered are whoever runs this copy's, set when the site is built. */
export default function Terms() {
  return (
    <>
      <TermsPage contact={process.env.NEXT_PUBLIC_CONTACT_EMAIL} server={serverAsBuilt()} law={process.env.NEXT_PUBLIC_TERMS_LAW} roomsByCountry={process.env.NEXT_PUBLIC_ROOMS_BY_COUNTRY} />
      <JsonLd graph={termsGraph(metadata)} />
    </>
  );
}
