import { notFound } from "next/navigation";
import { JsonLd } from "@/components/seo/JsonLd";
import { SupportPage, WHY } from "@/components/support/SupportPage";
import { pageMeta } from "@/lib/seo/meta";
import { supportGraph } from "@/lib/seo/schema";
import { SUPPORT, waysToGive } from "@/lib/support";

const HEAD = pageMeta({ kind: "page", path: SUPPORT, title: "Support", description: WHY });

/** Where no way to give is set there is no page here, so its head too is that of an address with no page. */
export const generateMetadata = () => (waysToGive() ? HEAD : notFound());

export default function Support() {
  const ways = waysToGive() ?? notFound();
  return <><SupportPage ways={ways} /><JsonLd graph={supportGraph(HEAD)} /></>;
}
