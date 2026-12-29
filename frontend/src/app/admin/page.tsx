import { AdminPage } from "@/components/admin/AdminPage";
import { pageMeta } from "@/lib/seo/meta";

// A room, so no search engine lists it and the sitemap leaves it out. Its name is put in the browser's tab by the page itself
// (TabTitle): anyone but the admin is to be told what an address without a page tells, also there.
export const metadata = pageMeta({ kind: "room", path: "/admin", title: { absolute: "" } });

export default function Admin() {
  return <AdminPage />;
}
