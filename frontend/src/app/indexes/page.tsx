import { IndexesRoom } from "@/components/indexes/IndexesRoom";
import { IndexesPlate } from "@/components/plates/IndexesPlate";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/indexes", title: "Indexes" });

export default function Page() {
  // Drawn here, on the server, so that the drawing's own code does not go to the browser.
  return <IndexesRoom plate={<IndexesPlate className="h-[13.75rem] w-auto" />} />;
}
