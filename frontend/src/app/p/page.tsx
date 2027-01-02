import { OnlyWithPipelines } from "@/components/layout/OnlyWithPipelines";
import { SharedPipeline } from "@/components/pipelines/SharedPipeline";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({
  kind: "room", path: "/p", title: "A shared pipeline",
  description: "Someone’s settings for splitting files, searching them and writing answers.",
});

/** Opens the link to a pipeline. What the link holds stands behind the # of its address, so neither the server nor this file ever sees it. */
export default function Page() {
  return <OnlyWithPipelines><SharedPipeline /></OnlyWithPipelines>;
}
