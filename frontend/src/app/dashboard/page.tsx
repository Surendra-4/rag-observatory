import { DashboardHeader } from "@/components/dashboard/DashboardHeader";
import { MetricsPanel } from "@/components/dashboard/MetricsPanel";
import { UserStatsPanel } from "@/components/dashboard/UserStatsPanel";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/dashboard", title: "Dashboard" });

export default function DashboardPage() {
  return (
    <>
      <DashboardHeader />
      <UserStatsPanel />
      <MetricsPanel />
    </>
  );
}
