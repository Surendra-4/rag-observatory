import { AccountPage } from "@/components/account/AccountPage";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/account", title: "Account" });

export default function Account() {
  return <AccountPage />;
}
