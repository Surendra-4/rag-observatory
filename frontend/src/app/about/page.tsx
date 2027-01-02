import { AboutPage, WHO } from "@/components/about/AboutPage";
import { JsonLd } from "@/components/seo/JsonLd";
import { pageMeta } from "@/lib/seo/meta";
import { profileGraph } from "@/lib/seo/schema";
import { MAKER } from "@/lib/site";

export const metadata = pageMeta({
  kind: "page",
  path: MAKER.page,
  title: "About",
  description: `${WHO} How the experiments work, and where to find the code.`,
});

export default function About() {
  return <><AboutPage contact={process.env.NEXT_PUBLIC_CONTACT_EMAIL} /><JsonLd graph={profileGraph(metadata)} /></>;
}
