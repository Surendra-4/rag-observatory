import { BuildRoom } from "@/components/build/BuildRoom";
import { OnlyWithPipelines } from "@/components/layout/OnlyWithPipelines";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/build", title: "Build" });

export default function Page() {
  return <OnlyWithPipelines><BuildRoom /></OnlyWithPipelines>;
}
