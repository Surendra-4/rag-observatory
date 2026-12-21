import { PrivacyPage } from "@/components/privacy/PrivacyPage";

export const metadata = { title: "Privacy" };

/**
 * Public: AppFrame lets signed-out visitors read it. The contact address is
 * whoever runs this copy's, set when the site is built (NEXT_PUBLIC_CONTACT_EMAIL);
 * it is never written into the code.
 */
export default function Privacy() {
  return <PrivacyPage contact={process.env.NEXT_PUBLIC_CONTACT_EMAIL} />;
}
