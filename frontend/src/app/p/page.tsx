import { OnlyWithPipelines } from "@/components/layout/OnlyWithPipelines";
import { SharedPipeline } from "@/components/pipelines/SharedPipeline";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({
  kind: "room", path: "/p", title: "A shared pipeline",
  description: "A way of answering questions from files, as somebody set it up: how files are cut, how they are searched, and what an answer is made from.",
});

/** Opens the link to a pipeline. What the link holds stands behind the # of its address, so neither the server nor this file ever sees it. */
export default function Page() {
  return <OnlyWithPipelines><SharedPipeline /></OnlyWithPipelines>;
}
