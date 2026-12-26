import { EvaluateRoom } from "@/components/evaluate/EvaluateRoom";
import { OnlyWithPipelines } from "@/components/layout/OnlyWithPipelines";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/evaluate", title: "Evaluate" });

export default function Page() {
  return <OnlyWithPipelines><EvaluateRoom /></OnlyWithPipelines>;
}
