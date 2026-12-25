import type { Graph } from "@/lib/seo/schema";

/** What a page says of itself to machines (`lib/seo/schema`). A "<" goes in as \u003c, or a text that holds "</script>" would end the script. */
export function JsonLd({ graph }: { graph: Graph }) {
  const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c");
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
